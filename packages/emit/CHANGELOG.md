# @sproutboat/emit

## 0.1.4

### Patch Changes

- throwaway test of the light-change path, never merged

## 0.1.3

### Patch Changes

- 266a4af: A computed `import(x)` no longer refuses the build (`dynamic import() is not supported`). React Router, Remix and Astro server builds, and openauth, carry one that is client-side or optional code (`import(route.module)`, `import(driverName)`, `import(cfWorkers)`),; the build refused every one of them. Each `import(...)` still in the bundle now calls `__sbDynamicImport`, a small function spliced into the app's own scope (never the shared prelude, so the ABI hash does not change; an app with no `import()` is byte for byte what it was). It resolves what workerd resolves for a Worker that is one module: `cloudflare:workers` and `cloudflare:sockets` give the runtime globals, and every other specifier (a client chunk, `./x.js`, `node:fs`) rejects with `Module not found: <url>`, the text workerd 2026-12-01 gives (a relative or bare specifier is read against `file:///bundle/index.js`). A computed specifier therefore cannot reach a Node, Bun or Deno API, which the source check exists to keep out; a literal `import("node:fs")` outside a `try` is still refused. Known difference: a computed `import("node:buffer")` resolves under workerd's `nodejs_compat` and rejects here.
  
  A bare `import "cloudflare:workers"` (the Astro adapter writes one) is dropped: it binds nothing, and it used to survive into the module body as a syntax error.
- Updated dependencies [95d3af4]
- Updated dependencies [f26293c]
- Updated dependencies [70a0954]
- Updated dependencies [6903881]
- Updated dependencies [4426403]
- Updated dependencies [eb37ef0]
- Updated dependencies [5507b80]
- Updated dependencies [266a4af]
- Updated dependencies [30ab8d9]
- Updated dependencies [6922597]
- Updated dependencies [6004231]
- Updated dependencies [d51b3ab]
  - @sproutboat/assets@0.4.1
  - @sproutboat/runtime@0.52.0
  - @sproutboat/config@0.7.1

## 0.1.2

### Patch Changes

- 884175f: Three fixes found by the Alchemy provider draft on the `kind: "bundle"` path.
  
  - **An `RpcDurableObject` answered 500 on `/rpc`.** The `process` stub that `nodejs_compat` (the default from 2026-08-04, so every Alchemy upload) puts in the bundle bound the `process.env` names with `Object.defineProperty`. Run while the module initialises, that left the compiled Effect app unable to run an Effect RPC (`Fiber.runLoop: Not a valid effect: undefined`); the same bundle through the CLI, which has no stub, was fine. The names are now accessors in an object literal, which the compiler takes: reads, `String(value)` on write and live secret reads are unchanged, and a name the runtime does not provide now reads `undefined` and is listed by `Object.keys`.
  - **The handler check refused `export default { fetch: async (req) => … }`.** The check lives in `@sproutboat/runtime`, which accepted the arrow form from 0.51.2, but this package asked for `^0.51.1` and a lockfile kept the old copy: it now asks for `^0.51.4`, and a test runs every handler form through `emitForCloud`.
  - **An unminified Effect bundle came back `abi_rejected` with no reason.** The compiler resolves some global names (`console`, `Object`, `Promise`, `Map`, ...) by name for the whole program, so a binding with one of those names in any scope (Effect's `const console = fiber.getRef(...)`; a minified bundle has none) changes the shared prelude's code and the ABI check refuses the app. The CLI's own build fails the same way. The emit now warns, in the build log and before the compile, which names the bundle declares (`console x3 (first at Stream.js:5307)`) and what to change; the list is the 31 names probed against generation 80e72694. It does not refuse, and the compiler itself is not changed here.

## 0.1.1

### Patch Changes

- 2251d9f: Accept `exports` in the upload metadata: Cloudflare's current upload, and Alchemy's Cloudflare provider (2.0.0-beta.87), declare Durable Object classes as `exports: { Name: { type: "durable-object", storage: "sqlite" } }` with no `migrations`, which was refused as an unknown field. A valid declaration changes nothing (classes get their storage on first use, always SQLite) and adds one warning; any other export type or a bad `storage` is refused by name.

## 0.1.0

### Minor Changes

- 0ae44dc: New package: the emitter of design 032. `emitForCloud` (every safety option required) and `emitLocal` (the developer's machine; checks opt-in) turn modules plus Cloudflare script-upload metadata into the module Sproutboat compiles; for a CLI bundle and config the bytes are what the CLI writes today (`fromConfig` maps a project config to the same metadata). It holds the metadata schema and its validation with stable refusal reasons, the Cloudflare binding mapping to the runtime's bindings and the app record, the virtual-module bundler with the Node shims, the capability check, and the wrap without the prelude. Import attributes are refused with a lexer, a second reader and `macros: false`, so a Bun macro cannot run. Node support follows Cloudflare's flag rules from the declared compatibility date.

### Patch Changes

- Updated dependencies [0ae44dc]
  - @sproutboat/runtime@0.51.1
