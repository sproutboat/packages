---
"@sproutboat/runtime": patch
---

Body readers return a Promise, as in workerd, from compatibility date 2026-10-27: `text()`, `json()`, `arrayBuffer()`, `blob()`, `bytes()` and `formData()` of every Request and Response, including the request of a POST with no body, a request body the host delivered whole (the first POST a fresh sproutd worker serves), any Request or Response the app constructs, and a `fetch()` result. They answered with a bare value before, which `await` hid, but `request.arrayBuffer().then(...)` threw a TypeError: every POST with no body to an Alchemy Effect Worker was a 400, and so was its first POST after a daemon start (A0 S1). A reader that fails (a used body, bad JSON) now rejects instead of throwing. `caches.default.put()` still stores its body synchronously, so an un-awaited put followed by a match hits; it returns a Promise with the Cache API change at 2026-12-15. The prelude changes, so the next sproutd generation picks it up.
