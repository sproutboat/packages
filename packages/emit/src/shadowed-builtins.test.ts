import { describe, expect, test } from "bun:test";
import { emitLocal } from "./emit";
import { findShadowedBuiltins, shadowWarning, SHADOWING_NAMES } from "./shadowed-builtins";

const names = (source: string) => findShadowedBuiltins(source).map((s) => s.name);

describe("findShadowedBuiltins", () => {
  test("finds a binding of every kind, in any scope", () => {
    expect(names("function f() { const console = 1; return console; }")).toEqual(["console"]);
    expect(names("function f(Object) { return Object; }")).toEqual(["Object"]);
    expect(names("const g = (Promise, ...Map) => 1;")).toEqual(["Promise", "Map"]);
    expect(names("function f({ a: Set, b = 1, ...rest }, [Symbol]) {}")).toEqual(["Set", "Symbol"]);
    expect(names("try {} catch (Error) {}")).toEqual(["Error"]);
    expect(names("class Date {} const h = class Math {};")).toEqual(["Date", "Math"]);
    expect(names("var a = function JSON() {}; function Number() {}")).toEqual(["JSON", "Number"]);
    expect(names("for (let performance of []) {}")).toEqual(["performance"]);
  });

  test("does not mistake a use, a property, a string or a label for a binding", () => {
    const source = `console.log("Object"); const o = { console: 1, Object }; o.Promise = Map; x.Set(); const t = \`Symbol\`;\nfetch(console, Object);`;
    expect(names(source)).toEqual([]);
  });

  test("ignores names the probes admitted and names nobody probed", () => {
    expect(names("function f(fetch, URL, setTimeout, process, Buffer, parseInt, Proxy, Foo) {}")).toEqual([]);
    expect(SHADOWING_NAMES.has("fetch")).toBe(false);
  });

  test("names the module and the line within it, from the bundler's headers", () => {
    const bundled =
      "// sb-module:a.mjs\nvar a = 1;\n\n// sb-module:lib/b.mjs\nvar b = 1;\nfunction f() {\n  const console = 1;\n}\n";
    expect(findShadowedBuiltins(bundled)).toEqual([{ name: "console", module: "lib/b.mjs", line: 3 }]);
  });

  test("a bundle that does not parse, or is over the read cap, gives nothing instead of failing the build", () => {
    expect(findShadowedBuiltins("const = ;")).toEqual([]);
    expect(findShadowedBuiltins(`var x = 1;\n${" ".repeat(4 * 1024 * 1024)}const console = 1;`)).toEqual([]);
  });
});

describe("shadowWarning", () => {
  test("is one line under the 400 characters the Cloud keeps, and names the first place", () => {
    const shadows = ["console", "Object", "Promise", "Map", "Set"].flatMap((name) => [
      { name, module: "Stream-x.mjs", line: 6636 },
      { name, module: "Stream-x.mjs", line: 7000 },
    ]);
    const text = shadowWarning(shadows)!;
    expect(text).toContain("console x2 (first at Stream-x.js:6636)");
    expect(text).toContain("and 2 more");
    expect(text).toContain("abi_rejected");
    expect(text.length).toBeLessThan(400);
    expect(shadowWarning([])).toBeNull();
  });
});

describe("through the emit", () => {
  const metadata = {
    main_module: "index.js",
    compatibility_date: "2026-11-26",
    compatibility_flags: ["no_nodejs_compat"],
  };
  const esm = (name: string, content: string) => ({ name, type: "esm" as const, content });

  test("an unminified bundle that declares console in a function warns, a clean one does not", async () => {
    const shadowing = `import { x } from "./lib.js";\nexport default { fetch() { const console = { error() {} }; console.error(x); return new Response("ok"); } };`;
    const result = await emitLocal(
      { modules: [esm("index.js", shadowing), esm("lib.js", "export const x = 1;")], metadata },
      { name: "t" },
    );
    expect(result.warnings.join("\n")).toMatch(/the bundle declares console x1 \(first at index\.js:\d+\)/);
    const clean = `import { x } from "./lib.js";\nexport default { fetch() { return new Response(String(x)); } };`;
    const ok = await emitLocal(
      { modules: [esm("index.js", clean), esm("lib.js", "export const x = 1;")], metadata },
      { name: "t" },
    );
    expect(ok.warnings.join("\n")).not.toContain("built-ins");
  });
});
