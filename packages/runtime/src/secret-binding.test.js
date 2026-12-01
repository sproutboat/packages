// A bound secret with no value reads as undefined, as on Workers (it used to throw "secret not set": a 500 for every request that read it, and what made a secret
// deleted through the Cloud look like a bad deploy). The prelude is prepended as text and cannot import, so this lifts the secrets loop out of __sbInstallBindings and
// runs it; if its markers change this fails loudly instead of testing nothing.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (name) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8");
const prelude = read("./native-fetch-prelude.js");
const transport = read("./transport-embedded.js");

const start = prelude.indexOf("for (let i = 0; i < (bindings.secrets || []).length; i++) {");
const end = prelude.indexOf("for (let i = 0; i < (bindings.d1 || []).length; i++) {", start);
if (start === -1 || end === -1) throw new Error("secrets loop not found in the prelude");
// oxlint-disable-next-line no-function-constructor -- lifting a block out of the text-only prelude for test
const install = new Function("__sbRpc", "bindings", "target", prelude.slice(start, end));

// The embedded transport's op, run against a fake environment: `__sbEnv` answers "" for a name that is not there AND for one set to "", and `__sbEnvSet` tells them apart
// (the host's load_secrets does setenv(name, "") for `KEY=`).
const opStart = transport.indexOf('if (op === "secret.get") {');
const opEnd = transport.indexOf('if (op === "d1.query"', opStart);
if (opStart === -1 || opEnd === -1) throw new Error("secret.get op not found in the embedded transport");
// oxlint-disable-next-line no-function-constructor -- same
const embedded = new Function(
  "op",
  "msg",
  "__sbEnv",
  "__sbEnvSet",
  "__sbCompatDate",
  "__sbFromUtf8",
  `${transport.slice(opStart, opEnd)}\n return undefined;`,
);
const secretGet = (env, name, date = "2026-12-01") =>
  embedded(
    "secret.get",
    { name },
    (k) => env[k] ?? "",
    (k) => k in env,
    () => date,
    (s) => s,
  );

test("the embedded transport answers a missing or empty secret with no value, not an error", () => {
  expect(secretGet({ A: "x" }, "A")).toEqual({ ok: true, value: "x" });
  expect(secretGet({ A: "x" }, "GONE")).toEqual({ ok: true });
  // An empty value (`KEY=`) is set, and reads "" as on the dev broker and `wrangler dev`; only an unset name has no value.
  expect(secretGet({ A: "" }, "A")).toEqual({ ok: true, value: "" });
  expect(secretGet({ A: "" }, "A", "2026-01-01")).toEqual({ ok: true, value: "" });
  // The compatibility date changes nothing about it: an app on an old date gets the same answer.
  expect(secretGet({}, "GONE", "2026-01-01")).toEqual({ ok: true });
});

test("a bound secret with a value reads as that value and is frozen after the first read", () => {
  let calls = 0;
  const target = {};
  install(
    (op, msg) => {
      calls++;
      return { ok: true, value: msg.name === "A" ? "s3cr3t" : undefined };
    },
    { secrets: ["A"] },
    target,
  );
  expect(target.A).toBe("s3cr3t");
  expect(target.A).toBe("s3cr3t");
  expect(calls).toBe(1);
  expect(Object.keys(target)).toEqual(["A"]);
});

test("a bound secret with no value reads as undefined, and is not a property afterwards", () => {
  const target = {};
  install(() => ({ ok: true }), { secrets: ["GONE", "OTHER"] }, target);
  expect(target.GONE).toBeUndefined();
  expect("GONE" in target).toBe(false);
  expect(Object.keys(target)).toEqual([]);
  // The app can handle it the way it would on Workers.
  expect(target.GONE ?? "fallback").toBe("fallback");
  expect(() => target.GONE.trim()).toThrow(TypeError);
});

test('a bound secret with an empty value reads as "", not undefined, and stays a property', () => {
  const target = {};
  install(() => ({ ok: true, value: "" }), { secrets: ["EMPTY"] }, target);
  expect(target.EMPTY).toBe("");
  expect("EMPTY" in target).toBe(true);
  expect(Object.keys(target)).toEqual(["EMPTY"]);
});

test("one missing secret does not take the others with it", () => {
  const values = { KEEP: "k" };
  const target = {};
  install((op, msg) => ({ ok: true, value: values[msg.name] }), { secrets: ["KEEP", "GONE"] }, target);
  expect(target.GONE).toBeUndefined();
  expect(target.KEEP).toBe("k");
});
