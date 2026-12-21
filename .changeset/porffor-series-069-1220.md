---
"@sproutboat/toolchain": patch
---

Two Porffor patches for design 069 join the alpha 28 series. 0026 emits unit-relative addressing in split mode, so an app module compiled against one generation loads on a runtime with different common bases. It is on only when the sproutd build template sets `SB_DYNAMIC_META`; any other split or native compile gives the same output as unpatched Porffor. 0027 is an interface dump hook that only runs when `SB_IFACE_OUT` is set and leaves the app ABI record on `globalThis`. The generated `builtins_precompiled.js` patch moves from 0026 to 0028 (same content; it stays last). The patched tarball and its manifest are re-vendored for the 28-patch series.
