---
"@sproutboat/toolchain": patch
---

A standalone binary no longer keeps the rest of a request body the app read only in part. A handler that read one chunk of a streamed body and then answered (or threw) left the unread bytes buffered for the process's life, about 150 to 250 MB per 1,000 requests with 300 KB bodies, so a few thousand such requests could exhaust a 512 MB app. Once the response is complete the body is now dropped, unless a read is parked on it: a `ctx.waitUntil(request.text())` that is still reading gets every byte, as before. A waitUntil reader that pauses between reads (awaits something else) after the response is complete finds the body gone, like a body nothing read before the answer. A client that disconnects mid-body now fails a read in progress instead of ending it short.
