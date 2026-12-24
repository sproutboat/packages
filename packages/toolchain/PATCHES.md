# Porffor patches against upstream

The patch series is the source of truth: `packages/toolchain/porffor-patches/`, a `git format-patch` series of
31 patches against ONE upstream commit, [CanadaHonk/porffor](https://github.com/CanadaHonk/porffor)
`728a70c` (tag `alpha-28`, npm `0.0.0-alpha.28`). The toolchain supports one Porffor alpha at a time. This file is the index.

What ships is the patched tree: `vendor/porffor-patched.tar.gz` (the commit with the series applied) and
`vendor/porffor-patched.json` (upstream commit, series hash, tar and tarball sha256). `ensurePorfforA21` verifies the
tarball and unpacks it; nothing is patched on the user's machine, so it needs no git. `scripts/porffor-patches.ts` makes
and checks all of it:

```sh
bun scripts/porffor-patches.ts apply   [--dir D] [--base alpha-NN] [--upstream URL|PATH]  # upstream commit + series -> a git checkout (git am --3way)
bun scripts/porffor-patches.ts export  [--dir D]                                          # the checkout's commits -> porffor-patches/
bun scripts/porffor-patches.ts vendor  [--dir D] [--tag alpha-NN]                         # -> vendor/porffor-patched.tar.gz + .json
bun scripts/porffor-patches.ts verify  [--upstream URL|PATH]                              # apply + export + vendor in a temp dir: patches and tar byte for byte, the tarball unpacks to that tar
bun scripts/porffor-patches.ts check                                                      # no git, no network: series hash and tarball sha256 vs the manifest
```

`verify` is a CI job (`porffor patch series`). `check` and the shape of every patch below run in `patch.test.ts`.

Classes (a `Class:` trailer in every patch):

- **upstream**: Porffor itself is wrong or missing something. Anyone running Porffor could hit it. The patch names the issue (`Upstream:` trailer).
- **ours**: a consequence of our shared-template model, our GC and CPU hooks, our link inputs or our host. Upstream would not need it.
- **generated**: `compiler/builtins_precompiled.js`, which upstream tracks and which follows every builtin edit.

Filing on upstream needs explicit human approval, and Porffor's [AI policy](https://github.com/CanadaHonk/porffor/blob/main/AI_POLICY.md)
applies. Drafts live in [`sproutboat/patches/upstream`](https://github.com/sproutboat/sproutboat/tree/main/patches/upstream).

## The series

Applied in this order. Every patch has what and why in its commit message.

| Patch | Change | Class | Upstream issue or PR | What it fixes, one line |
| ----- | ------ | ----- | -------------------- | ----------------------- |
| [`0001-compiler-SB_EXTRA_LINK-and-SB_EXTRA_CFLAGS-add-link-.patch`](porffor-patches/0001-compiler-SB_EXTRA_LINK-and-SB_EXTRA_CFLAGS-add-link-.patch) | SB_EXTRA_LINK / SB_EXTRA_CFLAGS | ours | none needed | link inputs and C flags from the environment for SQLite, BearSSL and the broker glue; upstream names libraries in source (`Porffor.link`) |
| [`0002-builtins-navigator-is-writable.patch`](porffor-patches/0002-builtins-navigator-is-writable.patch) | writable `navigator` | ours | none needed | `navigator.userAgent` is frozen to `Porffor/<v>`; the prelude must set `Cloudflare-Workers` for pg's Workers socket path |
| [`0003-string-repeat-copies-by-doubling.patch`](porffor-patches/0003-string-repeat-copies-by-doubling.patch) | `repeat` doubling | upstream | not filed: `repeat` is linear on alpha 23 to 25 (1.6 MB in 8 ms, 32 MB in 105 ms), the patch only cuts a constant factor; candidate to drop ([#150](https://github.com/CanadaHonk/porffor/pull/150) and [#312](https://github.com/CanadaHonk/porffor/pull/312) are closed count-coercion PRs, a different problem) | `"ab".repeat(300000)` makes 300,000 small copies instead of log2(n) doubling copies |
| [`0004-modules-record-app-module-ids-and-declare-their-name.patch`](porffor-patches/0004-modules-record-app-module-ids-and-declare-their-name.patch) | app module ids (P6, modules.js) | ours | none needed | records app module ids and declares their namespaces after the shared ones, so the template's initializer prefix does not depend on the app |
| [`0005-modules-names-the-shared-prelude-declares-or-assigns.patch`](porffor-patches/0005-modules-names-the-shared-prelude-declares-or-assigns.patch) | prelude-owned globals (P4) | ours | none needed | a name the shared prelude declares, assigns on `globalThis` or defines there with a literal name must not also install the runtime's global, or a free `fetch(` links the whole fetch stack |
| [`0006-modules-SB_GLOBALS_PIN-pins-the-runtime-globals-to-t.patch`](porffor-patches/0006-modules-SB_GLOBALS_PIN-pins-the-runtime-globals-to-t.patch) | `SB_GLOBALS_PIN` (P14) | ours | none needed | the globals an app references decide the order of the template's `globals.js` installs (sproutd issue 97); with the pin the set and order are the template's |
| [`0007-codegen-class-methods-and-constructors-stay-in-their.patch`](porffor-patches/0007-codegen-class-methods-and-constructors-stay-in-their.patch) | class functions in their unit (P1) | ours | none needed | class methods and constructors land in `main` instead of their module's unit, so an app's classes change the shared prefix |
| [`0008-codegen-shared-dispatch-functions-belong-to-the-aski.patch`](porffor-patches/0008-codegen-shared-dispatch-functions-belong-to-the-aski.patch) | shared dispatch per unit (P8) | ours | none needed | shared dispatch functions for unknown receivers are created in the unit that asked, named by method and arity, so one app shifts no other unit's ABI |
| [`0009-codegen-stable-derived-names-and-app-modules-builtin.patch`](porffor-patches/0009-codegen-stable-derived-names-and-app-modules-builtin.patch) | stable derived names (P5, P6 codegen) | ours | none needed | `#func_cache_<global index>` and class computed-key globals are named by creation order, so the prelude's unit differs byte-wise between apps. Alpha 24: the computed-key anchor is indentation-free |
| [`0010-render-app-units-last-content-ordered-data-segments-.patch`](porffor-patches/0010-render-app-units-last-content-ordered-data-segments-.patch) | unit layout (P2, P3, P3b, P6 render) | ours | none needed | app units go last, data segments are laid out by content and the ABI regions are pinned at 1, 2 and 4 MiB so the template ABI holds across apps |
| [`0011-modules-sb-entry-file-pins-the-entry-path-baked-into.patch`](porffor-patches/0011-modules-sb-entry-file-pins-the-entry-path-baked-into.patch) | stable entry path (P7) | ours | none needed | `node:process` bakes the absolute entry path into its unit; `--sb-entry-file` pins it so templates compare equal |
| [`0012-render-collector-hooks-for-the-fork-template-quiet-s.patch`](porffor-patches/0012-render-collector-hooks-for-the-fork-template-quiet-s.patch) | collector hooks | ours | none needed (our earlier GC reports [#425](https://github.com/CanadaHonk/porffor/issues/425) and [#428](https://github.com/CanadaHonk/porffor/issues/428) are closed and unrelated) | `porf_gc_quiet`, `porf_gc_seal_heap`, immortal sealed template pages and `porf_gc_set_limit`, so forked workers do not copy-on-write the template heap and the app's memory limit reaches the collector |
| [`0013-render-promise-per-request-CPU-stamp-on-promise-reac.patch`](porffor-patches/0013-render-promise-per-request-CPU-stamp-on-promise-reac.patch) | per-request CPU stamp | ours | none needed | stamps each promise reaction with a per-request id and sums thread CPU per request |
| [`0014-builtins-the-megamorphic-inline-cache-can-be-frozen-.patch`](porffor-patches/0014-builtins-the-megamorphic-inline-cache-can-be-frozen-.patch) | megamorphic cache freeze | ours | none needed. Open upstream IC rewrites [#420](https://github.com/CanadaHonk/porffor/pull/420) and [#421](https://github.com/CanadaHonk/porffor/pull/421) would touch the same code: recheck when they merge | the 80 KiB megamorphic cache is written by every worker's misses; freezing it after warm-up keeps the pages shared. Alpha 26+ matches an entry by shape and key pointer, not key hash, so the freeze drops every entry whose key is not in static data, and an app-owned literal key never hits a frozen entry |
| [`0015-process-tolerate-a-null-argv-and-environ.patch`](porffor-patches/0015-process-tolerate-a-null-argv-and-environ.patch) | null argv and environ | ours | none needed: only an embedding host that runs `clearenv()` (sproutd's template) reaches it | `node:process` init reads `porf_argv[i]` and `environ[i]` without a null check |
| [`0016-security-compiled-code-may-not-name-the-compiler-s-i.patch`](porffor-patches/0016-security-compiled-code-may-not-name-the-compiler-s-i.patch) | refuse the compiler's intrinsics in compiled app code (`refuse.js`) | ours | none needed | `Porffor.c` templates and `Porffor.*` / `__Name_*` intrinsics are refused on untrusted module ASTs and compile-time eval sources; `SB_INPUT_REFUSED`; also refuses `node:ffi` (`import`, `import()`, `require`, `process.getBuiltinModule`); `--sb-allow-intrinsics` for the platform template compile; `REFUSAL_LEVEL` 2 |
| [`0017-codegen-a-numeric-fast-path-for-relational-compares-.patch`](porffor-patches/0017-codegen-a-numeric-fast-path-for-relational-compares-.patch) | numeric fast path for `< <= > >=`, inline `Math.imul` / `Math.clz32` (117 B) | upstream | not filed | two numbers compare with one C compare and `Math.imul` / `Math.clz32` inline on numbers; alpha 28 already inlines `Math.imul` for numbers (#500), the relational fast path and `Math.clz32` remain |
| [`0018-codegen-a-self-reference-reuses-the-callee-not-a-new.patch`](porffor-patches/0018-codegen-a-self-reference-reuses-the-callee-not-a-new.patch) | a self-reference reuses the callee (P21) | upstream | not filed | a recursive call passes the activation's callee instead of allocating a function record per call; reassigned declarations and closure-held callees keep their slot |
| [`0019-codegen-a-name-index-for-the-builtin-shadow-lookup-P.patch`](porffor-patches/0019-codegen-a-name-index-for-the-builtin-shadow-lookup-P.patch) | a name index for `builtinShadow` (P22) | upstream | not filed (speed only; no wrong output) | records each function in a Map by name next to `funcs.push` and reads it in `builtinShadow`; generated C and metadata are byte-identical |
| [`0020-alpha28-interpolate-inline-C-variables-in-icFreezeMe.patch`](porffor-patches/0020-alpha28-interpolate-inline-C-variables-in-icFreezeMe.patch) | alpha 28 inline-C interpolation in `icFreezeMega` | ours | none needed | alpha 28 only splices JavaScript variables into `Porffor.c` templates through `${...}`; our freeze (0014) interpolated `keyPtr` |
| [`0021-alpha28-interpolate-both-inline-C-vars-in-icFreezeMe.patch`](porffor-patches/0021-alpha28-interpolate-both-inline-C-vars-in-icFreezeMe.patch) | alpha 28 inline-C interpolation (assignment target) | ours | none needed | interpolate `isStatic` and `keyPtr` in the freeze's assignment statement |
| [`0022-render-restore-pinned-function-record-layout-at-1-Mi.patch`](porffor-patches/0022-render-restore-pinned-function-record-layout-at-1-Mi.patch) | restore pinned function-record layout at 1 MiB (P2) | ours | none needed | alpha 28 interleaves function records with unit data and adds a per-app tree-shaken record; restore data under 1 MiB, records at 1 MiB, names at 2 MiB, zero data at 4 MiB, and an app-independent trap record at `1 MiB + 65,536 * 8` |
| [`0023-codegen-keep-suspension-positions-per-function-AST-m.patch`](porffor-patches/0023-codegen-keep-suspension-positions-per-function-AST-m.patch) | keep suspension positions per function AST (module-local) | ours | none needed | a program-wide `suspendAt` list let a position in another module change this function's `unwrittenIn` decisions; collect and cache positions per function AST |
| [`0024-render-restore-pointer-thunk-table-for-fork-template.patch`](porffor-patches/0024-render-restore-pointer-thunk-table-for-fork-template.patch) | restore pointer thunk table for fork template | ours | none needed | alpha 28 emits `porf_thk` as a switch; the fork template splits the table into shared and app tails and needs `porf_thk[]` with `porf_thk_slow` / `porf_thk_bad` |
| [`0025-codegen-typed-array-element-access-inline-with-one-c.patch`](porffor-patches/0025-codegen-typed-array-element-access-inline-with-one-c.patch) | typed array element access inline, one compact check (P20/P20b) | upstream | not filed | inlines typed array reads/stores at the access site: Uint8Array has its own arm, the other element kinds share one arm that checks value/index/view/buffer-attached once and switches on the kind only for the element (Uint8Clamped, Int32, Uint32, Float64 inline, the rest through the helpers with the value already converted, BigInt through ToBigInt); detached views read `undefined`; carries Float16Array stores. Replaces the former two patches P20/P20b on alpha 28 |
| [`0026-render-unit-relative-addressing-in-split-mode.patch`](porffor-patches/0026-render-unit-relative-addressing-in-split-mode.patch) | unit-relative addressing in split mode (069, P27) | ours | none needed | an app unit's code, data references and static pointer slots go through load-time bases (`porf_fnbase_<unit>`, `porf_dbase_<unit>`, `porf_zbase_<unit>`, `porf_fnrecs`) and a `dataRelocs` list relocated by `install(const SproutBases*)`, so an app module compiled against one generation loads on a runtime with different common bases; common units and a compile with no app unit are unchanged. The mode is on only when `SB_DYNAMIC_META` is set (the sproutd build template sets it); without it a split or native compile gives the same output as unpatched Porffor |
| [`0027-codegen-interface-dump-hook-for-app-ABI.patch`](porffor-patches/0027-codegen-interface-dump-hook-for-app-ABI.patch) | interface dump hook (069, `SB_IFACE_OUT`) | ours | none needed | only with `SB_IFACE_OUT` set, leaves what the shared prelude leaks into app codegen on `globalThis.__sbInterface` (and the prelude-owned globals on `__sbPreludeOwnedGlobals`) for the host driver to write; no file is written and no IR, data, name or function index changes |
| [`0028-codegen-skip-the-assigned-class-and-Function-source-.patch`](porffor-patches/0028-codegen-skip-the-assigned-class-and-Function-source-.patch) | skip two codegen pre-passes that have nothing to do | upstream | not filed (speed only; no wrong output) | the scan for assigned names also records class declarations and `Function` calls, so the assigned-class rewrite and `specializeFunctionSources` run only when they can change something; generated C is byte-identical |
| [`0029-codegen-find-with-and-direct-eval-during-the-defined.patch`](porffor-patches/0029-codegen-find-with-and-direct-eval-during-the-defined.patch) | `with` and direct `eval` found in the defined-keys walk | upstream | not filed (speed only; no wrong output) | `collectDefinedKeys` sets `dynamicScope`, and the separate `scanDynamicScope` walk is gone; generated C is byte-identical |
| [`0030-codegen-collect-assigned-builtin-members-and-shadowe.patch`](porffor-patches/0030-codegen-collect-assigned-builtin-members-and-shadowe.patch) | one walk for assigned builtin members and shadowed builtin names | upstream | not filed (speed only; no wrong output) | `scanBuiltinWrites` fills both sets, which took two walks; generated C is byte-identical |
| [`0031-builtins-regenerate-compiler-builtins_precompiled.js.patch`](porffor-patches/0031-builtins-regenerate-compiler-builtins_precompiled.js.patch) | regenerated `builtins_precompiled.js` | generated | n/a | the precompiled builtin table, which upstream tracks; `apply` skips this patch and regenerates it, `verify` fails when it is stale |

Counts: 30 patches plus 1 generated: 8 upstream (`repeat`, 117 B, P21, P22, typed-array and the three codegen walk patches 0028 to 0030; none filed upstream), 22 ours (15 carried from alpha 26, 5 alpha-28 adaptations, 2 for design 069: 0026 and 0027), 1 generated.

The generated patch is always the last one (`apply` skips it and re-adds it, `verify` regenerates it last), so the two 069 patches take 0026 and 0027, the codegen walk patches take 0028 to 0030, and the generated table is 0031, still with the same content: none of them changes what the precompile generates. Slot numbers may change if another patch joins this generation.

The alpha 28 rebase dropped twelve alpha 26 patches that are no longer needed: replaceAll pieces, Unicode case mapping, regexp replace callback, `select` reserved name, `Response.redirect`/`error`, dispatch argument order, written class declaration, `Date.parse` HH/HHmm offsets, array string-index store, builtin shadowing scope, method-name reference, and `s += <non-string>` in-place append. The alpha 28 audit then dropped two more that upstream fixed in alpha 28: P13 logical right-operand inference (`7e94c96f`, #456) and P16 `Date.parse` locale and legacy shapes (`befeca5c` and `95f7f537`, #455 and #490). Their repro tests stay in `patch.test.ts` / `miscompile.test.ts` where they guard the compiler's behavior against regressions and pass without the patches. Five new or restored patches plus the consolidated typed-array pass cover our shared-template model on alpha 28: inline-C interpolation in the freeze (0020, 0021), the P2 pinned layout (0022), module-local suspension positions (0023), the fork template's pointer thunk table (0024), and inline typed-array element access with the compact check (0025).

Alpha 28 also fixes the former known gap #499 (`9a1bde51`, local classes and functions are kept local) and all fifteen of our open issues that stock alpha 28 resolved; see the audit table below. No open PRs of ours remain on Porffor: #467, #486, #496 and #498 were closed as superseded by alpha 28.

## Upgrading to a new alpha

1. `bun scripts/porffor-patches.ts apply --base alpha-NN [--upstream <local clone>]`. It fetches the new tag, applies the
   series on the OLD commit first (so every intermediate blob exists), then `git am --3way` onto the new tag, then regenerates
   `builtins_precompiled.js`. The generated patch is never applied, so it never conflicts.
2. On a conflict: edit the files in the checkout (`.porffor-series/` by default), `git add`, `git am --continue`; the
   branch `sb-patches-old` holds the series on the old commit for reference. A patch that upstream fixed is dropped with
   `git am --skip`. Then `bun scripts/porffor-patches.ts precompile`.
3. Passes that made a per-tree choice (P11 picked its anchor by tree before) are plain code now: change the patch for the new alpha.
4. `export` (rewrites `porffor-patches/`), then `vendor --tag alpha-NN` (tarball and manifest), with the bun CI pins.
   Set `CURRENT_ALPHA` in `src/a21/pin.ts` and the `standalone` channel names; update this table.
5. `verify` must pass. Re-run the repros of every upstream issue on the stock tree and note which still fail (see the checks below).
6. Requalify at the tier the change needs (sproutd's `requalify.sh`; a new alpha is the porffor tier, see "Requal tiers").

Dropping or adding a pass is the same flow: `git rebase -i` in the checkout, `export`, `vendor`.

## Alpha 28 check (2026-12-17)

Alpha 28 is upstream `728a70c` (tag `alpha-28`, npm `0.0.0-alpha.28`). The series was 25 patches plus the generated
`builtins_precompiled.js` at this check (0026 and 0027 for design 069 and 0028 to 0030 came later, so it is now 30 patches plus the generated one); no `ours` capability was lost. Upstream changes that pulled the rebase:

- **Inline C interpolation:** `Porffor.c` templates now splice JavaScript values only through `${...}` placeholders.
  The repo's runtime, standalone server, bridge and template files were migrated to that form, and our megamorphic-cache
  freeze gained patches 0020 and 0021.
- **Identifiers and modules:** generated entry is `porf_main.c` / `p_main__main`; module markers are `__mod_`; app units
  are matched with `_m` prefixes. The compile helpers, `pack.ts`, `scan.ts`, standalone build and sproutd template follow
  them; `porf__main.c` is kept as a fallback in the standalone build.
- **Shared-template layout:** upstream interleaved per-unit data and function records and emitted a per-app tree-shaken
  record; patch 0022 restores the P2 ABI (data < 1 MiB, records at 1 MiB, names at 2 MiB, zero data at 4 MiB, trap
  record at `1 MiB + 65,536 * 8`). Upstream also emitted the dynamic thunk dispatch as a switch; patch 0024 restores the
  fork template's pointer table. Patch 0023 keeps suspension positions module-local so unrelated app modules cannot
  change a function's code generation. P20/P20b are consolidated into patch 0025 for alpha 28's codegen shape,
  including Float16Array stores; without it detached typed-array views returned old bytes in `miscompile.test.ts`.
  The tests run with `TZ=UTC` (CI's timezone); the Date locale expectations are UTC-based.

Alpha 28 audit (2026-12-17): stock alpha 28 passes the repros for #454, #455, #456, #457, #459, #460, #461, #462,
#463, #464, #487, #495, #497, #499 and #505, so those issues were closed (15 with evidence comments) and P13/P16
were dropped. #504 is only partly fixed: assigning `Math.max` or `Math.imul` is honored, replacing `globalThis.Math`
still leaves direct `Math.imul(2, 3)` at 6 instead of 5, so it stays open with a comment. Remaining upstream-class
patches still reproduce on stock alpha 28: `repeat` only cuts a constant factor, `Math.clz32` and the relational
compare fast path are not upstream (only `Math.imul` is), recursive calls still allocate a function record, the
`builtinShadow` lookup still scans every function, and detached typed-array views still return stale bytes.

Verification on the adoption branch: `bun run typecheck`, `bun run lint`, `bun test packages/`, `bun scripts/porffor-patches.ts check`
and `verify`, `bun run test-native` selected on Linux/macOS CI; the sproutd porffor-tier requalification on the merged
packages/CLI refs is recorded in `PORFFOR-UPGRADE.md` and `inputs/PROVENANCE.md`. Compatibility notes: the four generation
digests and admission key moved (new alpha); all admission counts, rejected ids, A5 49/3, parity 22 apps 850/850 and
smoke suites are unchanged; EmDash 1.8 single-binary remains blocked by sproutd's static-data guard (not changed by alpha 28).

## Alpha 26 check (2026-11-27)

Alpha 26 is nineteen commits on alpha 25 (tag `alpha-26`, `8037e56`, upstream `main`, 2026-11-27): +1,031/-188 lines in `compiler/` and `runtime/`
(`render.js` +109, `codegen.js` +133, `builtins/_internal_object.ts` +86, `builtins/string.ts`, `regexp.ts`, `json.ts`, and a new `runtime/node/ffi.js`, 632 lines).
It is performance work (string `+=` on object properties through ropes, inlined `strcat` and `porf_cmp`, `fastPush` through `porf_arr_push`, a new
`__porffor_rope` heap type), `node:ffi`, and the fixes below.

`apply --base alpha-26` applied 27 of the 29 patches and stopped on two, 0017 and 0021; 0027 applied cleanly but upstream fixed it, so it is dropped too (**one rebased, two dropped, no `ours` patch lost**):

| Patch | Upstream commit | Resolution |
| --- | --- | --- |
| 0017 megamorphic cache freeze | `a360d7f2` builtins/object: tell apart keys sharing a hash (megamorphic cache entries now carry the key pointer, `icStoreMega` takes a `keyPtr`) | rebased: `icStoreMega(shape, hash, keyPtr, holder, i, epoch)` keeps its new signature and our `if (icMegaFrozen != 0) return;` stays its first line |
| 0021 JSON wide strings (P9, [#464](https://github.com/CanadaHonk/porffor/issues/464)) | `d648a51e` builtins/json: wide strings sized to their closing quote | **dropped**: stock alpha 26 parses the 6,000-object repro (the test in `patch.test.ts` stays and passes without the patch) |
| 0027 block function order (P15, packages #299) | `e12413a4` codegen: written function declarations generate after the hoisted run | **dropped**: the Alchemy-shape repro prints `ok` and `b` on stock alpha 26 and threw a TypeError on stock alpha 25 (its test in `miscompile.test.ts` stays and passes without the patch) |

Upstream commits that touch our areas and need no change in the series: `f80cfa57` (large links go through a response file) and `6e3dc3a6` (no spread pushes of
unit-sized arrays) are for sproutd's split link, see sproutd's note below; `d84af367` (ropes) adds a GC scan case for the new type, which our collector hooks do not anchor on;
`0a081512` (`memberCall`), `8037e56d` (`porf_cmp`) and `a8438e53` (inline `porf_str_concat`) touch no anchor.

Test changes the new alpha needed: the P14 test (globals unit byte for byte across apps) compiled three apps whose builtin sets differ without the anchor sproutd uses.
On alpha 26 the property-key strings are in the builtins unit's data, laid out by content, so a builtin only one app links (`parseInt`) moved the globals unit's string offsets.
The test's template now references the builtins its apps use, as sproutd's builtin anchor does. The requalification (below) is what proves the real template; the standalone
channel check lists `alpha-25` as no longer supported.

Repros on the **unpatched** alpha 26 tree (macOS arm64, `bun runtime/index.js native`), 2026-11-27:

| Issue | Stock alpha 26 | Patched |
| --- | --- | --- |
| [#454](https://github.com/CanadaHonk/porffor/issues/454) | still fails: `decode(Buffer.from("hello world"), 6, 5)` gives `\|11`, `pick("abcdef", 2, 3)` gives `\|5` | `world\|11`, `cde\|5` |
| [#455](https://github.com/CanadaHonk/porffor/issues/455) | still fails: `+00` and `+0000` are `NaN` | the epoch ms |
| [#456](https://github.com/CanadaHonk/porffor/issues/456) | still fails: `object 1`, `object 1` | `number 1`, `function 1` |
| [#457](https://github.com/CanadaHonk/porffor/issues/457) | still fails: `A = A` makes `A` `undefined`; the merge pattern throws | `function`, `function 9` |
| [#459](https://github.com/CanadaHonk/porffor/issues/459) | still quadratic: 20,000 to 160,000 pairs take 61, 298, 980, 3,145 ms (about 3.2 times per doubling) | 8, 15, 38, 86 ms |
| [#460](https://github.com/CanadaHonk/porffor/issues/460) | still quadratic: 50,000 to 200,000 pairs, function replacement 649, 2,924, 21,646 ms; template 1,264, 6,881, 41,777 ms | 25, 46, 92 ms; 65, 158, 304 ms |
| [#461](https://github.com/CanadaHonk/porffor/issues/461) | still fails: `é ж É` unchanged | `É Ж é` |
| [#462](https://github.com/CanadaHonk/porffor/issues/462) | still fails: `const select = 1` is `redefinition of 'select' as different kind of symbol` (macOS `sys/_select.h`; glibc not run on this Mac) | `1` |
| [#463](https://github.com/CanadaHonk/porffor/issues/463) | still fails: `undefined undefined` | `function function` |
| [#464](https://github.com/CanadaHonk/porffor/issues/464) | **fixed** by `d648a51e`: 6,000 objects with `"naïve 中文"` parse in 27 ms | no patch |
| P15 (packages #299, not filed) | **fixed** by `e12413a4` | no patch |
| P16 (not filed) | still fails: `new Date(d.toLocaleString("en-US", { timeZone: "UTC" }))` is `NaN` | the epoch second |
| P17 (not filed) | still fails: `a["2"] = Object.create(null)` throws "Cannot convert an object to primitive" | `object` |

All ten issues are still open (#464 now has a fix upstream; it is still open and has one comment). Open upstream PRs that cover a patch, none merged: [#467](https://github.com/CanadaHonk/porffor/pull/467) (`select`, #462) and [#468](https://github.com/CanadaHonk/porffor/pull/468) (wide JSON strings; `d648a51e` fixed the same bug on `main` another way). [#420](https://github.com/CanadaHonk/porffor/pull/420)/[#421](https://github.com/CanadaHonk/porffor/pull/421) (inline caches, near 0017's code) are still open; `a360d7f2` already changed the megamorphic cache. We do not post on upstream; whether to close or comment is the user's call.

## Alpha 26 qualification (2026-11-27)

**Re-run after the review fixes (packages `4c07faa`, sproutd generation 1ba33bb6):** the series changed (0017, 0025), so the porffor tier was run again, `requalify.sh --tier porffor --repro` on a tree with #161 and #317: every count equals the expectations (analysis-probes now 7/4/1 with three shared-prefix probes), the clean build reproduced, 30 smoke suites, parity 830 of 831; density 950 apps at 1536M A B A B against main passed 4 of 4 (idle PSS 5 to 7 MiB lower, worker anonymous memory +56 KiB, paired per-app memory -11.0 and +1.2 KiB: the +52 KiB is the shared template, as suspected); CPU-heavy A/B -0.9% req/s with a +9% p99; containment, admin, reaping and the 25 real apps served pass. Numbers: sproutd `benchmarks/alpha-26-review-fixes-2026-11-27`. The paragraph below describes the first run (898c2dc).

`build/requalify.sh --tier porffor --repro` in sproutd (sproutboat/sproutd #162, this series at `898c2dc`; the head since is documentation only; Linux smokes): every count equals the alpha 25 baseline (probes 7/2/0, globals-probes 10/0/1, b10 64/0/0, b10-real 25/0/0, corpus 1,024/0/0, A5 49/3, parity 830 of 831 equal), 30 smoke suites pass, the generation (abi `8e3e8fd8`) is reproduced by a clean second build, and the split link needs no change. Density on the same host, A B A B against alpha 25: all eight trials pass at 950 apps per 1,536M and 1,000 per 2,048M, idle PSS 8 to 10 MiB lower at 950 while the worker's anonymous memory is 52 KiB higher (not investigated; the cgroup total is equal). A hello app compiles to 8,944 bytes against 8,888, in a median 9.5 s against 9.5 s. The bun pins stay at 1.4.4 (the whole suite and every requal ran on it). `bun run test:native lto cc` on macOS arm64 with the alpha 26 channel: 2 of 2 pass. The Linux `native` job runs in CI when the PR is marked ready. The `test` suite: 784 pass, 0 fail.

## Alpha 26 review follow-up (2026-11-27): `node:ffi` and the native-reaching modules

The review of #318 found that alpha 26's new `runtime/node/ffi.js` (raw `dlopen`, calls through function pointers, raw memory; `specializeFfi` injects `Porffor.c` into the AST after the refusal has run) was reachable from compiled app code. Patch 0025 now refuses it (`isNativeBuiltin` in `refuse.js`, checked where an import is resolved in `modules.js`: `import`, `import()`, `require`, `process.getBuiltinModule`, a cjs `module.exports = require(...)` re-export), with `SB_INPUT_REFUSED` and `REFUSAL_LEVEL` 2; the entry (a standalone build), the runtime and `--sb-allow-intrinsics` keep it. Patch 0017's freeze also drops megamorphic entries whose key is not in static data.

How a tenant gets to a Porffor runtime module, measured on the generation built from the series before this fix (`3d5ac14`) and from this one (sproutd `build/admission-check.ts` on one tiny app per module, 2026-11-27):

- **A static `import 'node:X'` does not reach the compiler as one.** The CLI's bundler resolves it first: `node:child_process` becomes an empty stub (`() => ({})`), `node:net`, `node:tls`, `node:dns`, `node:fs` and `node:crypto` become `sb-socket-shim` modules whose calls throw "unavailable", `node:async_hooks` and `node:url` become `sb-node-shim`; `node:ffi` and `node:test` do not resolve at all (a bundle error).
- **`process.getBuiltinModule('node:X')` with `nodejs_compat` survives bundling untouched** and is the way in: the CLI's check accepts it, and the compiler links the runtime module (`builtinModuleTarget` in `modules.js`). A literal `import` or `require` of `node:X` in a bundle the CLI did not make is linked the same way, and `ffi` is refused there too; a computed specifier (`import('node:' + x)`) links nothing and fails when it runs.
- **Admission (sproutd) is the second gate.** A module that is not in the shared template changes the template prefix, so the app is `abi_rejected` and never loaded. That is a rule of the ABI check, not a policy, which is why `ffi` is now refused in the compiler too.

| Module | What it reaches | `process.getBuiltinModule` then admission (before the fix; after is the same except `ffi`) | What the worker sandbox does if it ever ran |
| --- | --- | --- | --- |
| `ffi` | `dlopen` of any library, calls through function pointers, raw memory | `abi_rejected` before (`porf_runtime.c` and the function and global tables moved); **`compile_failed` (`SB_INPUT_REFUSED`) after** | nothing for calls that stay in the process: the seccomp denylist names syscalls, so `getuid`, `mmap` and plain libc calls run. **Refused now.** |
| `child_process`, `worker_threads` | `fork()` and `execvp`, libuv `uv_spawn`; a worker is a child process started through `child_process.fork`, not a thread | `abi_rejected` (8 and 49 units) | `fork` and `vfork` return EPERM, `clone` without `CLONE_THREAD` EPERM, `clone3` ENOSYS (sproutd's `restrict_syscalls`, with #161's additions); `kill`, `tgkill` and `pidfd_*` only reach the process itself; Landlock grants no execute |
| `net`, `tls`, `http`, `https`, `http2`, `dns` | libuv and OpenSSL sockets, servers and clients, name lookup | `abi_rejected` (net 8, dns 7, tls, http and https 49 units; `http2` without a named unit) | `socket`, `socketpair`, `bind`, `listen`, `accept` and `connect` return EPERM and Landlock handles TCP bind and connect; a worker uses only the sockets the host gave it |
| `fs` | Porffor's file binding | `abi_rejected` (49 units, the globals unit among them) | Landlock: the app's own state and spool directories, its module, the assets view, `/dev/urandom`; no execute |
| `os`, `tty`, `readline`, `zlib`, `crypto`, `url`, `timers`, `inspector`, `test` | host facts (libuv), terminal ioctls, stdin, compression, TLS and hashing, URL parsing, the event loop | `abi_rejected` (1 to 8 units each; `inspector` with none named) | `os.networkInterfaces()` needs a netlink socket (EPERM); the rest is in-process compute or reads of the app's own descriptors |
| `module`, `vm` | `createRequire` (only modules in the bundle, by name), `vm` (compile time only, constant sources, parsed by the compiler with the intrinsics refused) | `abi_rejected` (22 units with the builtins unit, and 1 unit) | no new reach |
| `assert`, `async_hooks`, `buffer`, `events`, `perf_hooks`, `process`, `stream`, `util`, `v8` | JavaScript, or C the template already links for every app | `admitted` | nothing beyond what every app has |
| `dgram`, `cluster`, `repl`, `sea`, `sqlite` | not in this runtime | `getBuiltinModule` answers `undefined`; admitted | none |

So today a tenant cannot import any of them except through `process.getBuiltinModule`, admission rejects every one that is not already in the template, and the sandbox would stop the process, socket and exec ones anyway; `ffi` is the one the sandbox could not stop, and it is refused. Refusing the others in the compiler (a one-line addition to `NATIVE_BUILTINS`) is a product decision, not made here: Workers ships `node:child_process` and `node:net` stubs, and an app that imports one today gets a stub from the CLI. Recommendation: put `child_process` and `worker_threads` on the security-pass list, and refuse them in the compiler if the pass wants the policy not to rest on the ABI check.

## Alpha 25 check (2026-11-17)

Alpha 25 is twenty-five commits on alpha 24 (npm `0.0.0-alpha.25`, gitHead `c9af40c`, upstream `main`, published 2026-11-17 08:05 UTC): +387/-129
lines in `compiler/` (`codegen.js` +177, `render.js` +125, `builtins/date.ts`, `json.ts`, `object.ts`, `index.js`, `ir.js`) and `runtime/node/`
(`buffer.js`, `crypto.js` with AES-GCM, `stream/consumers.js`, `internal/bytes.js`, `internal/loop.js`). It is performance work (inlined
`charCodeAt`, fewer calls to out-of-line helpers, a bigger small-heap nursery, native Buffer search) plus two fixes and Node API additions.

`apply --base alpha-25` applied 22 of the 25 patches as they were and stopped on three, resolved by hand (**no pass dropped, none rewritten**):

| Patch | Upstream commit that moved the anchor | Resolution |
| --- | --- | --- |
| 0011 shared dispatch per unit (P8) | the `generateCall` dispatch block is wrapped in a `const dispatch = () => { ... }` closure | the same `sharedFunc(src, scope, name + '_' + arity)` call inside the closure |
| 0022 dispatch argument order (P10) | same block | `reuse(scope, ...)` on each argument, inside the closure |
| 0015 collector hooks | `fc25f011` render: small heap nursery up to **eight** times live (was twice), `fa10dfbb` promoted limit follows nursery survival | our memory-limit clamp (`porf_gc_limit_room`) stays on top of upstream's cap: `cap = min(cap_free, cap_room)`, `cap_free` now uses `8u` |

Upstream commits that touch our areas and need no change: `7dcc16ee` (darwin link: export only `main`, `-no_compact_unwind`; Linux unchanged, and `SB_EXTRA_LINK` is
independent), `c1ec0114` (split units read `porf_mem` as a `const`; `main` calls a new noinline `porf_start`; our P2/P3 layout and the pinned ABI regions
are not in that code), `454a12a9` (`spawnSync` for large links), `7d6a67cc` (cleared timers drop their context; our per-request CPU stamp is on promise reactions),
`36047302`/`a43dfe0a` (for-in slot and object-literal order; #454's repro still fails without P10).

Repros on the **unpatched** alpha 25 tree (macOS arm64), 2026-11-17: all still fail, so no pass can be dropped, and all pass on the patched tree.

| Issue | Stock alpha 25 | Patched |
| --- | --- | --- |
| [#454](https://github.com/CanadaHonk/porffor/issues/454) | `decode(Buffer.from("hello world"), 6, 5)` gives `"\|11"` | `world\|11` |
| [#455](https://github.com/CanadaHonk/porffor/issues/455) | `new Date("2026-11-08 14:48:19.097+00")` is `NaN` | the epoch ms |
| [#456](https://github.com/CanadaHonk/porffor/issues/456) | `o \|\| (o = {})` retypes `o`: `typeof o` is `"object"` | `"number"` |
| [#457](https://github.com/CanadaHonk/porffor/issues/457) | `class A {}; A = A; typeof A` is `"undefined"` | `"function"` |
| [#459](https://github.com/CanadaHonk/porffor/issues/459) | `"ab".repeat(200000).replaceAll("a", "xyz")`: 7.4 s | fast |
| [#460](https://github.com/CanadaHonk/porffor/issues/460) | `.replace(/a/g, fn)` on 200 KB: 5.0 s | fast |
| [#461](https://github.com/CanadaHonk/porffor/issues/461) | `"é".toUpperCase()` unchanged | `É` |
| [#462](https://github.com/CanadaHonk/porffor/issues/462) | `const select = 1` fails the C compile (also on macOS: `select` is a function in `<sys/select.h>`) | 1 |
| [#463](https://github.com/CanadaHonk/porffor/issues/463) | `typeof Response.redirect` is `"undefined"` | `function` |
| [#464](https://github.com/CanadaHonk/porffor/issues/464) | `JSON.parse` of 6,000 objects with `"naïve 中文"` dies (no output) | parses |

All ten issues are still open with no comments and no linked PR. Open upstream PRs that cover a patch: [#467](https://github.com/CanadaHonk/porffor/pull/467) (`select`, #462),
[#468](https://github.com/CanadaHonk/porffor/pull/468) (wide JSON strings, #464) and [#466](https://github.com/CanadaHonk/porffor/pull/466) (`Response.redirect`/`error`, #463, by another contributor);
none is merged, none is in alpha 25. [#420](https://github.com/CanadaHonk/porffor/pull/420)/[#421](https://github.com/CanadaHonk/porffor/pull/421) (inline caches, near P17's code) are open.
Our two older PRs, [#422](https://github.com/CanadaHonk/porffor/pull/422) and [#423](https://github.com/CanadaHonk/porffor/pull/423), are closed unmerged.
`typeof` namespace/enum/decorator code still compiles; no workaround in this repo for TypeScript syntax exists.

## Alpha 24 check (2026-11-14)

Alpha 24 is fifteen commits on alpha 23 (npm `0.0.0-alpha.24`, gitHead `1b8225e`, which is upstream `main`): +~620/-~245 lines in
`compiler/` (new `typescript.js` and `builtins/decorator.ts`, `codegen.js` +220/-135, `modules.js`, `parser/`, `semantic.js`,
`render.js`) and the CI workflow. It touches none of `builtins/string.ts`, `regexp.ts`, `json.ts`, `date.ts`, `promise.ts` or `runtime/`.

| Upstream commit | Touches | Effect on the chain |
| --- | --- | --- |
| `99bf9066` compiler: ts lowering and decorators | new `typescript.js` (namespaces, enums, parameter properties), `builtins/decorator.ts`, class codegen in `codegen.js` (`classDecorators`, `decl._boxed`, `decl._tdzCheck`) | **P5**: the class computed-key line moved two columns left, so its anchor is now indentation-free. **P11**: the `classRoot` line now reads `decl._writes && !classDecorators`; the pass picks the anchor by tree and, on alpha 24, skips a decorated or boxed class (their binding is written elsewhere). `channelOfTree` tells alpha 24 by the presence of `compiler/typescript.js` |
| `c17f9def` runtime tdz for top-level lexicals | `codegen.js` | none |
| `cacc5536`, `15df2d2d` evaluation order | `codegen.js` | none for P10: `#454` still reproduces (below) |
| `e92728e3` porf_invoke cases per signature, `07df32d3` -ffp-contract=off | `render.js` | none of our passes anchors there; the template script (`sproutd/build/a21/prepare-dynamic-template.py`) and tests that grep the emitted C should be rechecked before alpha 24 becomes a generation |
| the other eight (`1b8225ea`, `4e979c1f`, `3083bfe1`, `84e04400`, `8d789adc`, `a44777ff`, `972721ca`, CI) | `codegen.js`, `parser/`, `render.js`, workflow | none |

Repros run on the **unpatched** alpha 24 tree (macOS arm64), 2026-11-14. All still fail, so no pass can be dropped:

| Issue | Result on stock alpha 24 |
| --- | --- |
| [#454](https://github.com/CanadaHonk/porffor/issues/454) | `decode(Buffer.from("hello world"), 6, 5)` gives `"\|11"`, expected `"world\|11"` |
| [#455](https://github.com/CanadaHonk/porffor/issues/455) | `new Date("2026-11-08 14:48:19.097+00")` and `...+0000` are `NaN` |
| [#456](https://github.com/CanadaHonk/porffor/issues/456) | `function f(){ let o = 1; o \|\| (o = {}); return typeof o }` is `"object"` |
| [#457](https://github.com/CanadaHonk/porffor/issues/457) | `class A {}; A = A; typeof A` is `"undefined"` |
| [#461](https://github.com/CanadaHonk/porffor/issues/461) | `"é".toUpperCase()` and `"ж".toUpperCase()` are unchanged |
| [#463](https://github.com/CanadaHonk/porffor/issues/463) | `typeof Response.redirect` and `Response.error` are `"undefined"` |
| [#459](https://github.com/CanadaHonk/porffor/issues/459), [#460](https://github.com/CanadaHonk/porffor/issues/460), [#464](https://github.com/CanadaHonk/porffor/issues/464) | not rerun: `builtins/string.ts`, `regexp.ts` and `json.ts` are byte-identical to alpha 23, whose repros failed |
| [#462](https://github.com/CanadaHonk/porffor/issues/462) | not run (Linux glibc only); the `cReservedNames` anchor is still there once |

All ten issues are still open with no comments and no linked PR. With the chain applied, `a21/miscompile.test.ts` (P10, P11, P12, P13
end to end, compiled to native binaries) passes on both alpha 23 and alpha 24. A TypeScript file with a `namespace`, an `enum`, a
decorated method and a parameter property compiles and runs correctly on stock and on patched alpha 24; the repo had no workaround
for any of them to remove.

## Alpha 24 qualification (2026-11-14)

`SPROUTBOAT_PORFFOR_CHANNEL=alpha-24 bun scripts/test-native.ts` on a Linux host (x64, Debian 13, concurrency 2, 5 GiB cap): 47 passed, 3 failed in 499 s.
The three failures (`native-ltx`, `native-d1`, `native-db-table`) were `sqlite3.h` and `-lsqlite3` missing on the box (CI installs `libsqlite3-dev`); rerun
with the dev package unpacked into a scratch directory and `CPATH`/`LIBRARY_PATH` pointing at it, all three pass. Seven of the 47 only printed a skip:
five need `SB_CLI` (`sockets-starttls`, `do-evict`, `websockets-outbound`, `async-local-storage`, `sqlite-lock`) and ran on the Mac (arm64) against a
sproutboat-cli `cb5624a` worktree linked to this checkout: 5 of 5 pass; `native-cc` and `native-lto` skipped because their gate was `=== "alpha-23"`
(this PR widens it to alpha 24) and pass on the Mac on alpha 24. So every `test:native-*` script has passed on alpha 24. No new Porffor bug was found.
The sproutd side (a template-script break from `e92728e3`'s new `porf_invoke` tables) is sproutd #123.

## Issues we filed that are not tied to a pass

[#385](https://github.com/CanadaHonk/porffor/issues/385), [#386](https://github.com/CanadaHonk/porffor/issues/386),
[#387](https://github.com/CanadaHonk/porffor/issues/387), [#388](https://github.com/CanadaHonk/porffor/issues/388),
[#400](https://github.com/CanadaHonk/porffor/issues/400), [#425](https://github.com/CanadaHonk/porffor/issues/425),
[#426](https://github.com/CanadaHonk/porffor/issues/426), [#427](https://github.com/CanadaHonk/porffor/issues/427)
and [#428](https://github.com/CanadaHonk/porffor/issues/428) are closed. Open PRs of ours:
[#422](https://github.com/CanadaHonk/porffor/pull/422) (heap BigInts in conservative GC scans) and
[#423](https://github.com/CanadaHonk/porffor/pull/423) (globalThis rewrites only changed bindings);
[#395](https://github.com/CanadaHonk/porffor/pull/395) (TextEncoder astral chars) is merged.

## The standalone server's sources

The standalone build does not read an upstream tree for its server. `src/a21/standalone-server/` holds it, each file with
a provenance header, and `sources.json` records the hashes:

- `uws-shim.cpp`: the uWebSockets server shim (C++), which `standalone-shim.ts` rewrites over the flat bridge at build time.
- `web-classes.js`: Headers, Blob, File, TextEncoder, TextDecoder, URL, Request and Response, composed into the shared prelude.
- `uws-patches/`: unified diffs against uWebSockets `360c276` that every checkout the server compiles against gets: upstream
  Porffor's two (no default 404, shorter error strings) and sproutboat #236 (HTTP/1.0).

They began as the output of the Porffor alpha 19 patch chain and were compared with it byte for byte when they were vendored
(`toolchain: vendor the standalone server's sources`). They are maintained by hand now. After an edit: `bun scripts/standalone-sources.ts write`
(recomputes `sources.json`; needs git and the network for uWebSockets). CI runs `check` (hashes) and `verify` (fetch uWebSockets,
apply the patches, compare the tree) on every PR.
