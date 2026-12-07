---
"@sproutboat/toolchain": patch
---

Four Porffor patches for CPU-heavy code (study 117), on top of alpha 26: `s += <non-string>` appends in place instead of copying the whole string every step (a 200,000-step `s += i % 10` loop goes from 345 ms to 16 ms), `< <= > >=` on two numbers is one C compare and `Math.imul` / `Math.clz32` on numbers are inlined (fib(27) 2.05 to 1.27 ms, a 5 M step int32 loop 79.9 to 5.5 ms), a recursive call passes the callee it already holds instead of allocating a function record per call (P21), and typed array element reads and writes are inlined at the access site for every element kind (P20; the sieve 13.5 to 11.4 ms, an image blur 62 to 48 ms). The series is now 34 patches; the compiled output of an app changes, so every generation is rebuilt.
