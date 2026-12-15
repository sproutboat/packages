import cloudflare from "@cloudflare/oxlint-config";
import { defineConfig } from "oxlint";

// Shared baseline: @cloudflare/oxlint-config (pins in AGENTS.md, "Tooling"); type-aware rules run on tsrs.
// Rules the preset enables that this repo does not pass yet are listed below with their finding counts.
// Turn one on by deleting its line and fixing what it reports; the list only shrinks.
const baselineOff = {
  // baseline:begin
  "typescript/no-unsafe-call": "off", // 4508
  "typescript/no-unsafe-member-access": "off", // 3425
  curly: "off", // 3115
  "typescript/no-unsafe-assignment": "off", // 1639
  "typescript/array-type": "off", // 556
  "typescript/no-unsafe-argument": "off", // 517
  eqeqeq: "off", // 318
  "no-console": "off", // 244
  "no-undef": "off", // 221
  "unicorn/numeric-separators-style": "off", // 212
  "typescript/no-unsafe-return": "off", // 209
  "@nkzw/no-instanceof": "off", // 111
  "unicorn/consistent-function-scoping": "off", // 99
  "typescript/no-non-null-assertion": "off", // 86
  "import/consistent-type-specifier-style": "off", // 85
  "unicorn/catch-error-name": "off", // 71
  "prefer-const": "off", // 60
  "typescript/no-unnecessary-type-assertion": "off", // 60
  "unicorn/prefer-string-replace-all": "off", // 59
  "typescript/no-unsafe-type-assertion": "off", // 53
  "typescript/await-thenable": "off", // 43
  "no-var": "off", // 35
  "unicorn/prefer-string-raw": "off", // 34
  "no-promise-executor-return": "off", // 26
  "typescript/use-unknown-in-catch-callback-variable": "off", // 21
  "unicorn/prefer-at": "off", // 19
  "prefer-arrow-callback": "off", // 18
  "no-useless-assignment": "off", // 17
  "no-unused-vars": "off", // 15
  "typescript/no-floating-promises": "off", // 15
  "unicorn/prefer-number-properties": "off", // 13
  "unicorn/prefer-optional-catch-binding": "off", // 13
  "unicorn/prefer-single-call": "off", // 10
  "preserve-caught-error": "off", // 9
  "unicorn/prefer-native-coercion-functions": "off", // 8
  "typescript/unbound-method": "off", // 8
  "no-empty": "off", // 7
  "typescript/no-explicit-any": "off", // 7
  "no-control-regex": "off", // 4
  "quality/no-array-filter-map": "off", // 4
  "typescript/no-misused-promises": "off", // 4
  "unicorn/text-encoding-identifier-case": "off", // 3
  "no-self-compare": "off", // 3
  "typescript/require-array-sort-compare": "off", // 3
  "unicorn/prefer-set-has": "off", // 2
  "unicorn/no-hex-escape": "off", // 2
  "object-shorthand": "off", // 2
  "quality/no-chained-type-assertions": "off", // 2
  "typescript/no-misused-spread": "off", // 2
  "import/export": "off", // 1
  "no-regex-spaces": "off", // 1
  "quality/no-unsafe-dictionary-type": "off", // 1
  "quality/no-reflect-get": "off", // 1
  "unicorn/no-abusive-eslint-disable": "off", // 1
  "oxc/bad-bitwise-operator": "off", // 1
  "no-unused-expressions": "off", // 1
  "prefer-object-has-own": "off", // 1
  "import/no-namespace": "off", // 1
  "no-unsafe-optional-chaining": "off", // 1
  // baseline:end
} satisfies Record<string, "off">;

export default defineConfig({
  extends: [cloudflare],
  env: cloudflare.env,
  // Unused-directive reporting is off while rules are baselined off: their disable comments look unused until the rule returns.
  options: { typeCheck: false, reportUnusedDisableDirectives: "off" },
  ignorePatterns: [
    ...cloudflare.ignorePatterns,
    "packages/emit/test/fixtures/**",
    ".agent/**",
    "docs/sockets/**",
    ".agents/**",
    ".claude/**",
    ".codex/**",
    ".continue/**",
    ".cursor/**",
    ".gemini/**",
    ".opencode/**",
    ".pi/**",
    ".roo/**",
    ".windsurf/**",
    "tools/oxlint/anti-slop/**",
    "packages/toolchain/src/a21/standalone-server/*.js",
    "packages/toolchain/src/a21/standalone-server/*.cpp",
  ],
  jsPlugins: [
    { name: "anti-slop", specifier: "./tools/oxlint/anti-slop/index.ts" },
    { name: "sproutboat", specifier: "./.oxlint/sproutboat/index.ts" },
  ],
  overrides: [
    // Last, so the preset's own overrides (some use the @typescript-eslint/ alias) can't re-enable a baselined rule.
    { files: ["**/*"], rules: baselineOff },
  ],
  rules: {
    "sproutboat/max-comment-lines": "error",
    "anti-slop/no-chained-type-assertions": "error",
    "anti-slop/no-conditional-empty-object-spread": "error",
    "anti-slop/no-known-value-widening": "error",
    "anti-slop/no-module-mocking": "error",
    "anti-slop/no-object-parameters": "error",
    "anti-slop/no-reflect-apply": "error",
    "anti-slop/no-reflect-get": "error",
    "anti-slop/no-runtime-typeof": "error",
    "anti-slop/no-shape-in-symbol-names": "error",
    "anti-slop/no-unknown-parameters": "error",
    "anti-slop/no-unknown-returns": "error",
    "anti-slop/no-unknown-type-aliases": "error",
    "anti-slop/no-unsafe-dictionary-type": "error",
    "anti-slop/no-widen-then-assert": "error",
    "anti-slop/require-safety-comment-for-type-assertion": "error",
  },
});
