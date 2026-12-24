---
"@sproutboat/toolchain": patch
---

Three speed-only Porffor patches join the alpha 28 series. 0028 skips the assigned-class rewrite and the `Function` source specialization when a program has nothing for them, 0029 finds `with` and direct `eval` in a walk codegen already does, and 0030 collects assigned builtin members and shadowed builtin names in one walk instead of two. A compile runs 4 to 5% fewer main-thread instructions under Bun, and the generated C is byte-identical. The generated `builtins_precompiled.js` patch moves from 0028 to 0031 (same content; it stays last). The patched tarball and its manifest are re-vendored for the 31-patch series.
