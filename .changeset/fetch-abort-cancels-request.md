---
"@sproutboat/runtime": patch
---

An outbound `fetch()` whose `AbortSignal` fires now cancels the request itself on the embedded transport (sproutd and the standalone server), not just the promise: a queued request never starts, a running one has its socket shut down, so its helper thread is free at once and the upstream sees the connection close. Before, the promise rejected with the signal's reason but the request ran to the end (up to the 30 s socket timeout) on a helper thread. A write to a cancelled socket is an error on that thread, not a SIGPIPE for the process. New test `test:native-fetch-abort` (broker transport always, embedded with `SB_CLI`) and a C-level cancel test in `egress.test.ts`.

The embedded transport is part of what the compiler links into every app, so this needs a new runtime generation to reach Cloud; it is not built here.
