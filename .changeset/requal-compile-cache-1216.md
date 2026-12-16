---
"@sproutboat/toolchain": patch
---

a21/compile: the per-program admission cache validates every entry with a manifest (generation key, program source hash and compile flags), writes entries atomically under a lock, and materializes full app trees from thinned admitted entries so non-slim scans (compile-app, A5, parity) share the same cache as admission scans.
