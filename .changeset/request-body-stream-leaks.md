---
"@sproutboat/runtime": patch
---

A streamed `request.body` (compatibility date 2026-10-27 and later) no longer leaks in two cases the
memory survey found. An app that answered without reading the body kept it for the worker's life:
the stream pulled once on its own, which marked the body as read, so the answer did not drop it.
Under load the worker ran out of memory and restarted (503 `app restarting`). The stream now pulls
only when the app reads (`highWaterMark: 0`). A pipe whose destination terminates early (for example
`@streamparser/json-whatwg` 0.0.20 once its JSON is complete) cancels the body while a read is parked.
That read's timer was never fired or cleared, which leaked one timer and its closure per request.
On sproutd each timer is a file descriptor, and the worker died at its 1,024 descriptors. Closing the
body now clears the parked timer and settles the read.
