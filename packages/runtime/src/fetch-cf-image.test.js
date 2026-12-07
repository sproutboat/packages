// `cf.image` asks Cloudflare's image service for a resize. There is no such service here, so the fetch refuses it instead
// of sending the request and handing back the unresized image. The prelude is prepended as text in production, so it is
// lifted whole and its host globals are stubbed.
import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("./native-fetch-prelude.js", import.meta.url), "utf8");
// oxlint-disable-next-line no-function-constructor -- the prelude is prepended as text in production too
const load = new Function("Porffor", `${source}\nreturn __sbInstallFetch;`);
const installFetch = load({ c: () => "" });

const realFetch = globalThis.fetch;
const hops = [];
globalThis.__sbFetchUpstream = (op, msg) => {
  hops.push({ op, url: msg.url });
  return { status: 200, headers: [["content-type", "text/plain"]], body: "ok" };
};
globalThis.__sbHttpAsyncEnabled = () => false;

const at = (date) => {
  globalThis.__sbCompat = date;
  hops.length = 0;
  installFetch();
};

afterAll(() => {
  globalThis.fetch = realFetch;
  delete globalThis.__sbCompat;
});

const refusal = "fetch: cf.image (Cloudflare Image Resizing) is not supported on Sproutboat";

test("a fetch whose init asks for cf.image rejects and sends nothing", async () => {
  at("2026-12-15");
  const error = await fetch("https://example.com/photo.jpg", { cf: { image: { width: 320 } } }).catch((e) => e);
  expect(error).toBeInstanceOf(TypeError);
  expect(error.message).toBe(refusal);
  expect(hops).toEqual([]);
});

test("a Request input that carries cf.image is refused the same way", async () => {
  at("2026-12-15");
  const request = new Request("https://example.com/photo.jpg");
  request.cf = { image: { fit: "cover" } };
  const error = await fetch(request).catch((e) => e);
  expect(error).toBeInstanceOf(TypeError);
  expect(error.message).toBe(refusal);
  expect(hops).toEqual([]);
});

test("other cf keys, and image without a value, stay ignored", async () => {
  at("2026-12-15");
  const response = await fetch("https://example.com/data", { cf: { cacheEverything: true, image: null } });
  expect(response.status).toBe(200);
  expect(await response.text()).toBe("ok");
  expect(hops).toEqual([{ op: "fetch", url: "https://example.com/data" }]);
});

test("an earlier compatibility date keeps ignoring cf.image", async () => {
  at("2026-12-14");
  const response = await fetch("https://example.com/photo.jpg", { cf: { image: { width: 320 } } });
  expect(await response.text()).toBe("ok");
  expect(hops).toEqual([{ op: "fetch", url: "https://example.com/photo.jpg" }]);
});
