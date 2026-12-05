---
"@sproutboat/toolchain": patch
---

The standalone build's object cache is split by compile flags: objects live in `obj/<-O level>[-lto]-<flags hash>/` under the units directory, so a `--release` build (`-flto`) and a normal build each keep their own and neither rebuilds every object after the other ran (the build right after a release build took 33 s instead of 2.7 s). The cache keeps the 3 most recently used flag sets (`OBJECT_CACHE_KEEP`) and deletes the rest, and the loose objects older versions left in `obj/`. The unit stamp still checks source, `porf.h`, compiler and flags, and the objects are the same bytes, so binaries and digests do not change. A caller that reads `units-a22/obj/*.o` directly (the CLI's `unit-object-cache.test.ts`) must follow one directory deeper.
