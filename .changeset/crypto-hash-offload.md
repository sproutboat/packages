---
"@sproutboat/runtime": minor
---

From compatibility date `2026-11-29`, on a host with an event loop (sproutd), `crypto.subtle.digest` and HMAC `sign` and `verify` of 16 KiB or more hash on the host's own small pool (3 threads, apart from the `fetch()` pool) and settle from the event loop, so other requests run while a large hash is computed and several hashes can use several cores when the app's `cpu.max` allows it. Earlier dates, smaller inputs, the broker transport and a host without a loop keep hashing inline, as before; the pool also falls back to inline hashing when a thread cannot start or when more than 8 MiB of input is already waiting. The result bytes do not change, and the hashing CPU still counts against the worker's CPU limits. The prelude changes, so the next runtime generation carries it.
