import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileNative } from "./native-compile";
import { createBroker, listen } from "../../wire/src/broker";
import { EMPTY_BINDINGS, preludePath, TRANSPORT_MARKER, transportPath, wrapNativeFetchHandler } from "../src/wrap";

// An AbortSignal given to an outbound fetch() settles it in flight (AbortError, TimeoutError, a custom reason) and the upstream sees the connection
// close: before the head, on a redirect hop, with a Request's signal, and while a body streams. Broker transport at 2026-10-22 and 2026-10-23;
// the embedded transport (sproutd, standalone) at 2026-11-18 when SB_CLI names a CLI checkout linked to this one.
const handler = `
const settle = async (run) => {
  const started = Date.now();
  try {
    const value = await run();
    return { ok: true, value, ms: Date.now() - started };
  } catch (e) {
    return { ok: false, name: e && e.name, text: String(e), ms: Date.now() - started };
  }
};

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const up = url.searchParams.get("up");
    if (url.pathname === "/ping") return new Response("pong");
    // Aborted by the handler 150 ms into a request the upstream never answers.
    if (url.pathname === "/head") {
      const c = new AbortController();
      setTimeout(() => c.abort(), 150);
      return Response.json(await settle(() => fetch(up + "/stall", { signal: c.signal }).then((r) => r.status)));
    }
    // The same through a signal that times itself out.
    if (url.pathname === "/timeout") {
      return Response.json(await settle(() => fetch(up + "/stall", { signal: AbortSignal.timeout(150) }).then((r) => r.status)));
    }
    // A reason given to abort() comes back as the rejection.
    if (url.pathname === "/reason") {
      const c = new AbortController();
      setTimeout(() => c.abort("because"), 100);
      return Response.json(await settle(() => fetch(up + "/stall", { signal: c.signal }).then((r) => r.status)));
    }
    // Aborted after the head came back, while the body is still streaming.
    if (url.pathname === "/body") {
      const c = new AbortController();
      const res = await fetch(up + "/trickle", { signal: c.signal });
      const reader = res.body.getReader();
      const first = await reader.read();
      c.abort();
      const rest = await settle(async () => {
        for (;;) {
          const { done } = await reader.read();
          if (done) return "ended";
        }
      });
      return Response.json({ status: res.status, first: first.done ? "done" : "chunk", rest });
    }
    // Aborted while the second hop of a redirect is waiting.
    if (url.pathname === "/redirect") {
      const c = new AbortController();
      setTimeout(() => c.abort(), 150);
      return Response.json(await settle(() => fetch(up + "/to-stall", { signal: c.signal }).then((r) => r.status)));
    }
    // The signal comes with a Request, not with init.
    if (url.pathname === "/request") {
      const c = new AbortController();
      setTimeout(() => c.abort(), 150);
      return Response.json(await settle(() => fetch(new Request(up + "/stall", { signal: c.signal })).then((r) => r.status)));
    }
    // Already aborted: nothing is sent.
    if (url.pathname === "/pre") {
      return Response.json(await settle(() => fetch(up + "/stall", { signal: AbortSignal.abort() }).then((r) => r.status)));
    }
    // No signal is no change: a slow answer still arrives.
    if (url.pathname === "/plain") {
      return Response.json(await settle(() => fetch(up + "/slow").then((r) => r.text())));
    }
    return new Response("no route", { status: 404 });
  },
};
`;

function freePort(): number {
  const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = listener.port;
  listener.stop(true);
  return port;
}

// What the upstream saw: connections that started, and those the client closed before the upstream was done.
const seen = { started: 0, closed: 0 };
const upstream = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/to-stall") return new Response(null, { status: 302, headers: { location: "/stall" } });
    if (url.pathname === "/slow") {
      await Bun.sleep(300);
      return new Response("slow answer");
    }
    seen.started++;
    request.signal.addEventListener("abort", () => seen.closed++);
    if (url.pathname === "/stall") {
      await Bun.sleep(8000);
      return new Response("too late");
    }
    // /trickle: the head at once, then a chunk every 100 ms for a long time.
    return new Response(
      new ReadableStream({
        async start(c) {
          for (let i = 0; i < 80 && !request.signal.aborted; i++) {
            c.enqueue(new TextEncoder().encode("chunk "));
            await Bun.sleep(100);
          }
          try {
            c.close();
          } catch {}
        },
      }),
    );
  },
});
const up = `http://127.0.0.1:${upstream.port}`;
const workdir = await mkdtemp(join(tmpdir(), "sb-native-fetch-abort-"));
const broker = createBroker({
  db: ":memory:",
  token: "native-fetch-abort",
  bindings: { ...EMPTY_BINDINGS, resources: {} },
  egressAllow: ["127.0.0.1"],
});
const brokerServer = listen(broker, "127.0.0.1", 0);
const servers: ReturnType<typeof Bun.spawn>[] = [];

async function start(source: string, date: string) {
  const port = freePort();
  const generated = join(workdir, `fetch-abort-${date}.generated.js`);
  const binary = join(workdir, `fetch-abort-${date}`);
  await writeFile(generated, wrapNativeFetchHandler(handler, source, {}, EMPTY_BINDINGS, undefined, date));
  await compileNative({
    generated,
    binary,
    dir: workdir,
    cacheRoot: workdir,
    failure: `Porffor native compile at ${date} failed`,
  });
  const server = Bun.spawn([binary], {
    cwd: workdir,
    env: {
      ...process.env,
      PORT: String(port),
      SB_BROKER_PORT: String(brokerServer.port),
      SB_BROKER_TOKEN: "native-fetch-abort",
    },
    stdout: "ignore",
    stderr: "inherit",
  });
  servers.push(server);
  const call = async (path: string) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}?up=${encodeURIComponent(up)}`, {
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    assert.equal(res.status, 200, `${date} ${path}: ${text}`);
    return JSON.parse(text);
  };
  for (let i = 0; i < 50; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/ping`);
      if ((await res.text()) === "pong") return call;
    } catch {
      if (server.exitCode !== null) break;
      await Bun.sleep(100);
    }
  }
  throw new Error(`compiled handler at ${date} did not start`);
}

/** The upstream's count of closed connections reaches `n` within a second (the close travels from the app, through the broker, to the socket). */
async function closedReaches(n: number, label: string) {
  for (let i = 0; i < 40 && seen.closed < n; i++) await Bun.sleep(25);
  assert.ok(
    seen.closed >= n,
    `${label}: the upstream saw ${seen.closed} closed connections, wanted ${n} (the request was not cancelled)`,
  );
}

async function check(label: string, call: (path: string) => Promise<any>, date: string, streamsBody: boolean) {
  const before = { ...seen };
  const rejected = (r: any, name: string, what: string, maxMs = 2500) => {
    assert.equal(r.ok, false, `${label} ${what}: fetch resolved (${JSON.stringify(r)}), the signal was ignored`);
    assert.equal(r.name, name, `${label} ${what}: ${JSON.stringify(r)}`);
    assert.ok(r.ms < maxMs, `${label} ${what}: rejected after ${r.ms} ms, not when aborted`);
  };

  rejected(await call("/head"), "AbortError", "abort() before the head");
  await closedReaches(before.closed + 1, `${label} /head`);
  rejected(await call("/timeout"), "TimeoutError", "AbortSignal.timeout()");
  await closedReaches(before.closed + 2, `${label} /timeout`);
  const reason = await call("/reason");
  assert.equal(reason.ok, false, `${label} /reason: ${JSON.stringify(reason)}`);
  assert.equal(reason.text, "because", `${label} /reason: the rejection is the reason given to abort()`);
  rejected(await call("/request"), "AbortError", "a Request's signal");
  rejected(await call("/redirect"), "AbortError", "abort() on the second hop of a redirect");
  rejected(await call("/pre"), "AbortError", "an already aborted signal", 1000);
  const plain = await call("/plain");
  assert.deepEqual(
    { ok: plain.ok, value: plain.value },
    { ok: true, value: "slow answer" },
    `${label} /plain: a fetch with no signal is unchanged`,
  );

  // The embedded client holds a response whole before fetch() resolves (docs: 32 MiB in memory), so there is no body left to abort there.
  if (streamsBody) {
    const beforeBody = seen.closed;
    const body = await call("/body");
    assert.equal(body.status, 200);
    assert.equal(body.first, "chunk", `${label} /body: the head and a first chunk arrive`);
    assert.equal(body.rest.ok, false, `${label} /body: reading went on after abort (${JSON.stringify(body.rest)})`);
    assert.equal(body.rest.name, "AbortError", `${label} /body: ${JSON.stringify(body.rest)}`);
    await closedReaches(beforeBody + 1, `${label} /body`);
  }
  console.log(`  ${label}: ok (${date})`);
}

// A standalone sprout built by the CLI at `date` (the embedded transport), the handler above on its own.
async function startEmbedded(date: string) {
  const cli = process.env.SB_CLI!;
  const slug = `abort-${date}`;
  const project = join(workdir, slug);
  mkdirSync(join(project, "src"), { recursive: true });
  await writeFile(join(project, "src/index.js"), handler);
  await writeFile(
    join(project, "sproutboat.jsonc"),
    JSON.stringify({ name: slug, main: "src/index.js", compatibility_date: date }),
  );
  const built = Bun.spawnSync(["bun", join(cli, "src/main.ts"), "build", "--standalone", "--target", "host"], {
    cwd: project,
    stdout: "inherit",
    stderr: "inherit",
  });
  assert.equal(built.exitCode, 0, "the CLI could not build the sprout");
  const port = freePort();
  const server = Bun.spawn([join(project, "dist", slug)], {
    cwd: project,
    env: { ...process.env, PORT: String(port), SB_EGRESS_ALLOW: "127.0.0.1", SB_DATA_DIR: join(project, "data") },
    stdout: "ignore",
    stderr: "inherit",
  });
  servers.push(server);
  for (let i = 0; i < 100; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/ping`);
      if ((await res.text()) === "pong") break;
    } catch {
      if (server.exitCode !== null) break;
      await Bun.sleep(100);
    }
  }
  return async (path: string) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}?up=${encodeURIComponent(up)}`, {
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    assert.equal(res.status, 200, `${date} ${path}: ${text}`);
    return JSON.parse(text);
  };
}

try {
  const [core, transport] = await Promise.all([
    readFile(preludePath, "utf8"),
    readFile(transportPath("broker"), "utf8"),
  ]);
  assert(core.includes(TRANSPORT_MARKER), "runtime prelude is missing its transport marker");
  const source = core.replace(TRANSPORT_MARKER, transport);
  // Both hosts that run a fetch off the JS thread: the broker transport (dev) and, with SB_CLI, a standalone sprout built by the CLI (the embedded
  // transport sproutd and the standalone server share, async from 2026-11-16 there). A host that answers a fetch in one blocking call cannot be
  // interrupted by a timer, so the dates before 2026-10-22 on the broker transport are not asserted.
  const dates = ["2026-10-23", "2026-10-22"];
  const apps = await Promise.all(dates.map((d) => start(source, d)));
  for (const [i, date] of dates.entries()) await check(`broker ${date}`, apps[i]!, date, true);
  if (process.env.SB_CLI) await check("embedded 2026-11-18", await startEmbedded("2026-11-18"), "2026-11-18", false);
  else console.log("skipped the embedded transport: set SB_CLI to a sproutboat-cli checkout linked to this checkout");

  console.log(
    "an outbound fetch() settles when its AbortSignal fires: abort(), a reason, AbortSignal.timeout(), a Request's signal, a redirect hop and a streaming body; " +
      "the upstream sees the connection close; no signal, no change",
  );
} finally {
  for (const server of servers) {
    server.kill(9);
    await server.exited;
  }
  brokerServer.stop();
  broker.close();
  upstream.stop(true);
  await rm(workdir, { recursive: true, force: true });
}
