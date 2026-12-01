---
"@sproutboat/runtime": patch
"@sproutboat/wire": patch
---

A secret set to the empty string (`KEY=`) reads `""` in a deployed app, as it does in `wrangler dev` and the dev broker; an unset secret reads `undefined`. The previous change let the embedded transport's `secret.get` collapse the two (the environment lookup answers `""` for both), so `KEY=` read `undefined` in production only. The op now asks whether the name is in the environment first. The `__sbEnv` helper is unchanged, so callers that rely on `""` for a missing variable keep working.

A note on the previous change: an unset secret now reads `undefined` instead of throwing, which fails open for code that does not check it (an HMAC with an empty key, a bearer comparison against `undefined`). Cloudflare documents that code reading a removed binding gets `undefined`; it does not say specifically what a deleted secret does. If a missing secret must stop the app, check it in code (`if (env.KEY === undefined) throw …`); nothing in the platform refuses a deploy for a missing secret.
