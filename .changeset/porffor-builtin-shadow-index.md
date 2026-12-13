---
"@sproutboat/toolchain": patch
---

Porffor patch 0035 (P22): the compiler looks up a user function that shadows a builtin prototype method through a name index instead of scanning every function. `builtinShadow` ran `funcs.find(...)` for each builtin property the emitter wrote, the top self-time function of a compile (about 10% of the compiler's own CPU on a small app). The generated C and metadata are byte-identical to before; the Porffor stage of a hello app takes about 0.26 s less and a Hono app about 0.37 s less on a one-core-class host.
