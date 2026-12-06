---
"@sproutboat/runtime": patch
---

`caches.default.match()` and `delete()` key on the request method, matching Workers: a non-GET request no longer hits the entry a GET `put()` stored for the same URL. `put()` rejects a non-GET request with a promise (as workerd does) instead of throwing synchronously, so a handler's `ctx.waitUntil(cache.put(...))` still answers the origin's response.

`env.<ASSETS>.fetch()` answers 405 for a method other than GET or HEAD and serves HEAD without a body, like workerd; a found file now carries workerd's default `cache-control: public, max-age=0, must-revalidate`, which `_headers` rules can still replace.
