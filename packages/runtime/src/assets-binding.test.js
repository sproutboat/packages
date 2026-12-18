import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// The assets binding is text in the native prelude, so lift just its block and give it stubs,
// the way cache.test.js and asset-rules.test.js do.
const source = readFileSync(new URL("./native-fetch-prelude.js", import.meta.url), "utf8");
const start = source.indexOf("if (bindings.assets) {");
if (start < 0) throw new Error("assets binding not found");
let depth = 0;
let end = -1;
for (let i = start; i < source.length; i++) {
  if (source[i] === "{") depth++;
  else if (source[i] === "}") {
    depth--;
    if (depth === 0) {
      end = i + 1;
      break;
    }
  }
}
if (end < 0) throw new Error("assets binding closing brace not found");
const block = source.slice(start, end);

function load(assetResponse) {
  const calls = [];
  const __sbIsStr = (v) => Object(v) !== v && v === String(v);
  const __sbAssetInm = () => null;
  globalThis.__sbAssetsGet = (path) => {
    calls.push(path);
    return { found: true, status: 200, type: "text/html", hash: "abc", body: "shell" };
  };
  // oxlint-disable-next-line no-function-constructor -- the prelude is prepended as text in production too
  const bindings = new Function(
    "__sbIsStr",
    "__sbAssetInm",
    "__sbAssetResponse",
    `const bindings = { assets: "ASSETS" };\nconst target = {};\n${block}\nreturn target.ASSETS;`,
  )(
    __sbIsStr,
    __sbAssetInm,
    assetResponse ??
      ((path, r) =>
        new Response(r.body, {
          status: 200,
          headers: { "cache-control": "public, max-age=0, must-revalidate", etag: '"abc"' },
        })),
  );
  return { binding: bindings, calls };
}

test("ASSETS.fetch rejects a non-GET request with an empty 405, like workerd", async () => {
  const { binding, calls } = load();
  for (const init of [{ method: "POST" }, { method: "DELETE" }, { method: "PUT" }]) {
    const r = binding.fetch("https://example.com/index.html", init);
    expect(r.status).toBe(405);
    expect(await r.text()).toBe("");
    expect(r.headers.has("cache-control")).toBe(false);
    expect(r.headers.has("content-type")).toBe(false);
  }
  // It never resolves a path or touches the asset store for a rejected method.
  expect(calls).toEqual([]);
});

test("ASSETS.fetch reads the method from a Request input too", () => {
  const { binding } = load();
  expect(binding.fetch(new Request("https://example.com/index.html", { method: "POST" })).status).toBe(405);
  expect(binding.fetch(new Request("https://example.com/index.html")).status).toBe(200);
});

test("ASSETS.fetch HEAD keeps the headers and drops the body", async () => {
  const { binding } = load();
  const r = binding.fetch(new Request("https://example.com/index.html", { method: "HEAD" }));
  expect(r.status).toBe(200);
  expect(r.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate");
  expect(await r.text()).toBe("");
});

test("ASSETS.fetch GET still serves the file with the raw-byte marker path intact", async () => {
  const { binding, calls } = load();
  const r = binding.fetch("https://example.com/index.html");
  expect(r.status).toBe(200);
  expect(await r.text()).toBe("shell");
  expect(calls).toEqual(["/index.html"]);
});
