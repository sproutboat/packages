---
"@sproutboat/toolchain": patch
---

`scanPrograms` gives the Porffor compile the JavaScriptCore RAM hint (`compileRamMb`, sproutd's `SPROUTD_COMPILE_RAM_MB`) only when the program's generated source is 1.5 MB or more (`COMPILE_RAM_HINT_MIN_BYTES`; the new option `compileRamMinBytes: 0` gives every program the hint, as before). The hint saves 75 to 170 MiB of peak memory and costs 1.0 to 1.7 s of compile time, so a small app (hello is 311 KB) no longer pays it. The compiled module's bytes do not change.
