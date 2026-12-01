---
"@sproutboat/runtime": patch
"@sproutboat/wire": patch
---

A bound secret that has no value reads as `undefined` in `env`, where it used to throw `secret not set: KEY` (the dev broker: `secret has no value`), a 500 for every request that read it. Cloudflare's docs say code that reads a binding that was removed gets `undefined` (developers.cloudflare.com/workers/configuration/secrets/); they do not say specifically what a deleted secret does, so this follows the removed-binding rule. The throw is also what made a secret deleted through the Cloud look like a bad deploy: the host's probation rolled the app back to the version that still had the secret. After the first read `"KEY" in env` is false (the value is fetched lazily, so it is true before). There is no compatibility date for it: an app that relied on the throw was reading a value that is gone, and a gate would leave every app on an older date with the bug.

A secret set to the empty string (`KEY=`) reads `""`, as it does in `wrangler dev` and the dev broker, and an unset one reads `undefined`: the embedded transport's `secret.get` asks whether the name is in the environment (a new `__sbEnvSet`) before it reads it. `__sbEnv` itself is unchanged: it answers `""` for both, and callers such as `Number(__sbEnv("SB_MEMORY_LIMIT"))` rely on that.

This fails open for code that does not check: an unset secret used as an HMAC key or compared with a bearer token is now `undefined` instead of an error. List the secrets the app needs under `secrets.required` in `wrangler.jsonc`, so a deploy warns when one is not set, and check the value where it matters.
