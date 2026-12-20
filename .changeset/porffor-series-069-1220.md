---
"@sproutboat/toolchain": patch
---

Draft, not for release until the owner's measurement report: two Porffor patches for design 069 join the alpha 28 series. 0026 emits unit-relative addressing in split mode (an app module compiled against one generation loads on a runtime with different common bases; common units and a compile with no app unit are unchanged). 0027 is an interface dump hook that only runs when `SB_IFACE_OUT` is set and leaves the app ABI record on `globalThis`. The generated `builtins_precompiled.js` patch moves from 0026 to 0028 (same content; it stays last). The patched tarball is not re-vendored yet, so the series checks stay red until it is.
