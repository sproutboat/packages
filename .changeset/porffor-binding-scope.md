---
"@sproutboat/toolchain": patch
---

Porffor patch P18: a binding named like a builtin namespace (`Math`, `JSON`, `Object`, `console`, ...) shadows it in its own scope only. The compiler used to collect such names over the whole program and then stop compiling `X.y` to the builtin for every `X.` in every function and module, the shared prelude's own included. One `const console = ...` in a bundled dependency (Effect has one) therefore changed the prelude's code and the app came back `abi_rejected`; the same program ran its `Math.floor` loop 5 times slower. The same pass also missed destructured names and catch parameters, so `const { Math } = o; Math.floor(x)` called the builtin: a wrong result. The fix changes the compiler's output for programs that bind such a name, so a new Cloud generation needs the porffor tier of requalification.
