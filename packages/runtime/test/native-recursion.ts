import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { ensurePorfforA21 } from "../../toolchain/src/a21/acquire";
import { standaloneA21Channel, standaloneChannel } from "../../toolchain/src/a21/standalone-channel";

// A helper called directly and from a closure, a recursive one, a generator helper and a later
// same-name declaration. The first is direct-call-only: no #callee and no closure slot, so a
// callee read through the env is a compile error (missing closure env); the rest take the slot.
const program = `const api = { items(xs) {
  function fmt(x) { return "<" + x + ">"; }
  const head = fmt("h");
  return head + xs.map((x) => fmt(x)).join("");
} };
console.log(api.items([1, 2, 3]));
function outer() { function k(n) { return n + 1; } const a = k(2); return a + (() => k(1))(); }
console.log(outer());
function* gen(n) { yield n; }
function genOwner() { const a = [...gen(7)]; return a.join() + [...(() => gen(1))()].join(); }
console.log(genOwner());
function dupTest() { function d(n) { return n ? d(n - 1) : "first"; } function d(n) { return n ? d(n - 1) : "second"; } return d(2); }
console.log(dupTest());
export {};
`;
const want = ["<h><1><2><3>", "5", "71", "second"];

const workdir = await mkdtemp(join(tmpdir(), "sb-native-recursion-"));
try {
  const root = await ensurePorfforA21(standaloneA21Channel(standaloneChannel()));
  const source = join(workdir, "recursion.js");
  const binary = join(workdir, "recursion");
  await writeFile(source, program);
  const compile = Bun.spawnSync(["bun", join(root, "runtime/index.js"), "native", source, "-o", binary], {
    cwd: workdir,
    stdout: "pipe",
    stderr: "pipe",
  });
  assert.equal(compile.exitCode, 0, new TextDecoder().decode(compile.stderr));
  const run = Bun.spawnSync([binary], { stdout: "pipe", stderr: "pipe" });
  assert.equal(run.exitCode, 0, new TextDecoder().decode(run.stderr));
  const lines = stripVTControlCharacters(new TextDecoder().decode(run.stdout)).trim().split("\n");
  assert.deepEqual(lines, want);
  console.log(`ok: ${lines.length} recursion and closure callee programs`);
} finally {
  await rm(workdir, { recursive: true, force: true });
}
