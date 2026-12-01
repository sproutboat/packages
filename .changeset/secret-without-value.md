---
"@sproutboat/runtime": patch
"@sproutboat/wire": patch
---

A bound secret that has no value reads as `undefined` in `env`, as on Cloudflare Workers, where a secret that is not set is not a binding at all (`env.KEY` is `undefined`, `"KEY" in env` is false). It used to throw `secret not set: KEY` (the dev broker: `secret has no value`), a 500 for every request that read it. That is also what made a secret deleted through the Cloud look like a bad deploy: the host's probation rolled the app back to the version that still had the secret. There is no compatibility date for it: an app that relied on the throw was reading a value that was gone, and a gate would leave every app on an older date serving the old behaviour. An empty value (`KEY=`) reads as `undefined` too (it threw before).
