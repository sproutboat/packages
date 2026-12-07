---
"@sproutboat/runtime": patch
---

A `fetch()` that asks for Cloudflare's image resizing is refused instead of quietly sending the request and returning the original image. `cf.image` in the init, or a Request input that carries `cf.image`, rejects with `TypeError: fetch: cf.image (Cloudflare Image Resizing) is not supported on Sproutboat`; other `cf` keys are still ignored, as before. This starts at compatibility date `2026-12-15`, so earlier dates keep the old silent ignore. There is no image service here, and none is planned. The prelude changed, so this rides the next generation: sproutd's `inputs/shared-prelude.js` must be re-synced when it does.
