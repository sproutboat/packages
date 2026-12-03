---
"@sproutboat/runtime": minor
"@sproutboat/emit": patch
---

A computed `import(x)` no longer refuses the build (`dynamic import() is not supported`). React Router, Remix and Astro server builds, and openauth, carry one that is client-side or optional code (`import(route.module)`, `import(driverName)`, `import(cfWorkers)`),; the build refused every one of them. Each `import(...)` still in the bundle now calls `__sbDynamicImport`, a small function spliced into the app's own scope (never the shared prelude, so the ABI hash does not change; an app with no `import()` is byte for byte what it was). It resolves what workerd resolves for a Worker that is one module: `cloudflare:workers` and `cloudflare:sockets` give the runtime globals, and every other specifier (a client chunk, `./x.js`, `node:fs`) rejects with `Module not found: <url>`, the text workerd 2026-12-01 gives (a relative or bare specifier is read against `file:///bundle/index.js`). A computed specifier therefore cannot reach a Node, Bun or Deno API, which the source check exists to keep out; a literal `import("node:fs")` outside a `try` is still refused. Known difference: a computed `import("node:buffer")` resolves under workerd's `nodejs_compat` and rejects here.

A bare `import "cloudflare:workers"` (the Astro adapter writes one) is dropped: it binds nothing, and it used to survive into the module body as a syntax error.
