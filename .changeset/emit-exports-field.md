---
"@sproutboat/emit": patch
---

Accept `exports` in the upload metadata: Cloudflare's current upload, and Alchemy's Cloudflare provider (2.0.0-beta.87), declare Durable Object classes as `exports: { Name: { type: "durable-object", storage: "sqlite" } }` with no `migrations`, which was refused as an unknown field. A valid declaration changes nothing (classes get their storage on first use, always SQLite) and adds one warning; any other export type or a bad `storage` is refused by name.
