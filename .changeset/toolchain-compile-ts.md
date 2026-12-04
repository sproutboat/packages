---
"@sproutboat/toolchain": minor
---

`@sproutboat/toolchain/a21` gains the per-app compile steps of sproutd, in TypeScript: `scanPrograms` (compile programs against a generation's frozen ABI and admit the ones whose common code is the runtime's) and `packAdmitted` (write each admitted app's module source, `app-module.c`). They are line-for-line ports of sproutd's `scan-dynamic-compatibility.py` and `pack-compatibility-proof.py`, so the compile path no longer needs Python, and they take the Bun that runs the compiler and the directory they work in as arguments instead of reading `PATH` and writing into the sproutd checkout. The modules built from their output are byte-identical to the Python path's. Nothing in the standalone build or the runtime changes.
