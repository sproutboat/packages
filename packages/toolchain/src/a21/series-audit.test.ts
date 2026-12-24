import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SERIES_DIR, listSeries } from "../../../../scripts/porffor-patches";
import { extractPatchedTree } from "./patched-tree";

// Audit metadata for the alpha 28 series: themes, per-patch markers, fixup parent links, generated table and 0025 correctness.
// Read-only on the pinned vendor archive and patch series.

const temporary: string[] = [];
afterAll(async () => {
  await Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

// theme, patch number prefixes, class, disposition. Ours-class patches are grouped by the subsystem/theme they make
// app-independent; upstream patches stay separate so a new alpha can drop each one alone.
const THEMES = [
  ["host/build integration", ["0001", "0002", "0015"], "ours", "consolidate"],
  ["builtins megamorphic cache freeze", ["0014", "0020", "0021"], "ours", "consolidate"],
  ["module and global determinism (P4, P6, P7, P14)", ["0004", "0005", "0006", "0011"], "ours", "consolidate"],
  [
    "codegen unit/name/dispatch determinism (P1, P5, P6, P8, suspension)",
    ["0007", "0008", "0009", "0023"],
    "ours",
    "consolidate",
  ],
  ["render ABI layout and fork thunk table (P2, P3, P3b, P6)", ["0010", "0022", "0024"], "ours", "consolidate"],
  ["unit-relative addressing in split mode (069)", ["0026"], "ours", "keep"],
  ["interface dump hook for the app ABI (069)", ["0027"], "ours", "keep"],
  ["collector hooks", ["0012"], "ours", "keep"],
  ["per-request CPU stamp", ["0013"], "ours", "keep"],
  ["intrinsic refusal (security)", ["0016"], "ours", "keep"],
  ["string repeat doubling", ["0003"], "upstream", "drop-candidate"],
  ["numeric compare/Math intrinsics (117 B)", ["0017"], "upstream", "keep"],
  ["self-reference callee (P21)", ["0018"], "upstream", "keep"],
  ["builtin shadow name index (P22)", ["0019"], "upstream", "keep"],
  ["typed array element access (P20/P20b)", ["0025"], "upstream", "keep"],
  ["codegen whole-program walks (speed only)", ["0028", "0029", "0030"], "upstream", "keep"],
  ["generated builtins_precompiled.js", ["0031"], "generated", "generated"],
] as const;

// One added line from each patch that is still in the shipped tree: if an alpha rebase drops or rewrites it, this
// test fails and asks for a deliberate decision instead of letting a pass go missing silently.
const MARKERS = [
  ["0001", "compiler/index.js", "SB_EXTRA_CFLAGS"],
  ["0002", "compiler/builtins.js", "writable: true, // sproutboat: navigator is writable"],
  ["0003", "compiler/builtins/string.ts", "while (filled * 2 <= total) {"],
  ["0004", "compiler/modules.js", "export const appModuleIds = new Set();"],
  ["0005", "compiler/modules.js", "shared-prelude\\.js$"],
  ["0006", "compiler/modules.js", "if (process.env.SB_GLOBALS_PIN) {"],
  ["0007", "compiler/codegen.js", "let classUnit = null; // sproutboat P1"],
  ["0008", "compiler/codegen.js", "name: '#shared_' + label.replace("],
  ["0009", "compiler/codegen.js", "#func_cache_${func.start ?? func.name}"],
  ["0010", "compiler/render.js", "const dbase = {}, zbase = {};"],
  ["0011", "compiler/modules.js", "typeof Prefs.sbEntryFile === 'string'"],
  ["0012", "compiler/render.js", "#define PORF_GC_PF_SEALED 16u"],
  ["0013", "compiler/render.js", "#define PORF_REACTION_CPU 48"],
  ["0014", "compiler/builtins/_internal_object.ts", "let icMegaFrozen: i32 = 0;"],
  ["0015", "runtime/node/process.js", "porf_argv && porf_argv["],
  ["0016", "compiler/refuse.js", "export const REFUSED_MARK = 'SB_INPUT_REFUSED';"],
  ["0017", "compiler/codegen.js", "const fromCmp = c => op === '<'"],
  ["0018", "compiler/codegen.js", "if (func === scope && func.selfAware && !func.ast?._reassigned) {"],
  ["0019", "compiler/codegen.js", "userFuncsByName.get(name) ?? null"],
  ["0020", "compiler/builtins/_internal_object.ts", "(u32)${keyPtr} < porf_static_end;"],
  ["0021", "compiler/builtins/_internal_object.ts", "${isStatic} = (u32)${keyPtr} < porf_static_end;"],
  ["0022", "compiler/render.js", "const fnrecBase = 1048576; off = fnrecBase;"],
  ["0023", "compiler/codegen.js", "const suspendPositionsCache = new WeakMap();"],
  ["0024", "compiler/render.js", "(*const porf_thk["],
  ["0025", "compiler/codegen.js", "const TYPED_ARRAY_SHARED_KINDS = TYPED_ARRAY_ELEMENT_KINDS.filter"],
  ["0026", "compiler/render.js", "const dataRelocs = [];"],
  ["0027", "compiler/codegen.js", "globalThis.__sbPreludeDefinedKeys = prelude;"],
  ["0028", "compiler/codegen.js", "if (callsFunctionCtor) specializeFunctionSources(program);"],
  ["0029", "compiler/codegen.js", "// also sets dynamicScope: with or direct eval anywhere"],
  ["0030", "compiler/codegen.js", "const scanBuiltinWrites = program => {"],
] as const;

// Fixup patches that edit lines a parent patch added on alpha 28; a squash is safe by construction.
const FIXUP_PARENTS = [
  ["0020", "0014"],
  ["0021", "0020"],
  ["0022", "0010"],
] as const;

function patchText(prefix: string): string {
  const name = listSeries().find((file) => file.startsWith(prefix));
  if (name === undefined) throw new Error(`no patch ${prefix}`);
  return readFileSync(join(SERIES_DIR, name), "utf8");
}

function diffLines(prefix: string, sign: "+" | "-"): string[] {
  const text = patchText(prefix);
  return text
    .slice(text.indexOf("\ndiff --git"))
    .split("\n")
    .filter((line) => line.startsWith(sign) && !line.startsWith(`${sign}${sign}${sign}`))
    .map((line) => line.slice(1).trim())
    .filter((line) => line.length > 0);
}

function touchedFiles(prefix: string): string[] {
  const text = patchText(prefix);
  return [...text.matchAll(/^diff --git a\/(.+) b\//gm)].map((match) => match[1] ?? "");
}

function classOf(prefix: string): string {
  const text = patchText(prefix);
  const message = text.slice(0, text.indexOf("\n---\n"));
  return /^Class: (ours|upstream|generated)$/m.exec(message)?.[1] ?? "";
}

test("every patch is classified once in a theme, the theme has one class, and fixups only squash into their parent", () => {
  const names = listSeries();
  const numbers = names.map((name) => name.slice(0, 4));
  const classified: string[] = THEMES.flatMap(([, members]) => [...members]);
  expect([...classified].sort()).toEqual([...numbers].sort());
  expect(new Set(classified).size).toBe(classified.length);
  for (const [, members, cls] of THEMES) {
    for (const prefix of members) expect(classOf(prefix), `${prefix} class`).toBe(cls);
  }
  // The generated table is always the last patch.
  expect(numbers.at(-1)).toBe("0031");
  for (const [child, parent] of FIXUP_PARENTS) {
    const childFiles = touchedFiles(child);
    expect(childFiles).toEqual(touchedFiles(parent));
    const parentAdded = new Set(diffLines(parent, "+"));
    const shared = diffLines(child, "-").filter((line) => parentAdded.has(line));
    expect(shared.length, `${child} edits ${parent}'s lines`).toBeGreaterThan(0);
  }
});

test("every patch has a marker that survives in the shipped tree and the generated builtins regenerate byte for byte", async () => {
  const root = await extractPatchedTree();
  temporary.push(root);
  for (const [prefix, file, marker] of MARKERS) {
    const text = await readFile(join(root, file), "utf8");
    expect(text, `${prefix} marker in ${file}`).toContain(marker);
  }
  const table = join(root, "compiler/builtins_precompiled.js");
  const before = await readFile(table, "utf8");
  const run = Bun.spawnSync([process.execPath, join(root, "compiler/precompile.js")], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(run.exitCode, new TextDecoder().decode(run.stderr)).toBe(0);
  expect(await readFile(table, "utf8")).toBe(before);
}, 120_000);

test("typed array detached views read undefined for known and unknown receivers across element kinds (0025 correctness half)", async () => {
  const root = await extractPatchedTree();
  temporary.push(root);
  const work = join(root, "work-detached");
  await mkdir(work);
  await writeFile(
    join(work, "detached.js"),
    [
      "const out = [];",
      'const fmt = v => v === undefined ? "u" : typeof v === "bigint" ? v + "n" : String(v);',
      "function get(a, i) { return a[i]; }",
      "get([1], 0);",
      "const KINDS = [ Uint8Array, Uint8ClampedArray, Int32Array, Uint32Array, Float64Array, BigInt64Array ];",
      "for (const C of KINDS) {",
      "  const big = C === BigInt64Array;",
      "  const v = new C(4);",
      "  v[0] = big ? 7n : 7;",
      "  const buf = v.buffer;",
      "  const moved = buf.transfer();",
      '  out.push(C.name + " read " + fmt(v[0]) + " " + fmt(get(v, 0)) + " " + fmt(new C(moved)[0]));',
      "  v[0] = big ? 9n : 9;",
      '  out.push(C.name + " write " + fmt(v[0]) + " " + fmt(get(v, 0)) + " " + fmt(new C(moved)[0]));',
      "}",
      "const fixed = new Int32Array(2);",
      "fixed[0] = 5;",
      "fixed.buffer.transfer();",
      'out.push("fixed " + fmt(fixed[0]));',
      "console.log(out.join('\\n'));",
    ].join("\n"),
  );
  const binary = join(work, "detached");
  const compile = Bun.spawnSync(
    ["bun", join(root, "runtime/index.js"), "native", join(work, "detached.js"), "-o", binary, "-O0"],
    {
      cwd: work,
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  expect(compile.exitCode, new TextDecoder().decode(compile.stderr)).toBe(0);
  const run = Bun.spawnSync([binary], { stdout: "pipe", stderr: "pipe" });
  expect(run.exitCode, new TextDecoder().decode(run.stderr)).toBe(0);
  const expected: string[] = [];
  for (const name of [
    "Uint8Array",
    "Uint8ClampedArray",
    "Int32Array",
    "Uint32Array",
    "Float64Array",
    "BigInt64Array",
  ]) {
    const old = name === "BigInt64Array" ? "7n" : "7";
    expected.push(`${name} read u u ${old}`, `${name} write u u ${old}`);
  }
  expected.push("fixed u");
  expect(new TextDecoder().decode(run.stdout).trim().split("\n")).toEqual(expected);
}, 180_000);
