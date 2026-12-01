---
"@sproutboat/runtime": patch
"@sproutboat/wire": patch
---

A bound secret that has no value reads as `undefined` in `env`. On Cloudflare Workers a deleted secret's binding is removed and code that reads it gets `undefined` (developers.cloudflare.com/workers/configuration/secrets/); here it used to throw `secret not set: KEY` (the dev broker: `secret has no value`), a 500 for every request that read it. That is also what made a secret deleted through the Cloud look like a bad deploy: the host's probation rolled the app back to the version that still had the secret. After the first read `"KEY" in env` is false (the value is fetched lazily, so it is true before). There is no compatibility date for it: an app that relied on the throw was reading a value that is gone, and a gate would leave every app on an older date with the bug. An empty value (`KEY=`) reads as `undefined` too (it threw before).
