import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// The caches shim is text in the native prelude (prepended as text in production too),
// so lift just that block the same way asset-rules.test.js and workers-handler.test.js do.
const source = readFileSync(new URL("./native-fetch-prelude.js", import.meta.url), "utf8");
const start = source.indexOf("if (globalThis.caches == null) {");
if (start < 0) throw new Error("caches shim not found");
// The block has no brace-bearing string or template literal, so count braces to its closing one.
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
if (end < 0) throw new Error("caches shim closing brace not found");
const block = source.slice(start, end).trimEnd();
const maybeHelpStart = source.indexOf("function __sbMaybePromise(value) {");
const maybeHelpEnd = source.indexOf("\n}", maybeHelpStart) + 2;
if (maybeHelpStart === -1 || maybeHelpEnd < maybeHelpStart || maybeHelpEnd < 2)
  throw new Error("maybe-promise helper not found in prelude");
const maybeHelp = source.slice(maybeHelpStart, maybeHelpEnd);

function load(respond, date = "2026-10-27") {
  const calls = [];
  const __sbIsStr = (v) => Object(v) !== v && v === String(v);
  const __sbRpc = (op, extra) => {
    calls.push({ op, ...extra });
    return respond ? respond(op, extra) : { found: false };
  };
  // The shim installs only when caches is absent; reset it so each load rebuilds a fresh one.
  globalThis.caches = undefined;
  // oxlint-disable-next-line no-function-constructor -- the prelude is prepended as text in production too
  const caches = new Function(
    "__sbIsStr",
    "__sbRpc",
    "__sbCompatDate",
    `${maybeHelp}\n${block}\nreturn globalThis.caches;`,
  )(__sbIsStr, __sbRpc, () => date);
  return { caches, calls };
}

test("the cache key carries the request method, so a POST match misses a GET entry", () => {
  const { caches, calls } = load();
  caches.default.match(new Request("https://example.com/a", { method: "POST" }));
  expect(calls[0].key).toBe("POST https://example.com/a");

  calls.length = 0;
  caches.default.match(new Request("https://example.com/a"));
  expect(calls[0].key).toBe("GET https://example.com/a");

  calls.length = 0;
  caches.default.match("https://example.com/a");
  expect(calls[0].key).toBe("GET https://example.com/a");
});

test("a non-GET match reads the method-keyed entry, not the GET entry", () => {
  const { caches, calls } = load((op, extra) =>
    op === "cache.match" && extra.key.startsWith("GET ")
      ? { found: true, status: 200, headers: {}, body: "cached" }
      : { found: false },
  );
  const get = caches.default.match(new Request("https://example.com/a"));
  expect(get).toBeInstanceOf(Response);

  calls.length = 0;
  const post = caches.default.match(new Request("https://example.com/a", { method: "POST" }));
  expect(post).toBeUndefined();
  expect(calls[0].key).toBe("POST https://example.com/a");
});

test("cache.put returns a rejected promise for a non-GET request (it does not throw synchronously)", async () => {
  const { caches } = load(() => ({ stored: true }));
  // The example calls ctx.waitUntil(cache.put(...)): a synchronous throw would turn its 405 into a 500.
  let p;
  expect(() => {
    p = caches.default.put(new Request("https://example.com/a", { method: "POST" }), new Response("x"));
  }).not.toThrow();
  expect(p).toBeInstanceOf(Promise);
  await expect(p).rejects.toThrow("Cannot cache response to non-GET request.");
});

test("cache.delete keys on the request method too", () => {
  const { caches, calls } = load(() => ({ deleted: true }));
  caches.default.delete(new Request("https://example.com/a", { method: "DELETE" }));
  expect(calls[0].key).toBe("DELETE https://example.com/a");
});
