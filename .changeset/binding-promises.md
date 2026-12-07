---
"@sproutboat/runtime": minor
---

The Cache API and the rate limiter answer with promises, as workerd's do: `caches.default.match`/`put`/`delete` and `caches.open` return promises, and so does `env.<RATE_LIMIT>.limit({ key })`. This starts at compatibility date `2026-12-15`; earlier dates keep the synchronous results, so an app that reads one without awaiting it keeps working.
