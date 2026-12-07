---
"@sproutboat/toolchain": patch
---

Porffor patch 0034 (P20b): a typed array element access checks once per site instead of once per element kind. Patch 0033 copied the whole check and its fallback nine times at every `a[i]` and added a per-element buffer check to stores. Now an unknown receiver has a Uint8Array arm and one shared arm for the other kinds, a rejected index reads `undefined` or stores nothing with no call, views on resizable buffers take their length from the helper as before 0033, and a detached view still reads `undefined`. On the Alchemy app this removes 62% of 0033's added C, 42% of its added module bytes (11.45 to 10.23 MB; 8.56 before 0033) and 76% of its added link time. Every CPU case is faster than both before and after 0033 (sieve 14.6 to 11.4 ms, image 68.3 to 51.4 ms, sha256-js 63.0 to 54.3 ms), and sha256-webcrypto is back below its pre-0033 time. The series is now 35 patches; compiled output changes, so every generation is rebuilt.
