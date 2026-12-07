---
"@sproutboat/runtime": patch
---

`CompressionStream` and `DecompressionStream` answer `write()` and `close()` only after something reads
their output, so an app that writes, closes and then reads waits forever and its request never answers
(`png-resize` hung on the 1 MiB upload, and `diag-streams` on both endpoints). Both streams now buffer
up to 16 MiB of unread output, counted in bytes, so the write, close and read order resolves while a
slow reader still stops the source running ahead. The compressed bytes are still the prelude's own
LZ77, valid deflate that zlib decodes, not zlib's encode. No compatibility date: this makes the
runtime match Workers.
