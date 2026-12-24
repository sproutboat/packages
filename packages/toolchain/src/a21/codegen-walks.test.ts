import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SERIES_DIR, listSeries } from "../../../../scripts/porffor-patches";
import { extractPatchedTree } from "./patched-tree";

// Patches 0028 to 0030 skip or merge whole-program walks of codegen and must not change its output. Each program is compiled by the shipped
// tree, by that tree without the three patches (same C), and by one whose walks report nothing found (other C, so the program tests its walk).

const WALK_PATCHES_LAST_FIRST = ["0030", "0029", "0028"];

const temporary: string[] = [];
afterAll(async () => {
  await Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function patchedTree(): Promise<string> {
  const root = await extractPatchedTree();
  temporary.push(root);
  return root;
}

async function treeWithoutWalkPatches(): Promise<string> {
  const root = await patchedTree();
  for (const prefix of WALK_PATCHES_LAST_FIRST) {
    const name = listSeries().find((file) => file.startsWith(prefix));
    if (name === undefined) throw new Error(`no patch ${prefix}`);
    const undo = Bun.spawnSync(["git", "apply", "-R", join(SERIES_DIR, name)], {
      cwd: root,
      // Inside a repository `git apply` silently skips files outside its working directory.
      env: { ...process.env, GIT_CEILING_DIRECTORIES: join(root, "..") },
      stderr: "pipe",
    });
    expect(undo.exitCode, new TextDecoder().decode(undo.stderr)).toBe(0);
  }
  const codegen = await readFile(join(root, "compiler/codegen.js"), "utf8");
  for (const name of ["const scanDynamicScope =", "const shadowedBuiltinNames ="]) expect(codegen).toContain(name);
  expect(codegen).not.toContain("callsFunctionCtor");
  return root;
}

async function treeFindingNothing(): Promise<string> {
  const root = await patchedTree();
  const file = join(root, "compiler/codegen.js");
  let codegen = await readFile(file, "utf8");
  for (const [found, nothing] of [
    ["if (![ ...classes ].some(x => assigned.has(x))) return;", "return;"],
    ["callsFunctionCtor = true;", ";"],
    ["dynamicScope = true;", ";"],
    ["shadowed.add(id.name);", ";"],
  ] as const) {
    expect(codegen.split(found).length, found).toBe(2);
    codegen = codegen.replace(found, nothing);
  }
  await writeFile(file, codegen);
  return root;
}

const trees = Promise.all([patchedTree(), treeWithoutWalkPatches(), treeFindingNothing()]);

/** Compiles the program files in one process, in order, and returns the C of the last one. */
async function lastC(root: string, sources: string[]): Promise<string> {
  const work = await realpath(await mkdtemp(join(tmpdir(), "sb-a21-walks-")));
  temporary.push(work);
  const driver = join(work, "driver.js");
  await mkdir(join(work, "out"));
  for (const [i, source] of sources.entries()) await writeFile(join(work, `p${i}.js`), source);
  await writeFile(
    driver,
    `import { readFileSync } from "node:fs";
const last = ${sources.length - 1};
process.argv = [process.argv[0], process.argv[1], "--quiet"];
const compile = (await import(${JSON.stringify(join(root, "compiler/index.js"))})).default;
for (let i = 0; i <= last; i++) {
  globalThis.file = "p" + i + ".js";
  process.argv = [process.argv[0], process.argv[1], "--quiet", "-o=" + ${JSON.stringify(join(work, "out"))} + "/p" + i + ".c"];
  globalThis.argvChanged?.();
  compile(readFileSync(${JSON.stringify(work)} + "/p" + i + ".js", "utf8"));
}
`,
  );
  const run = Bun.spawnSync([process.execPath, driver], { cwd: work, stdout: "pipe", stderr: "pipe" });
  expect(run.exitCode, new TextDecoder().decode(run.stderr)).toBe(0);
  return readFile(join(work, "out", `p${sources.length - 1}.c`), "utf8");
}

// `later(q, bump())` copies q before bump() runs only when code the compiler cannot see may write q.
const COPIES = `let count = 0;
function bump() { return ++count; }
function later(a, b) { return a + b; }
function copies(o) { let q = o; return later(q, bump()); }
console.log(copies(1));
`;

const PROGRAMS = {
  "class assigned at top level": `class K { v() { return 1; } }
if (new K().v() === 1) K = class { v() { return 2; } };
console.log(new K().v());`,
  "class assigned in a nested arrow": `function f() {
  class K { v() { return 1; } }
  const swap = () => { K = class { v() { return 2; } }; };
  swap();
  return new K().v();
}
console.log(f());`,
  "class updated with ++": `class K { v() { return 1; } }
K++;
console.log(typeof K);`,
  "class updated with -- in a block": `{ class K { v() { return 1; } } (() => { K--; })(); console.log(typeof K); }`,
  "Function(...) with a parameter in its source": `function make(a, b) { return Function("x", "return x + " + a + " + " + b); }
console.log(make(1, 2)(3));`,
  "new Function(...) with a parameter in its source": `function make(a, b) { return new Function("x", "return x + " + a + " + " + b); }
console.log(make(1, 2)(3));`,
  "new Function(...) inside a nested arrow": `function make(a) { return [1].map(() => new Function("x", "return x * " + a))[0]; }
console.log(make(4)(3));`,
  with: `${COPIES}function w(o) { with (o) { return z; } }
console.log(w({ z: 3 }));`,
  "direct eval of a known source": `${COPIES}function e() { var z = 2; return eval("z + 1"); }
console.log(e());`,
  "direct eval of an unknown source": `${COPIES}function e(s) { try { return eval(s); } catch (x) { return 0; } }
console.log(e(String(count)));`,
  "direct eval inside an arrow in a method": `${COPIES}class E { m(v) { const f = () => { var z = v; return (function () { return eval("z + 1"); })(); }; return f(); } }
console.log(new E().m(2));`,
  "indirect eval": `${COPIES}console.log((0, eval)("1 + 1"));`,
  "builtin name bound by a parameter": `function own(JSON) { return JSON; }
console.log(own(1), new Function("return JSON.parse('2')")());`,
  "builtin name bound by an arrow parameter": `const own = (JSON) => JSON;
console.log(own(1), new Function("return JSON.parse('2')")());`,
  "builtin name bound by a local variable": `function own() { var Math = { abs: () => 7 }; return Math.abs(1); }
console.log(own(), new Function("return Math.abs(-2)")());`,
  "builtin name bound by a function expression's parameter": `const own = function (JSON) { return JSON; };
console.log(own(1), new Function("return JSON.parse('2')")());`,
  "builtin name bound by a local class": `function own() { class Reflect {} return typeof Reflect; }
console.log(own(), new Function("return Reflect.ownKeys({ a: 1 }).length")());`,
  "builtin name bound by a local function": `function own() { function JSON() {} return typeof JSON; }
console.log(own(), new Function("return JSON.parse('2')")());`,
  "builtin members assigned while the name is bound elsewhere": `function own(Math) { return Math; }
Math.max = () => 9;
Number.parseFloat = Number.parseFloat || (() => 1);
delete Math.min;
console.log(own(1), Math.max(1, 2), Math.min, new Function("return Math.max(1, 2) + Math.abs(-2)")());`,
};

// Programs where a walk finds something that changes nothing: compared with the tree before the patches only.
const NEUTRAL_PROGRAMS = {
  "nothing to find": COPIES,
  "class and an unrelated assignment": `class K { v() { return 1; } }
let n = 0;
n = 2;
n++;
console.log(new K().v() + n);`,
  "class assigned by destructuring": `class K { v() { return 1; } }
try { ({ K } = { K: class { v() { return 2; } } }); } catch (e) {}
console.log(typeof K);`,
  "class expression assigned under its own name": `let K = class K { v() { return typeof K; } };
K = class K { v() { return 2; } };
console.log(new K().v());`,
  "Function under another name": `const F = Function;
function make(a) { return new F("x", "return x * " + a); }
console.log(make(3)(2));`,
  "eval bound by a parameter": `${COPIES}function e(eval) { return eval("1"); }
console.log(e((s) => s));`,
  "builtin members assigned": `Math.max = () => 9;
JSON.parse ||= () => 1;
console.log(Math.max(1, 2), JSON.parse("3"));`,
};

for (const [name, source] of Object.entries(PROGRAMS))
  test(`codegen walks (0028 to 0030), ${name}: same C as without the patches`, async () => {
    const [shipped, without, blind] = await trees;
    const c = await lastC(shipped, [source]);
    expect(c === (await lastC(without, [source])), "C equal to the tree without the patches").toBe(true);
    expect(c === (await lastC(blind, [source])), "C equal to a tree whose walks find nothing").toBe(false);
  }, 60_000);

for (const [name, source] of Object.entries(NEUTRAL_PROGRAMS))
  test(`codegen walks (0028 to 0030), ${name}: same C as without the patches`, async () => {
    const [shipped, without] = await trees;
    expect((await lastC(shipped, [source])) === (await lastC(without, [source]))).toBe(true);
  }, 60_000);

test("codegen walks (0028 to 0030): a compile keeps nothing the walks found in an earlier one", async () => {
  const [shipped, without] = await trees;
  const sources = [
    PROGRAMS["class assigned in a nested arrow"],
    PROGRAMS["direct eval of an unknown source"],
    PROGRAMS["builtin name bound by a parameter"],
    COPIES,
  ];
  expect((await lastC(shipped, sources)) === (await lastC(without, sources))).toBe(true);
}, 60_000);
