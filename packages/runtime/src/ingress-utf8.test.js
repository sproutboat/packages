import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
const src = readFileSync(new URL("./native-fetch-prelude.js", import.meta.url), "utf8");
const decoder = src.slice(src.indexOf("function __sbFromUtf8("), src.indexOf("// sproutboat #181"));
const ingress = src.slice(src.indexOf("function __sbDecodeIngress("), src.indexOf("globalThis.__sbEntry ="));
const rawBody = src.slice(src.indexOf("function __sbRawBody("), src.indexOf("function __sbHasStreamBody("));
// __sbReader and the switch __sbInstallBodyPromises sets (A0 S1: readers are promises from 2026-10-27).
const readers = src.slice(
  src.indexOf("let __sbBodyPromisesOn = false;"),
  src.indexOf("function __sbInstallBodyPromises("),
);
if (!decoder || !ingress || !rawBody || !readers) throw new Error("Ingress decoder source not found");
// oxlint-disable-next-line no-function-constructor -- Exercise the text-only runtime prelude.
const load = new Function(
  "promises",
  `// The C fast paths (Porffor.c) cannot run here: the stubs make the JS fallback run.\nfunction __sbFromUtf8Native() { return ""; }\nfunction __sbToBytesNative() { return ""; }\nfunction __sbCompatDate() { return undefined; }\nfunction __sbIsFn(v) { return typeof v === "function"; }\n${readers}\n__sbBodyPromisesOn = promises;\n${decoder}\n${rawBody}\n${ingress}\nreturn __sbDecodeIngress;`,
);
const decode = load(false);
const decodeAsync = load(true);
const raw = (text) => Array.from(new TextEncoder().encode(text), (byte) => String.fromCharCode(byte)).join("");

test("native ingress text and JSON decode Unicode without changing raw bytes", async () => {
  const body = raw('{"id":"caffè-🚤"}');
  const request = { body };
  decode(request);
  expect(await request.text()).toBe('{"id":"caffè-🚤"}');
  expect(await request.json()).toEqual({ id: "caffè-🚤" });
  expect(await request.text()).toBe('{"id":"caffè-🚤"}');
  expect(request.body).toBe(body);
});

test("native ingress retains empty bodies and JSON parse errors", () => {
  const empty = { body: "" };
  decode(empty);
  expect(empty.text()).toBe("");
  expect(() => empty.json()).toThrow();
  const invalid = { body: "{" };
  decode(invalid);
  expect(() => invalid.json()).toThrow();
});

test("from 2026-10-27 ingress text() and json() are promises; bad JSON rejects (A0 S1)", async () => {
  const empty = { body: "" };
  decodeAsync(empty);
  expect(empty.text()).toBeInstanceOf(Promise);
  expect(await empty.text().then((t) => "then:" + t)).toBe("then:");
  const invalid = { body: "{" };
  decodeAsync(invalid);
  const parsed = invalid.json();
  expect(parsed).toBeInstanceOf(Promise);
  await expect(parsed).rejects.toThrow();
  const unicode = { body: raw('{"id":"caffè"}') };
  decodeAsync(unicode);
  expect(await unicode.json()).toEqual({ id: "caffè" });
});

test("a bodyless request keeps its existing methods", () => {
  const text = () => "";
  const request = { body: null, text };
  decode(request);
  expect(request.text).toBe(text);
});
