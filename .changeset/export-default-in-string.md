---
"@sproutboat/runtime": patch
---

Fix the build when a string, template literal or comment contains the text `export default {`. The export detector now ignores non-code text, so a bundle's trailing `export { x as default }` block is still rewritten and the entry compiles ([sproutboat/sproutd#31](https://github.com/sproutboat/sproutd/issues/31)).
