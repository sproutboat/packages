---
"@sproutboat/runtime": patch
---

The base64 workload's three remaining codec loops move to C. `TextEncoder.prototype.encode`, `TextDecoder.prototype.decode` (utf-8, non-fatal, non-streaming) and `btoa` try a native pass first, built from three helpers beside `sb_b64_val` in the shared C preamble (`sb_utf8_encode_string`, `sb_utf8_decode_utf8`, `sb_btoa_units`), and fall back to the classes and the JavaScript loop for everything the fast path does not take (fatal, streaming, BOM state, other encodings, other input types, characters above U+00FF). Answers are unchanged, including one U+FFFD per invalid sequence, a lone surrogate, and `InvalidCharacterError` from `btoa`. A detached `ArrayBuffer`, or a view over one, is not decoded by the native pass: it reaches the class, which throws the `TypeError` it threw before. On study 117's base64 workload this is 96.8 to 25.2 ms at p50 (3.8x); `hello` is unchanged.
