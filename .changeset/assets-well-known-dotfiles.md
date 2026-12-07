---
"@sproutboat/assets": patch
---

`walkAssets` now uploads dotfiles instead of skipping every name that starts with `.`, so a site's `/.well-known/` files (security.txt, agent-skills manifests, and so on) are published like they are on Wrangler. `.git`, `node_modules`, `.assetsignore`, `.DS_Store`, `.env*` and `.dev.vars*` are still never uploaded. This is a bug fix towards Workers' behaviour, so it is not gated on a compatibility date; no app can have depended on `/.well-known/` being dropped.
