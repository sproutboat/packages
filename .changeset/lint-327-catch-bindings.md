---
"@sproutboat/runtime": patch
"@sproutboat/assets": patch
---

Lint cleanup (sproutboat/cloud#327): the runtime prelude and embedded transport drop their unused catch bindings, and the assets glob matcher replaces two control-character regexes with `replaceAll`. No behaviour change; the prelude bytes change, so the generation fingerprint moves with the next release.
