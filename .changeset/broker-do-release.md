---
"@sproutboat/wire": patch
---

The dev broker answers `do.release` (the prelude sends it after evicting idle Durable Objects, to hand SQLite pages back) with `{ ok: true, freed: 0 }`. Before, `sproutboat dev` printed `Uncaught (in do.release) ... unknown op: do.release` after Durable Object calls. It was harmless: the embedded transport, which has pages to free, was the only host that knew the op, and the prelude only logs the refusal.
