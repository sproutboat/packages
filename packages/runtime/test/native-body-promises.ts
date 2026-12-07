import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileNative } from "./native-compile";
import { preludePath, TRANSPORT_MARKER, transportPath, wrapNativeFetchHandler } from "../src/wrap";

// A0 S1: from 2026-10-27 every Request/Response body reader returns a Promise, as in workerd. A body held whole answered
// with a bare value, so Effect's `request.arrayBuffer().then(...)` threw and every no-body POST to an Effect Worker was a 400.
// The cases run in the binary and in Bun (promises, as workerd's); the ingress requests cover no body, a body and length 0.
const handler = `const kind = (v) => { if (v != null && typeof v.then === "function") { v.then(undefined, () => {}); return "promise"; } return typeof v; };
const READERS = ["text", "json", "arrayBuffer", "blob", "bytes"];
export default {async fetch(request) {
  const path = new URL(request.url).pathname;
  if (path === "/ingress") {
    const kinds = kind(request.clone().text());
    // Effect's shape: .then straight on the call.
    const text = await request.text().then((t) => "then:" + t.length, (e) => "rejected:" + (e && e.name));
    return new Response(kinds + " " + text);
  }
  if (path === "/ingress-ab") return new Response(await request.arrayBuffer().then((b) => "then:" + b.byteLength, (e) => "rejected:" + (e && e.name)));
  const cases = [
    () => READERS.map((m) => kind(new Response('{"a":1}')[m]())).join(","),
    () => READERS.map((m) => kind(new Response(null)[m]())).join(","),
    () => READERS.map((m) => kind(new Request("http://a.test/", { method: "POST", body: '{"a":1}' })[m]())).join(","),
    () => READERS.map((m) => kind(new Request("http://a.test/", { method: "POST" })[m]())).join(","),
    () => kind(new Response("a=1", { headers: { "content-type": "application/x-www-form-urlencoded" } }).formData()),
    () => new Response("x").text().then((t) => "then:" + t),
    () => new Response(new Uint8Array([1, 2])).arrayBuffer().then((b) => "then:" + b.byteLength),
    () => new Request("http://a.test/", { method: "POST", body: "ab" }).bytes().then((b) => "then:" + b.length),
    // A used body and bad JSON reject (a promise), they do not throw.
    () => { const r = new Response("x"); r.text(); const p = r.text(); return kind(p) + ":" + (p instanceof Promise); },
    () => new Response("x").json().then(() => "parsed", (e) => "rejected:" + e.name),
    () => { const r = new Response("x"); return r.text().then(() => r.text()).then(() => "twice", (e) => "rejected:" + e.name); },
  ];
  const out = [];
  for (const run of cases) { try { out.push(String(await run())); } catch (e) { out.push("THROWS " + (e && e.name)); } }
  return new Response(JSON.stringify(out));
}};`;
const CASE_SOURCES = handler.slice(handler.indexOf("const cases = ["), handler.indexOf("  ];") + 4);
const HELPERS = handler.slice(0, handler.indexOf("export default"));

function freePort(): number {
  const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = listener.port;
  listener.stop(true);
  return port;
}

const workdir = await mkdtemp(join(tmpdir(), "sb-native-body-promises-"));
let server: ReturnType<typeof Bun.spawn> | undefined;
try {
  const [core, broker] = await Promise.all([readFile(preludePath, "utf8"), readFile(transportPath("broker"), "utf8")]);
  assert(core.includes(TRANSPORT_MARKER), "runtime prelude is missing its transport marker");
  const prelude = core.replace(TRANSPORT_MARKER, broker);
  const generated = join(workdir, "body-promises.generated.js");
  const binary = join(workdir, "body-promises-native");
  await writeFile(generated, wrapNativeFetchHandler(handler, prelude, undefined, undefined, undefined, "2026-11-22"));
  await rm(binary, { force: true });
  await compileNative({ generated, binary, dir: workdir });

  const port = freePort();
  server = Bun.spawn([binary], {
    cwd: workdir,
    env: { ...process.env, PORT: String(port) },
    stdout: "ignore",
    stderr: "inherit",
  });
  let ready = false;
  for (let attempt = 0; attempt < 50 && !ready; attempt++) {
    try {
      await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(500) });
      ready = true;
    } catch {
      if (server.exitCode !== null) break;
      await Bun.sleep(100);
    }
  }
  assert(ready, "compiled handler did not start");
  const base = `http://127.0.0.1:${port}`;

  // Ingress: the first POST after start (with a body), a POST with no body, content-length 0, a later POST.
  const post = async (path: string, body?: string, headers: Record<string, string> = {}) =>
    (await fetch(base + path, { method: "POST", body, headers })).text();
  assert.equal(await post("/ingress", "hello"), "promise then:5", "first POST with a body");
  assert.equal(await post("/ingress"), "promise then:0", "POST with no body");
  assert.equal(await post("/ingress", "", { "content-length": "0" }), "promise then:0", "POST with content-length 0");
  assert.equal(await post("/ingress-ab"), "then:0", "arrayBuffer().then on a POST with no body (Effect's read)");
  assert.equal(await post("/ingress-ab", "xyz"), "then:3", "arrayBuffer().then on a POST with a body");

  // SAFETY: the handler above is the only producer of this body: a JSON array with one string per case.
  const got = JSON.parse(await (await fetch(`${base}/cases`)).text()) as string[];
  const want: string[] = [];
  // SAFETY: CASE_SOURCES and HELPERS are the handler's own literal source.
  const reference = new Function(`return (() => { ${HELPERS} ${CASE_SOURCES} return cases; })()`)() as Array<
    () => string | Promise<string>
  >;
  for (const run of reference) {
    try {
      want.push(String(await run()));
    } catch (e) {
      want.push("THROWS " + (e instanceof Error ? e.name : String(e)));
    }
  }
  assert.deepEqual(got, want, "body readers answer as Bun's (and workerd's) do");
  console.log(`native body promises: ${got.length} cases and 5 ingress checks pass`);
} finally {
  server?.kill();
  await rm(workdir, { recursive: true, force: true });
}
