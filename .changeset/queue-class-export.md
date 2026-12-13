---
"@sproutboat/runtime": patch
---

Queue delivery in the embedded transport (sproutd, Sproutboat Cloud) calls `queue()` on an instance when the default export is a class. A `WorkerEntrypoint` keeps its handlers on the prototype, so the delivery threw `TypeError` (`Uncaught (in queue) TypeError`, no message, nothing recorded) for every batch. The broker and cron paths already did this, and an object export is unchanged.
