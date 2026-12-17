import { expect, test } from "bun:test";
import {
  DYNAMIC_IMPORT_FN,
  dynamicImportHelper,
  IMPORT_META_URL,
  inlineDynamicImports,
  inlineImportMeta,
  inlineWorkersImports,
  readBindingsFromEnv,
} from "./wrap";

const META = "const __sbImportMeta = ";

test("a body without import.meta is returned as it was", () => {
  const body = "const a = 1;\nconst b = 'import.meta.env';";
  expect(inlineImportMeta(body)).toBe(body);
});

test("every use of import.meta reads one object with url, main and resolve", () => {
  for (const use of [
    "import.meta.url",
    "import.meta.env",
    "import.meta.env?.MODE",
    "import.meta?.env",
    "{ ...import.meta.env }",
    "{ ...import.meta }",
    "import.meta.resolve('./x')",
    "import.meta['env']",
    "(import.meta)",
  ]) {
    const out = inlineImportMeta(`const v = ${use};`);
    expect(out.startsWith(META)).toBe(true);
    expect(out).toContain(`url: "${IMPORT_META_URL}"`);
    expect(out).not.toMatch(/\bimport\.meta\b/);
    expect(out.endsWith(`const v = ${use.replaceAll("import.meta", "__sbImportMeta")};`)).toBe(true);
  }
});

test("import.meta in a string, a comment or a member name is not touched", () => {
  const body = [
    "const a = 'import.meta.env';",
    'const b = "see import.meta.url";',
    "// import.meta.env here",
    "/* import.meta.env */",
    "const c = x.import.meta;",
    "const d = `import.meta.env`;",
    "const e = `<${'a'}> import.meta`;",
  ].join("\n");
  expect(inlineImportMeta(body)).toBe(body);
});

test("a template interpolation is code, so its import.meta is rewritten", () => {
  const out = inlineImportMeta("const s = `${import.meta.url} import.meta`;");
  expect(out).toContain("const s = `${__sbImportMeta.url} import.meta`;");
});

test("the object is declared once, ahead of the first use", () => {
  const out = inlineImportMeta("a(import.meta.url);\nb(import.meta.env);");
  expect(out.split(META).length).toBe(2);
  expect(out.indexOf(META)).toBe(0);
});

test("repeated calls behave the same (no regex state is kept)", () => {
  for (let i = 0; i < 3; i++) expect(inlineImportMeta("x(import.meta.env)").startsWith(META)).toBe(true);
});

// Compat sprint wave 1.
import {
  dynamicImports,
  inlineNodeDynamicImports,
  maskNonCode,
  neutraliseExports,
  neutraliseExportsDetailed,
  wrapNativeFetchHandler,
} from "./wrap";

test("maskNonCode keeps length and lines and blanks strings, templates, comments and regex bodies, not template expressions", () => {
  const src = "var a='x\\'y',b=`t${f(\"q\")+`n${1}`}u`,c=/a'b/g;// it's\n/* x\ny */var d=e/2/f;";
  const masked = maskNonCode(src);
  expect(masked.length).toBe(src.length);
  expect(masked.split("\n").length).toBe(src.split("\n").length);
  expect(masked).toBe(
    ["var a='    ',b=` ${f(\" \")+` ${1}`} `,c=/   /g;       ", "    ", "    var d=e/2/f;"].join("\n"),
  );
});

test("dynamicImports finds literal specifiers and whether a failure is caught", () => {
  const src = "try{await import(`node:sqlite`)}catch{}\nawait import('./a.js');\nimport(x);\n'import(\"y\")';";
  const sites = dynamicImports(src);
  expect(sites.map((s) => [s.specifier, s.handled])).toEqual([
    ["node:sqlite", true],
    ["./a.js", false],
    [null, false],
  ]);
});

test("a caught import of a node: module becomes a rejected promise; a string with the same text is left alone", () => {
  const src =
    "var m=\"import('node:fs')\";async function f(){try{return await import(/*x*/`node:sqlite`)}catch{return null}}";
  const out = inlineNodeDynamicImports(src);
  expect(out).toContain("\"import('node:fs')\"");
  expect(out).toContain('Promise.reject(new Error("node:sqlite is not available"))');
  expect(out).not.toContain("import(/*x*/");
});

// A Rolldown bundle ends in `export{Rn as C,__name as D,...,qK as default}` and has its own `var D`: the aliases used to become
// `const D = __name`, a SyntaxError that only the compile reported.
const ROLLDOWN = [
  "var D=1;var __name=(f)=>f;var Rn=class Chat{};var qK={fetch(){return new Response(String(D));}};",
  "export{Rn as C,__name as D,Rn as Chat,qK as default};",
].join("\n");

test("exported names that collide with the bundle's own names are not declared", () => {
  const out = neutraliseExports(ROLLDOWN)!;
  expect(out).not.toMatch(/const D\b/);
  expect(() => new Function(out)).not.toThrow();
  expect(neutraliseExportsDetailed(ROLLDOWN)!.aliases).toEqual({ C: "Rn", D: "__name", Chat: "Rn" });
});

test("a Durable Object class exported under another name is registered from the export table", () => {
  const bindings = {
    kv: [],
    secrets: [],
    d1: [],
    r2: [],
    queues: [],
    analytics: [],
    do: [{ binding: "CHAT", className: "Chat" }],
    services: [],
    crons: [],
    ratelimiters: [],
    assets: "",
  };
  const wrapped = wrapNativeFetchHandler(
    ROLLDOWN,
    "",
    {},
    bindings,
    8080,
    "2026-11-20",
    "app",
    undefined,
    "broker",
    undefined,
    "always",
  );
  expect(wrapped).toContain('__sbRegisterDO({ "Chat": __sbExports["Chat"] })');
  expect(() => new Function(wrapped.replace(/export default/, "return"))).not.toThrow();
});

test("a bundle with no renamed export compiles to the text it always did", () => {
  const out = neutraliseExports("class Counter{}\nexport{Counter,x as default};")!;
  expect(out).toBe("class Counter{}\nconst __sbHandlers = x;");
});

test("the issue example with export default { in a string still rewrites the trailing export block", () => {
  const source = [
    'const msg = "write export default { fetch } in your entry";',
    "const h = { fetch() { return new Response(msg); } };",
    "export { h as default };",
  ].join("\n");
  const out = neutraliseExports(source)!;
  expect(out).toContain("const __sbHandlers = h;");
  expect(out).not.toContain("export { h as default }");
  expect(() => new Function(out)).not.toThrow();
  const wrapped = wrapNativeFetchHandler(source, "// prelude\n");
  expect(wrapped).toContain("const __sbHandlers = h;");
  expect(wrapped).not.toContain("export { h as default }");
});

test("export default { in strings of each form does not hide the trailing export block", () => {
  const declarations = [
    'const msg = "write export default { fetch } in your entry";',
    "const msg = 'write export default { fetch } in your entry';",
    "const msg = `write\n  export default { fetch } in your entry`;",
  ];
  for (const decl of declarations) {
    const source = `${decl}\nconst h = { fetch() { return new Response(msg); } };\nexport { h as default };`;
    const out = neutraliseExports(source)!;
    expect(out.startsWith(decl), decl).toBe(true);
    expect(out).toContain("const __sbHandlers = h;");
    expect(() => new Function(out)).not.toThrow();
  }
});

test("export default { in line and block comments does not hide the trailing export block", () => {
  const comments = [
    "// write export default { fetch } in your entry",
    "/*\nexport default { fetch } in your entry\n*/",
  ];
  for (const comment of comments) {
    const source = `${comment}\nconst h = { fetch() { return new Response("ok"); } };\nexport { h as default };`;
    const out = neutraliseExports(source)!;
    expect(out.startsWith(comment), comment).toBe(true);
    expect(out).toContain("const __sbHandlers = h;");
    expect(() => new Function(out)).not.toThrow();
  }
});

test("a real export default { fetch } is still rewritten as before", () => {
  const source = [
    "export function helper() { return 1; }",
    "export default { fetch() { return new Response(String(helper())); } };",
  ].join("\n");
  expect(neutraliseExports(source)).toBe(
    [
      "function helper() { return 1; }",
      "const __sbHandlers = { fetch() { return new Response(String(helper())); } };",
    ].join("\n"),
  );
});

test("export declarations inside a template literal keep their text and the handler is still found", () => {
  const source = [
    "const doc = `",
    "  export function hello() {}",
    "  `;",
    "export default { fetch() { return new Response(doc) } }",
  ].join("\n");
  const out = neutraliseExports(source)!;
  expect(out).toBe(
    [
      "const doc = `",
      "  export function hello() {}",
      "  `;",
      "const __sbHandlers = { fetch() { return new Response(doc) } }",
    ].join("\n"),
  );
  const wrapped = wrapNativeFetchHandler(source, "// prelude\n");
  expect(wrapped).toContain("const doc = `\n  export function hello() {}\n  `;");
  expect(wrapped).toContain("const __sbHandlers = { fetch() { return new Response(doc) } }");
});

test("export declarations inside a block comment keep their text and the handler is still found", () => {
  const comment = "/*\nexport function hello() {}\nexport const x = 1;\n*/";
  const source = `${comment}\nexport default { fetch() { return new Response("ok") } }`;
  const out = neutraliseExports(source)!;
  expect(out).toBe(`${comment}\nconst __sbHandlers = { fetch() { return new Response("ok") } }`);
  const wrapped = wrapNativeFetchHandler(source, "// prelude\n");
  expect(wrapped).toContain(comment);
});

test("export default class inside a template literal or block comment is not treated as the handler", () => {
  for (const text of [
    "const doc = `\nexport default class Fake {}\n`;",
    '/*\nexport default class Fake {}\n*/\nconst doc = "ok";',
  ]) {
    const source = `${text}\nconst h = { fetch() { return new Response(doc); } };\nexport { h as default };`;
    const out = neutraliseExports(source)!;
    expect(out.startsWith(text), text).toBe(true);
    expect(out).toContain("const __sbHandlers = h;");
    expect(out).not.toContain("const __sbHandlers = class");
  }
});

test("real export declarations are still rewritten as before", () => {
  const objectSource = [
    "export async function a() {}",
    "export function b() {}",
    "export class C {}",
    "export const d = 1;",
    "export let e = 2;",
    "export var f = 3;",
    "export default { fetch() { return new Response() } };",
  ].join("\n");
  expect(neutraliseExports(objectSource)).toBe(
    [
      "async function a() {}",
      "function b() {}",
      "class C {}",
      "const d = 1;",
      "let e = 2;",
      "var f = 3;",
      "const __sbHandlers = { fetch() { return new Response() } };",
    ].join("\n"),
  );
  const classSource = [
    "export class Counter {}",
    "export default class App extends WorkerEntrypoint { fetch() {} }",
  ].join("\n");
  expect(neutraliseExports(classSource)).toBe(
    ["class Counter {}", "const __sbHandlers = class App extends WorkerEntrypoint { fetch() {} }"].join("\n"),
  );
});

// Doc 081. Messages below were read from workerd 2026-12-01 (wrangler mode, one module `index.js`, nodejs_compat on).
type FakeGlobals = {
  env?: object;
  __sbSockets?: object;
  WorkerEntrypoint?: object;
  DurableObject?: object;
  RpcTarget?: object;
};
type Specifier = string | { toString(): string };
type Resolver = (specifier: Specifier) => Promise<{ env?: object; connect?: () => void }>;
const resolver = (globals: FakeGlobals = {}): Resolver =>
  // SAFETY: the helper source defines and returns exactly this function.
  new Function("globalThis", `${dynamicImportHelper()}return ${DYNAMIC_IMPORT_FN};`)(globals) as Resolver;
const rejection = async (run: Promise<object>): Promise<Error> => {
  try {
    await run;
  } catch (error) {
    // SAFETY: the resolver rejects with an Error, or with the one the test threw.
    return error as Error;
  }
  throw new Error("expected a rejection");
};

test("inlineDynamicImports changes the keyword of each remaining import( and nothing else", () => {
  const src = [
    `const a = await import(route.module);`,
    `const b = import(cfWorkers, { with: { type: "json" } });`,
    "const c = import(`./${name}.js`);",
    `const d = "import(x)"; // import(y)`,
    `const e = obj.import(z); const f = $import(z);`,
  ].join("\n");
  expect(inlineDynamicImports(src)).toBe(
    [
      `const a = await __sbDynamicImport(route.module);`,
      `const b = __sbDynamicImport(cfWorkers, { with: { type: "json" } });`,
      "const c = __sbDynamicImport(`./${name}.js`);",
      `const d = "import(x)"; // import(y)`,
      `const e = obj.import(z); const f = $import(z);`,
    ].join("\n"),
  );
  const none = `export default { fetch() { return new Response("import(x)"); } };`;
  expect(inlineDynamicImports(none)).toBe(none);
});

test("the resolver gives cloudflare:workers the runtime globals, read when the import runs", async () => {
  const globals: FakeGlobals = {
    env: { A: 1 },
    WorkerEntrypoint: class {},
    DurableObject: class {},
    RpcTarget: class {},
  };
  const load = resolver(globals);
  const ns = await load("cloudflare:workers");
  expect(Object.keys(ns).sort()).toEqual(["DurableObject", "RpcTarget", "WorkerEntrypoint", "env"]);
  expect(ns.env).toBe(globals.env);
  globals.env = { A: 2 };
  expect((await load("cloudflare:workers")).env).toEqual({ A: 2 });
  // the way openauth reads it: through a variable, inside a try
  const cfWorkers = "cloudflare:workers";
  expect("NO_COLOR" in ((await load(cfWorkers)).env ?? {})).toBe(false);
});

test("the resolver gives cloudflare:sockets only where the runtime has it", async () => {
  const sockets = { connect() {} };
  expect(await resolver({ __sbSockets: sockets })("cloudflare:sockets")).toBe(sockets);
  expect((await rejection(resolver()("cloudflare:sockets"))).message).toBe("Module not found: cloudflare:sockets");
});

test("every other specifier rejects with the text workerd gives", async () => {
  const load = resolver();
  const cases = {
    "./missing.js": "Module not found: file:///bundle/missing.js",
    "missing.js": "Module not found: file:///bundle/missing.js",
    "/assets/entry.client-abc.js": "Module not found: file:///assets/entry.client-abc.js",
    "../up.js": "Module not found: file:///up.js",
    "https://example.com/x.js": "Module not found: https://example.com/x.js",
    "cloudflare:nope": "Module not found: cloudflare:nope",
    "node:fs": "Module not found: node:fs",
  } satisfies Record<string, string>;
  for (const [specifier, message] of Object.entries(cases)) {
    const error = await rejection(load(specifier));
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe(message);
  }
  // a specifier that is not a string is converted as import() converts it; one that cannot be converted rejects, it does not throw
  expect((await rejection(load({ toString: () => "./o.js" }))).message).toBe("Module not found: file:///bundle/o.js");
  const boom = new Error("no string form");
  expect(
    await rejection(
      load({
        toString: () => {
          throw boom;
        },
      }),
    ),
  ).toBe(boom);
});

test("wrapNativeFetchHandler adds the resolver to the app scope, and only for an app that has an import()", () => {
  const imports = `export default { async fetch(r) { const m = await import(new URL(r.url).pathname); return new Response(String(m)); } };`;
  const wrapped = wrapNativeFetchHandler(imports, "// prelude\n");
  expect(wrapped).toContain(dynamicImportHelper());
  expect(wrapped).toContain("await __sbDynamicImport(new URL(r.url).pathname)");
  expect(wrapped.indexOf("// prelude")).toBeLessThan(wrapped.indexOf("const __sbDynamicImport"));
  expect(wrapped.indexOf("const __sbDynamicImport")).toBeGreaterThan(wrapped.indexOf("const __sbUserHandlers"));
  const plain = wrapNativeFetchHandler(`export default { fetch() { return new Response("x"); } };`, "// prelude\n");
  expect(plain).not.toContain("__sbDynamicImport");
});

test("a bare import of cloudflare:workers or cloudflare:sockets binds nothing and is dropped, with or without a space", () => {
  for (const stmt of [`import"cloudflare:workers";`, `import "cloudflare:workers";`, `import 'cloudflare:sockets'`]) {
    const out = inlineWorkersImports(`${stmt}\nvar a = 1;`);
    expect(out).not.toContain("import");
    expect(out).toContain("var a = 1;");
  }
  expect(inlineWorkersImports(`import "./x.js";`)).toBe(`import "./x.js";`);
});

test("readBindingsFromEnv refuses a service entry it cannot represent", () => {
  const saved = process.env.SPROUTBOAT_BINDINGS_JSON;
  try {
    process.env.SPROUTBOAT_BINDINGS_JSON = JSON.stringify({
      services: [{ binding: "AUTH", service: "auth-api" }],
    });
    expect(readBindingsFromEnv().services).toEqual([{ binding: "AUTH", service: "auth-api" }]);

    process.env.SPROUTBOAT_BINDINGS_JSON = JSON.stringify({
      services: [{ binding: "AUTH", service: "auth-api", entrypoint: "AuthEntry" }],
    });
    expect(() => readBindingsFromEnv()).toThrow(
      "bindings.services.AUTH.entrypoint: named entrypoints are not supported yet",
    );

    process.env.SPROUTBOAT_BINDINGS_JSON = JSON.stringify({
      services: [{ binding: "AUTH", service: "auth-api", props: { region: "eu" } }],
    });
    expect(() => readBindingsFromEnv()).toThrow("bindings.services.AUTH: unsupported field props");
  } finally {
    if (saved === undefined) delete process.env.SPROUTBOAT_BINDINGS_JSON;
    else process.env.SPROUTBOAT_BINDINGS_JSON = saved;
  }
});
