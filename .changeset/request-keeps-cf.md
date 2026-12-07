---
"@sproutboat/toolchain": patch
---

The standalone build's `Request` keeps `cf` from compatibility date `2026-12-15`, and `clone()` carries it: before, `new Request(url, { cf: { image } })` and `new Request(otherRequest)` dropped it, so `fetch(thatRequest)` sent the request and returned the unresized image with no error. Earlier dates keep dropping `cf`, as before.
