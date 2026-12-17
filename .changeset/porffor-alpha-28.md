---
"@sproutboat/toolchain": minor
"@sproutboat/runtime": patch
---

Porffor alpha 28 (`728a70c`, npm `0.0.0-alpha.28`) replaces alpha 26 as the one supported Porffor, for standalone builds and the a21 line alike.

- The patch series is rebased onto alpha 28: 25 patches plus the generated `builtins_precompiled.js`. Fourteen alpha 26 patches are dropped (upstream code covers those cases now). Five new/restored passes adapt our shared-template model to alpha 28: interpolate JavaScript variables in the megamorphic-cache freeze's inline C (`0020`, `0021`), restore the P2 pinned function-record layout at 1 MiB with an app-independent trap record (`0022`), keep suspension positions per function AST so one module cannot change another module's code generation (`0023`), and restore the fork template's pointer thunk table (`0024`).
- Alpha 28's generated C uses `p_main__main`, `porf_main.c`, `__mod_` module markers and `_m`-prefixed units; the compile helpers and standalone build follow them, and the standalone build keeps the `porf__main.c` fallback. Inline C in the runtime and standalone server uses `${...}` interpolation throughout.
- `SPROUTBOAT_PORFFOR_CHANNEL` accepts `alpha-28`; `alpha-26` and `alpha-27` join 19 and 21 to 25 as "no longer supported". `PORFFOR_A26_*` constants are `PORFFOR_A28_*`. CI native jobs are named `native (alpha-28)` and `native (macOS arm64, alpha-28)`.
- Runtime sources (`native-fetch-prelude.js`, `transport-broker.js`, `transport-embedded.js`) move to alpha 28's inline-C interpolation; behavior is unchanged.
