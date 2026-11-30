/**
 * A diagnostic, not a gate: the compiler resolves some global names by name in every scope, so a local `console` ends the
 * build `abi_rejected`. Minified bundles have none; the CLI build fails the same way. Say which names, before the compile.
 */
import { parseModule, type ESTree } from "meriyah";
import { positionOf } from "./source-check";

/** Locals with these names were `abi_rejected` against generation 80e72694, one probe each (2026-12-01); probed-and-admitted names (`fetch`, `URL`, ...) and unprobed ones are left out. */
export const SHADOWING_NAMES: ReadonlySet<string> = new Set([
  "Array",
  "ArrayBuffer",
  "Atomics",
  "BigInt",
  "Boolean",
  "DataView",
  "Date",
  "Error",
  "FinalizationRegistry",
  "Function",
  "Iterator",
  "JSON",
  "Map",
  "Math",
  "Number",
  "Object",
  "Promise",
  "RangeError",
  "Reflect",
  "RegExp",
  "Set",
  "SharedArrayBuffer",
  "String",
  "Symbol",
  "TypeError",
  "Uint8Array",
  "WeakMap",
  "WeakRef",
  "WeakSet",
  "console",
  "performance",
]);

export type Shadow = { name: string; module: string; line: number };

/** Only the offset where a node starts is kept, as in source-check.ts (a `range` array costs several times the memory). */
const POSITIONS = { start: true, end: false, range: false } as const;

/** Past this the bundle is not read again: the parse costs about 0.6 GB per 8 MiB and the emit unit has 400 MiB. The check is a hint. */
const MAX_SCANNED_BYTES = 4 * 1024 * 1024;

const MAX_REPORTED = 200;

/* oxlint-disable anti-slop/no-unsafe-dictionary-type, anti-slop/no-unknown-parameters, anti-slop/no-runtime-typeof, anti-slop/require-safety-comment-for-type-assertion -- a generic walk over the parser's own tree: node shapes are the ESTree union */
type Node = { type: string; start?: number; [key: string]: unknown };

const isNode = (value: unknown): value is Node =>
  typeof value === "object" && value !== null && typeof (value as Node).type === "string";

/** The identifiers a binding pattern declares. */
function patternNames(pattern: unknown, out: Node[]): void {
  if (!isNode(pattern)) return;
  switch (pattern.type) {
    case "Identifier":
      out.push(pattern);
      return;
    case "ObjectPattern":
      for (const property of pattern.properties as unknown[]) {
        if (!isNode(property)) continue;
        patternNames(property.type === "Property" ? property.value : property, out);
      }
      return;
    case "ArrayPattern":
      for (const element of pattern.elements as unknown[]) patternNames(element, out);
      return;
    case "AssignmentPattern":
      patternNames(pattern.left, out);
      return;
    case "RestElement":
      patternNames(pattern.argument, out);
      return;
    default:
  }
}

/** Every binding the program declares (`var`/`let`/`const`, functions and their parameters, classes, catch parameters), as the identifier nodes. */
function bindings(program: ESTree.Program): Node[] {
  const out: Node[] = [];
  const pending: unknown[] = [program];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    if (Array.isArray(node)) {
      pending.push(...(node as unknown[]));
      continue;
    }
    if (!isNode(node)) continue;
    switch (node.type) {
      case "VariableDeclarator":
        patternNames(node.id, out);
        break;
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression":
        if (isNode(node.id)) patternNames(node.id, out);
        for (const param of node.params as unknown[]) patternNames(param, out);
        break;
      case "ClassDeclaration":
      case "ClassExpression":
        if (isNode(node.id)) patternNames(node.id, out);
        break;
      case "CatchClause":
        patternNames(node.param, out);
        break;
      default:
    }
    for (const key in node) {
      const child = node[key];
      if (typeof child === "object" && child !== null) pending.push(child);
    }
  }
  return out;
}

/** The module a bundled offset belongs to: the bundler prints `// sb-module:<path>` (or `sb-file:`, `sb-shim:`, ...) above each. */
function moduleAt(source: string, offset: number) {
  const header = source.lastIndexOf("\n// sb-", offset);
  const lineOf = (at: number) => positionOf(source, at).line;
  if (header < 0) return { name: "the module", line: lineOf(offset) };
  const text = source.slice(header + 1, source.indexOf("\n", header + 1));
  const name = text.replace(/^\/\/ sb-[a-z]+:/, "");
  return { name, line: lineOf(offset) - lineOf(header + 1) };
}

/** Every binding in the bundled output that is named like a built-in the compiler is known to resolve by name. Empty when the output is too big to read again, or does not parse. */
export function findShadowedBuiltins(bundled: string): Shadow[] {
  if (bundled.length > MAX_SCANNED_BYTES) return [];
  let program: ESTree.Program;
  try {
    program = parseModule(bundled, { ranges: POSITIONS });
  } catch {
    return [];
  }
  const out: Shadow[] = [];
  // The walk uses a stack, so source order is restored here: the first of a name is the first in the file.
  const found = bindings(program).sort((a, b) => (a.start ?? 0) - (b.start ?? 0));
  for (const id of found) {
    const name = String(id.name);
    if (!SHADOWING_NAMES.has(name)) continue;
    // Locating one costs a pass over the source up to it: a few hundred are plenty to name the culprits.
    if (out.length >= MAX_REPORTED) break;
    const at = moduleAt(bundled, id.start ?? 0);
    out.push({ name, module: at.name, line: at.line });
  }
  return out;
}

/* oxlint-enable anti-slop/no-unsafe-dictionary-type, anti-slop/no-unknown-parameters, anti-slop/no-runtime-typeof, anti-slop/require-safety-comment-for-type-assertion */

/** One line for the build log (the Cloud keeps 400 characters of a warning), or null when nothing is to blame. */
export function shadowWarning(shadows: readonly Shadow[]): string | null {
  if (shadows.length === 0) return null;
  const byName = new Map<string, Shadow[]>();
  for (const shadow of shadows) byName.set(shadow.name, [...(byName.get(shadow.name) ?? []), shadow]);
  const parts = [...byName].slice(0, 3).map(([name, list]) => {
    const first = list[0]!;
    return `${name} x${list.length} (first at ${first.module.replace(/\.mjs$/, ".js")}:${first.line})`;
  });
  const more = byName.size > 3 ? ` and ${byName.size - 3} more` : "";
  return `the bundle declares ${parts.join(", ")}${more}: names of built-ins. The compiler resolves such names program-wide, so the build can end abi_rejected (shared-prelude). Minify the bundle (Alchemy default) or rename them`;
}
