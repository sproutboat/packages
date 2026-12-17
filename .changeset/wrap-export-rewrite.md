---
"@sproutboat/runtime": patch
---

Stop rewriting `export function`, `export class` and the other export declarations when they appear inside template literals or comments, and do not treat `export default class` in non-code text as the handler. Both matches now come from the masked source and the edits are applied at those offsets, so the string content is unchanged at runtime.
