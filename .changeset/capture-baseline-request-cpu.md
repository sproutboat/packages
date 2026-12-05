---
"@sproutboat/runtime": patch
---

Storage S12d, the baseline pass counts its CPU from the request's start. The host kills a worker that spends its cpu-ms since a request began, and the pass runs inside a request, so a pass that started in the middle of a hot request could be killed even though it stayed inside its own budget. The prelude now records the process CPU at every request's entry (a clock read only while a pass may still run), and the pass budgets from there: a request that has already spent 40% of the limit leaves the pass for a later request, and a first file that does not fit what the request has left waits too (neither counts as a failed try). A cpu-ms below 50 skips the pass for the app, the default size limit is computed in bytes (it was 0, meaning none, below 16), and the CPU stop of a base image is read about once per MiB written at any page size (it was every 256 pages, 16 MiB at 64 KiB pages).
