---
"@sproutboat/config": patch
"@sproutboat/runtime": patch
---

A service binding that sets `entrypoint` is now refused instead of silently reaching the project's default export. The config loader names the binding (`services.AUTH.entrypoint: named entrypoints are not supported yet`) and refuses any other unknown key on a services entry (`services.AUTH: unsupported field props`), the way `queues` refuses unknown fields. The runtime's `readBindingsFromEnv()` refuses the same entries in a `bindings.json` it did not write. No compatibility date: nothing could rely on the old behaviour, because those keys were dropped before they reached the artifact.
