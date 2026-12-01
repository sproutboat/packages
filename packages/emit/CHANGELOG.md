# @sproutboat/emit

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
