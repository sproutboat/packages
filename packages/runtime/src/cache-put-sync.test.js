// #355 F1: the body Promise box made cache.put store its body in a job, so an un-awaited put followed by a match missed
// from 2026-10-27. The prelude is prepended as text and cannot import, so this lifts its cache and body-reader blocks out
// and runs them over a Response whose readers are synchronous, as Porffor's are before __sbInstallBodyPromises wraps them.
import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const src = readFileSync(fileURLToPath(new URL("./native-fetch-prelude.js", import.meta.url)), "utf8");
const cacheStart = src.indexOf("if (globalThis.caches == null) {");
const cacheEnd = src.indexOf("// #60: Porffor's Request/Response");
const bodyStart = src.indexOf("let __sbBodyPromisesOn = false;");
const bodyEnd = src.indexOf("// Porffor's URL has href/origin/pathname");
const maybeHelpStart = src.indexOf("function __sbMaybePromise(value) {");
const maybeHelpEnd = src.indexOf("\n}", maybeHelpStart) + 2;
if (cacheStart === -1 || cacheEnd < cacheStart) throw new Error("cache block not found in prelude");
if (bodyStart === -1 || bodyEnd < bodyStart) throw new Error("body promise block not found in prelude");
if (maybeHelpStart === -1 || maybeHelpEnd < maybeHelpStart || maybeHelpEnd < 2)
  throw new Error("maybe-promise helper not found in prelude");

// Porffor's readers answer synchronously before __sbInstallBodyPromises boxes them; each date gets fresh classes.
function testClasses() {
  class TestBody {
    constructor(body) {
      this._body = body == null ? "" : String(body);
    }
    text() {
      return this._body;
    }
    json() {
      return JSON.parse(this._body);
    }
    arrayBuffer() {
      return new TextEncoder().encode(this._body).buffer;
    }
    bytes() {
      return new TextEncoder().encode(this._body);
    }
    blob() {
      return new Blob([this._body]);
    }
    formData() {
      throw new TypeError("formData is not covered here");
    }
    get bodyUsed() {
      return false;
    }
  }
  class TestRequest extends TestBody {
    constructor(input, init) {
      super(init?.body);
      this.url = String(input);
      this.method = init?.method ?? "GET";
      this.headers = new Headers(init?.headers);
    }
  }
  class TestResponse extends TestBody {
    constructor(body, init) {
      super(body);
      this.status = init?.status ?? 200;
      this.headers = new Headers(init?.headers);
    }
  }
  return { TestRequest, TestResponse };
}

// oxlint-disable-next-line no-function-constructor -- the prelude is prepended as text in production too
const load = new Function(
  "__sbDate",
  "Request",
  "Response",
  `function __sbIsFn(v) { return typeof v === "function"; }
   function __sbIsStr(v) { return typeof v === "string"; }
   function __sbCompatDate() { return __sbDate; }
   function __sbRpc(op, extra) {
     const req = { v: 1, op };
     if (extra) for (const k in extra) req[k] = extra[k];
     return JSON.parse(__sbCall(JSON.stringify(req)));
   }
   ${src.slice(maybeHelpStart, maybeHelpEnd)}
   ${src.slice(bodyStart, bodyEnd)}
   ${src.slice(cacheStart, cacheEnd)}
   return { install: __sbInstallBodyPromises, caches: globalThis.caches };`,
);
const previousCaches = globalThis.caches;

function install(date) {
  const rows = new Map();
  globalThis.__sbCall = (json) => {
    const msg = JSON.parse(json);
    if (msg.op === "cache.put") {
      rows.set(msg.key, msg);
      return JSON.stringify({ ok: true });
    }
    if (msg.op === "cache.match") {
      const row = rows.get(msg.key);
      return JSON.stringify(
        row
          ? { ok: true, found: true, body: row.body, status: row.status, headers: row.headers }
          : { ok: true, found: false },
      );
    }
    return JSON.stringify({ ok: false, error: "unexpected " + msg.op });
  };
  delete globalThis.caches;
  const { TestRequest, TestResponse } = testClasses();
  load(date, TestRequest, TestResponse).install();
  return TestResponse;
}

for (const date of ["2026-10-27", "2026-11-22"]) {
  test(`cache.put stores synchronously without an await at ${date}`, async () => {
    try {
      const Response = install(date);
      const put = globalThis.caches.default.put("http://a.test/k", new Response("v"));
      expect(put instanceof Promise).toBe(false);
      const hit = globalThis.caches.default.match("http://a.test/k");
      expect(hit).toBeDefined();
      expect(await hit.text()).toBe("v");
      await globalThis.caches.default.put("http://a.test/awaited", new Response("w"));
      expect(await (await globalThis.caches.default.match("http://a.test/awaited")).text()).toBe("w");
    } finally {
      delete globalThis.caches;
    }
  });
}

afterAll(() => {
  if (previousCaches === undefined) delete globalThis.caches;
  else globalThis.caches = previousCaches;
});
