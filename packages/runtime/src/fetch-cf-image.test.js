// `cf.image` asks Cloudflare's image service for a resize. There is no such service here, so the fetch refuses it instead
// of sending the request and handing back the unresized image. Request comes from the standalone build's web classes:
// Bun's own drops `cf`, which is the bug this covers.
import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("./native-fetch-prelude.js", import.meta.url), "utf8");
// oxlint-disable-next-line no-function-constructor -- the prelude is prepended as text in production too
const load = new Function("Porffor", `${source}\nreturn __sbInstallFetch;`);
const installFetch = load({ c: () => "" });

const classesFile = readFileSync(
  new URL("../../toolchain/src/a21/standalone-server/web-classes.js", import.meta.url),
  "utf8",
);
const provenanceEnd = "// ---- end of provenance header ----\n";
const classesSource = classesFile.slice(classesFile.indexOf(provenanceEnd) + provenanceEnd.length);
const porffor = {
  TYPES: {},
  type: () => 0,
  array: { new: () => [], fastPush: (array, value) => array.push(value) },
  c: () => "",
};
// The file assigns each class on globalThis; a stand-in keeps them out of this process except Request.
const classes = {};
const sandbox = new Proxy(classes, {
  get: (target, key) => (key in target ? target[key] : globalThis[key]),
  set: (target, key, value) => ((target[key] = value), true),
});
// oxlint-disable-next-line no-function-constructor -- the classes are composed as text in the native build too
const loadClasses = new Function("Porffor", "globalThis", `${classesSource}\nreturn globalThis;`);
const web = loadClasses(porffor, sandbox);

const realFetch = globalThis.fetch;
const realRequest = globalThis.Request;
globalThis.Request = web.Request;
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
  globalThis.Request = realRequest;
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

test("a Request built with cf.image keeps it, and fetch refuses it", async () => {
  at("2026-12-15");
  const request = new Request("https://example.com/photo.jpg", { cf: { image: { fit: "cover" } } });
  expect(request.cf).toEqual({ image: { fit: "cover" } });
  const error = await fetch(request).catch((e) => e);
  expect(error).toBeInstanceOf(TypeError);
  expect(error.message).toBe(refusal);
  expect(hops).toEqual([]);
});

test("a Request copied from one with cf.image carries it, and fetch refuses it", async () => {
  at("2026-12-15");
  const request = new Request(new Request("https://example.com/photo.jpg", { cf: { image: { width: 320 } } }));
  expect(request.cf).toEqual({ image: { width: 320 } });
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
