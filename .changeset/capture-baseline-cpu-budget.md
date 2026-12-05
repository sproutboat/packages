---
"@sproutboat/runtime": patch
---

Storage S12, the last fixes found before capture goes on. The baseline pass now continues at the next use of a captured file, including a handle the app already holds open (before, only an open of a database the app did not hold resumed a paced, cut or failed pass, so a busy app could wait for its marker for ever). A stale marker is removed at the app's first use of a captured file, before the pass is paced to its slot. The pass is budgeted in CPU time against the host's per-request limit (`SB_CPU_LIMIT_MS`, the app's cpu-ms): no new file after 40% of it, a file only if it fits at the measured rate (about 5 ms of CPU per MiB), a base image stopped at 70% (the pass is then over for the process and writes no marker), and the default size limit follows the CPU limit instead of a fixed 256 MiB. `SB_LTX_BASELINE_MS` counts CPU now; `SB_LTX_BASELINE_WALL_MS` (4000) is the old wall budget.

A base image the capture has written and synced, the captured commit files two commits back (and every file when it is synced at a checkpoint), and a database the baseline pass opened only to snapshot, are dropped from the page cache (`posix_fadvise` DONTNEED), because that cache is charged to the app's memory limit (about 100 MiB of the 224 MiB a 450-app, capture-on scope was charged over capture off were the first request's commit files).
