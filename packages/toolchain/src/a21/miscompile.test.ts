import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { extractPatchedTree } from "./patched-tree";

// Three miscompiles the control-plane spike found on Porffor alpha 22 (postgres.js and drizzle-orm
// run into all three; still there on alpha 23 to 26, the stock repros fail on all three). Each program is
// compiled to a native binary with the shipped patched tree.
for (const channel of ["alpha-26"] as const) {
  describe(channel, () => {
    let root = "";
    let work = "";
    beforeAll(async () => {
      root = await extractPatchedTree(channel);
      work = join(root, "work");
      await Bun.write(join(root, "work/.keep"), "");
    }, 120_000);
    afterAll(async () => {
      if (root) await rm(root, { recursive: true, force: true });
    });

    async function run(name: string, program: string): Promise<string[]> {
      const source = join(work, `${name}.js`);
      const binary = join(work, name);
      await writeFile(source, program);
      const compile = Bun.spawnSync(["bun", join(root, "runtime/index.js"), "native", source, "-o", binary], {
        cwd: work,
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(compile.exitCode, new TextDecoder().decode(compile.stderr)).toBe(0);
      const out = Bun.spawnSync([binary], { stdout: "pipe", stderr: "pipe" });
      expect(out.exitCode, new TextDecoder().decode(out.stderr)).toBe(0);
      return new TextDecoder()
        .decode(out.stdout)
        .replace(/\u001b\[[0-9;]*m/g, "")
        .trim()
        .split("\n");
    }

    test("a method call on an unknown receiver evaluates its arguments left to right (Buffer#toString(enc, i, i += n))", async () => {
      // postgres.js decodes every DataRow value as x.toString('utf8', index, index += length).
      const lines = await run(
        "dispatch",
        `function decode(x, index, length) { return x.toString("utf8", index, index += length) + "|" + index; }
  function sub(x, index, length) { return JSON.stringify(Array.from(x.subarray(index, index += length))) + "|" + index; }
  function pick(x, index, length) { return x.slice(index, index += length) + "|" + index; }
  const buf = Buffer.from("hello world");
  console.log(decode(buf, 0, 5));
  console.log(decode(buf, 6, 5));
  console.log(sub(buf, 1, 2));
  console.log(pick("abcdef", 2, 3));
  console.log(pick([1, 2, 3, 4, 5], 1, 2).replace(/,/g, ""));
  `,
      );
      expect(lines).toEqual(["hello|5", "world|11", "[101,108]|3", "cde|5", "23|3"]);
    }, 60_000);

    test("Date parses Postgres text timestamps (space separator, +00 and +0000 offsets)", async () => {
      const samples: [string, number][] = [
        ["2026-11-08 14:48:19.097+00", Date.UTC(2026, 10, 8, 14, 48, 19, 97)],
        ["2026-11-08 14:48:19.097+0000", Date.UTC(2026, 10, 8, 14, 48, 19, 97)],
        ["2026-11-08 14:48:19+00", Date.UTC(2026, 10, 8, 14, 48, 19)],
        ["2026-11-08T14:48:19.097+0530", Date.UTC(2026, 10, 8, 9, 18, 19, 97)],
        ["2026-11-08 14:48:19.097-05", Date.UTC(2026, 10, 8, 19, 48, 19, 97)],
        ["2026-11-08 14:48:19.097-05:30", Date.UTC(2026, 10, 8, 20, 18, 19, 97)],
        ["2026-11-08 14:48:19.097+00:00", Date.UTC(2026, 10, 8, 14, 48, 19, 97)],
      ];
      const lines = await run(
        "dates",
        `for (const s of ${JSON.stringify(samples.map(([s]) => s))}) console.log(new Date(s).getTime());
  for (const s of ["2026-11-08 14:48:19+0", "2026-11-08 14:48:19+000", "2026-11-08 14:48:19+99", "2026-11-08 14:48:19+0075", "2026-11-08 14:48:19+00x"]) console.log(new Date(s).getTime());
  `,
      );
      expect(lines.slice(0, samples.length).map(Number)).toEqual(samples.map(([, t]) => t));
      expect(lines.slice(samples.length)).toEqual(["NaN", "NaN", "NaN", "NaN", "NaN"]);
    }, 60_000);

    test("a class binding can be reassigned: the TypeScript namespace-merge pattern", async () => {
      // drizzle's sql/sql.js: class SQL {}; (function (SQL) { ... })(SQL || (SQL = {}));
      const lines = await run(
        "classwrite",
        `class SQL { static x = 1; static hi() { return "hi"; } }
  (SQL || (SQL = {}));
  console.log(typeof SQL, SQL.x, SQL.hi(), new SQL() instanceof SQL);
  class Other { static y = 2; }
  Other = Other;
  console.log(typeof Other, Other.y);
  class Swapped { static z = 3; }
  const old = Swapped;
  Swapped = { z: 4 };
  console.log(old.z, Swapped.z);
  function scoped() { class L { static v = 5; } (L || (L = {})); return L.v; }
  console.log(scoped());
  const captured = (() => { class C { static w = 6; } C || (C = {}); return { f() { return typeof C + C.w; } }; })();
  console.log(captured.f());
  (function (Q) { Q.extra = 9; })(SQL || (SQL = {}));
  console.log(SQL.extra);
  `,
      );
      expect(lines).toEqual(["function 1 hi true", "function 2", "3 4", "5", "function6", "9"]);
    }, 60_000);

    test("an assignment on the right of || / && / ?? does not retype the left operand", async () => {
      // the compile-time type of a local followed the assignment although the branch may not run
      const lines = await run(
        "logicinfer",
        `const a = (() => { let o = 1; o || (o = {}); return typeof o; })();
  const b = (() => { let o = 0; o || (o = "s"); return typeof o; })();
  const c = (() => { let o = 1; o && (o = "t"); return typeof o; })();
  const d = (() => { let o = 1; o ?? (o = {}); return typeof o; })();
  const e = (() => { let o = 1; const r = o || (o = {}); return typeof o + typeof r; })();
  const f = (() => { class L { static v = 5; } L || (L = {}); const t = typeof L; return t + L.v + new L().constructor.name; })();
  console.log([a, b, c, d, e, f].join(" "));
  `,
      );
      expect(lines).toEqual(["number string string number numbernumber function5L"]);
    }, 60_000);

    test("a function declared after a caller that was moved up is still declared first (Alchemy bundle shape; was P15, fixed upstream by e12413a4)", async () => {
      // A strict block moves a function up to just before its first use, in one pass. B moves above A, but B calls P, which
      // stayed behind it, and B generates its nested closures when it is declared: P was never found, never compiled, and the
      // call threw a TypeError with no message. Alchemy v2 bundles are init_Resource() / init_Output() / proxy() in this order.
      const lines = await run(
        "fnorder",
        `export {};
  {
    function A() { return (A = () => { B(); })(); }
    function P(e) { return new Proxy(Object.assign(() => {}, e), {}); }
    function B() { return (B = () => (() => P({}))())(); }
    A();
    console.log(B() === undefined ? "undefined" : "ok");
  }
  {
    var Base, Res;
    function init() { return (init = () => { Base = class { kind = "b"; }; Res = class extends Base { constructor() { return super(), proxy(this); } }; })(); }
    function proxy(e) { const n = new Proxy(Object.assign(() => {}, e), { get: (t, k) => k === "self" ? n : e[k] }); return n; }
    function outer() { return init(); }
    outer();
    console.log(new Res().kind);
  }
  `,
      );
      expect(lines).toEqual(["ok", "b"]);
    }, 60_000);

    test("Date parses the en-US toLocaleString shape, RFC 2822 and toString shapes with offsets (P16)", async () => {
      const samples: [string, number][] = [
        ["11/25/2026, 6:22:39 PM", Date.UTC(2026, 10, 25, 18, 22, 39)],
        ["1/5/2026, 12:00:00 AM", Date.UTC(2026, 0, 5, 0, 0, 0)],
        ["12/31/2026 12:30 PM", Date.UTC(2026, 11, 31, 12, 30)],
        ["2026/11/25 6:22 PM", Date.UTC(2026, 10, 25, 18, 22)],
        ["2026-11-25 10:30", Date.UTC(2026, 10, 25, 10, 30)],
        ["Nov 26, 2026", Date.UTC(2026, 10, 26)],
        ["November 26, 2026 10:00:00 GMT+0100", Date.UTC(2026, 10, 26, 9, 0, 0)],
        ["26 November 2026 10:00", Date.UTC(2026, 10, 26, 10, 0)],
        ["Thu, 26 Nov 2026 10:00:00 +0100", Date.UTC(2026, 10, 26, 9, 0, 0)],
        ["Thu Nov 26 2026 10:00:00 GMT-0500 (EST)", Date.UTC(2026, 10, 26, 15, 0, 0)],
        ["Sun May 12 2024 02:44:13 GMT+0100 (CET)", Date.UTC(2024, 4, 12, 1, 44, 13)],
        ["Sun, 12 May 2024 02:44:10 GMT", Date.UTC(2024, 4, 12, 2, 44, 10)],
        ["Sat, 02 Jan 2021 03:04:05 GMT", Date.UTC(2021, 0, 2, 3, 4, 5)],
        ["1/2/21", Date.UTC(2021, 0, 2)],
      ];
      const lines = await run(
        "datelocale",
        `for (const s of ${JSON.stringify(samples.map(([s]) => s))}) console.log(new Date(s).getTime());
  for (const s of ["garbage", "13/45/2026", "Nov 32, 2026", ""]) console.log(new Date(s).getTime());
  const d = new Date(1795630959123);
  console.log(new Date(d.toUTCString()).getTime(), new Date(d.toString()).getTime(), new Date(d.toISOString()).getTime());
  `,
      );
      expect(lines.slice(0, samples.length).map(Number)).toEqual(samples.map(([, t]) => t));
      expect(lines.slice(samples.length, samples.length + 4)).toEqual(["NaN", "NaN", "NaN", "NaN"]);
      expect(lines.slice(samples.length + 4)).toEqual(["1795630959000 1795630959000 1795630959123"]);
    }, 60_000);

    test("storing an object with no prototype into an array by a string index works; -0 stays -0 (P17, Hono's RegExpRouter)", async () => {
      const lines = await run(
        "arraystore",
        `const a = []; const k = "2"; a[k] = Object.create(null); console.log(a.length);
  const b = []; b["0"] = -0; const c = []; c["1"] = 0; console.log(Object.is(b[0], -0), Object.is(c[1], 0));
  const handlerMap = []; const indexMap = []; indexMap[2] = 0;
  const data = [[["h", Object.create(null)]]];
  for (const i in indexMap) handlerMap[i] = data[indexMap[i]];
  console.log(handlerMap.length, handlerMap[2][0][0]);
  `,
      );
      expect(lines).toEqual(["3", "true true", "3 h"]);
    }, 60_000);

    test("a binding named like a builtin shadows it in its own scope only (P18, Effect's `const console`)", async () => {
      // Each shadow is the only binding of its name in the program: the stock pass saw only plain declarations and plain params, so a
      // destructured name or a catch parameter compiled `Math.floor(x)` to the builtin, and one `function g(Math)` turned the rewrite off everywhere.
      const lines = await run(
        "shadowscope",
        `const fake = (n) => ({ floor: () => n, keys: () => n, parse: () => n, stringify: () => n, max: () => n, abs: () => n });
  function destructured(o) { const { Math } = o; return Math.floor(1.5); }
  function param({ JSON }) { return JSON.stringify(1); }
  function caught() { try { throw fake("catch"); } catch (Date) { return Date.floor(1.5); } }
  function caughtPattern() { try { throw { Set: fake("pattern") }; } catch ({ Set }) { return Set.floor(1.5); } }
  function forOf() { for (const Promise of [fake("forof")]) return Promise.floor(1.5); }
  function rest(...[Number]) { return Number.floor(1.5); }
  function nested() { const String = fake("nested"); return (() => (() => String.floor(1.5))())(); }
  function unrelated(Symbol) { return Symbol; }
  function real() { return [Math.floor(1.5), Object.keys({ a: 1 }).length, JSON.stringify([1]), Math.max(1, 2), Array.isArray([]), Reflect.has({ a: 1 }, "a")].join(); }
  console.log(destructured({ Math: fake("destructured") }), param({ JSON: fake("param") }), caught(), caughtPattern(), forOf(), rest(fake("rest")), nested(), typeof unrelated(1));
  console.log(real());
  `,
      );
      expect(lines).toEqual(["destructured param catch pattern forof rest nested number", "1,1,[1],2,true,true"]);
    }, 60_000);

    test("a local binding named like a builtin does not change how the runtime compiles Math (P18, abi_rejected on the shared prelude)", async () => {
      const compile = async (name: string, program: string) => {
        const source = join(work, `${name}.js`);
        const out = join(work, `${name}.c`);
        await Bun.write(source, program);
        const run = Bun.spawnSync(["bun", join(root, "runtime/index.js"), "c", source, "-o", out], {
          cwd: work,
          stdout: "pipe",
          stderr: "pipe",
        });
        expect(run.exitCode, new TextDecoder().decode(run.stderr)).toBe(0);
        return Bun.file(out).text();
      };
      const handler = `export default { fetch() { return new Response(String(f())); } };`;
      const plain = await compile("shadow-none", `function f() { return 1; }\n${handler}`);
      const shadowed = await compile("shadow-some", `function f() { const Math = 1; return Math; }\n${handler}`);
      const mathFunctions = (c: string) => new Set(c.match(/p_builtins___Math_\w+/g) ?? []);
      expect(mathFunctions(shadowed)).toEqual(mathFunctions(plain));
    }, 120_000);

    test("a class method or accessor named like a block-scoped binding keeps its name (P19, Effect's get text() on an Alchemy bundle)", async () => {
      const lines = await run(
        "methodkey",
        `const out = [];
  { const text = 1; class A { text() { return "m"; } get g() { return "g"; } static s() { return "s"; } } out.push(new A().text(), new A().g, A.s()); }
  { let text = 1; class B { get text() { return "acc"; } set text(v) { this.v = v; } static get text() { return "sacc"; } } const b = new B(); b.text = 5; out.push(b.text, b.v, B.text, text); }
  function f() { { const text = 1; } class A { get text() { return "acc"; } } var text; return new A().text; }
  out.push(f());
  { const k = "dyn"; class C { [k]() { return "c"; } k() { return "plain"; } } out.push(new C().dyn(), new C().k(), k); }
  { const m = 2; class D { m() { return m; } } out.push(new D().m()); }
  console.log(out.join(" "));
  `,
      );
      expect(lines).toEqual(["m g s acc 5 sacc 1 acc c plain dyn 2"]);
    }, 60_000);
  });
}
