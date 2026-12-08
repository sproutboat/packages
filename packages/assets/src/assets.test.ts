import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  contentType,
  isSproutFirst,
  matchHeaders,
  findRedirect,
  matchRedirect,
  parseAssetsIgnore,
  parseHeaders,
  parseRedirects,
  resolveAssetKey,
  readAssetRules,
  walkAssets,
} from "./assets";

test("contentType maps known extensions, defaults to octet-stream", () => {
  expect(contentType("index.html")).toBe("text/html; charset=utf-8");
  expect(contentType("app.CSS")).toBe("text/css; charset=utf-8");
  expect(contentType("logo.png")).toBe("image/png");
  expect(contentType("archive.tar")).toBe("application/octet-stream");
  expect(contentType("noext")).toBe("application/octet-stream");
});

test("contentType maps .md and .markdown to text/markdown, whatever the case", () => {
  expect(contentType("README.md")).toBe("text/markdown; charset=utf-8");
  expect(contentType("/docs/guide.markdown")).toBe("text/markdown; charset=utf-8");
  expect(contentType("CHANGELOG.MD")).toBe("text/markdown; charset=utf-8");
  expect(contentType("notes.md.txt")).toBe("text/plain; charset=utf-8");
  expect(contentType("md")).toBe("application/octet-stream");
});

test("isSproutFirst: boolean short-circuits; patterns match with negation", () => {
  expect(isSproutFirst(true, "/anything")).toBe(true);
  expect(isSproutFirst(false, "/anything")).toBe(false);
  expect(isSproutFirst(["/api/*"], "/api/users")).toBe(true);
  expect(isSproutFirst(["/api/*"], "/index.html")).toBe(false);
  expect(isSproutFirst(["/api/*", "!/api/docs/*"], "/api/docs/intro")).toBe(false);
  expect(isSproutFirst(["/api/**"], "/api/a/b/c")).toBe(true);
  expect(isSproutFirst(["/api/*"], "/api/a/b")).toBe(false); // single * stays in a segment
});

test("walkAssets hashes every file under a directory, posix keys", () => {
  const dir = mkdtempSync(join(tmpdir(), "sb-walk-"));
  mkdirSync(join(dir, "css"));
  writeFileSync(join(dir, "index.html"), "<h1>hi</h1>");
  writeFileSync(join(dir, "css", "app.css"), "body{}");
  const files = walkAssets(dir);
  expect(Object.keys(files).sort()).toEqual(["/css/app.css", "/index.html"]);
  expect(files["/index.html"]).toMatchObject({ size: 11, type: "text/html; charset=utf-8" });
  expect(files["/index.html"].hash).toMatch(/^[0-9a-f]{64}$/);
  rmSync(dir, { recursive: true, force: true });
});

test("walkAssets uploads dotfiles like Wrangler, so /.well-known/ is served", () => {
  const dir = mkdtempSync(join(tmpdir(), "sb-walk-dots-"));
  try {
    mkdirSync(join(dir, ".well-known", "agent-skills"), { recursive: true });
    writeFileSync(join(dir, "index.html"), "<p>hi</p>");
    writeFileSync(join(dir, ".hidden-file"), "keep");
    writeFileSync(join(dir, ".well-known", "security.txt"), "Contact: x");
    writeFileSync(join(dir, ".well-known", "agent-skills", "a.json"), "{}");
    expect(Object.keys(walkAssets(dir)).sort()).toEqual([
      "/.hidden-file",
      "/.well-known/agent-skills/a.json",
      "/.well-known/security.txt",
      "/index.html",
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("walkAssets never uploads git, secrets, .DS_Store, .assetsignore or node_modules, at any depth", () => {
  const dir = mkdtempSync(join(tmpdir(), "sb-walk-deny-"));
  try {
    mkdirSync(join(dir, ".git"), { recursive: true });
    mkdirSync(join(dir, "node_modules", "x"), { recursive: true });
    mkdirSync(join(dir, "sub", "node_modules"), { recursive: true });
    writeFileSync(join(dir, "index.html"), "<p>hi</p>");
    writeFileSync(join(dir, ".git", "config"), "[remote]");
    writeFileSync(join(dir, ".DS_Store"), "junk");
    writeFileSync(join(dir, ".env"), "SECRET=1");
    writeFileSync(join(dir, ".env.local"), "SECRET=2");
    writeFileSync(join(dir, ".dev.vars"), "SECRET=3");
    writeFileSync(join(dir, ".assetsignore"), "");
    writeFileSync(join(dir, "node_modules", "x", "i.js"), "0");
    writeFileSync(join(dir, "sub", "node_modules", "i.js"), "0");
    writeFileSync(join(dir, "sub", ".env.production"), "SECRET=4");
    expect(Object.keys(walkAssets(dir)).sort()).toEqual(["/index.html"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("walkAssets excludes _headers/_redirects at the root, but not nested files with those names", () => {
  const dir = mkdtempSync(join(tmpdir(), "sb-walk-"));
  mkdirSync(join(dir, "sub"));
  writeFileSync(join(dir, "_headers"), "/*\n  X-Test: 1\n");
  writeFileSync(join(dir, "_redirects"), "/a /b\n");
  writeFileSync(join(dir, "sub", "_headers"), "not config, just a file");
  const files = walkAssets(dir);
  expect(Object.keys(files).sort()).toEqual(["/sub/_headers"]);
  rmSync(dir, { recursive: true, force: true });
});

test("parseHeaders: set and unset lines, comments, and blank lines ending a block", () => {
  const rules = parseHeaders(
    [
      "# a comment",
      "/*",
      "  X-Frame-Options: DENY",
      "  Cache-Control: no-cache",
      "",
      "/assets/*",
      "  Cache-Control: public, max-age=31536000",
      "  ! X-Frame-Options",
    ].join("\n"),
  );
  expect(rules).toEqual([
    {
      pattern: "/*",
      set: [
        ["X-Frame-Options", "DENY"],
        ["Cache-Control", "no-cache"],
      ],
      unset: [],
    },
    { pattern: "/assets/*", set: [["Cache-Control", "public, max-age=31536000"]], unset: ["X-Frame-Options"] },
  ]);
});

test("parseHeaders: an indented line with no preceding pattern is ignored", () => {
  expect(parseHeaders("  X-Test: 1\n")).toEqual([]);
});

test("matchHeaders: returns rules whose pattern matches, in file order", () => {
  const rules = parseHeaders("/*\n  A: 1\n\n/assets/*\n  B: 2\n");
  expect(matchHeaders(rules, "/assets/app.js").map((r) => r.pattern)).toEqual(["/*", "/assets/*"]);
  expect(matchHeaders(rules, "/index.html").map((r) => r.pattern)).toEqual(["/*"]);
});

test("parseRedirects: from/to/status, default status, malformed lines dropped", () => {
  expect(
    parseRedirects(["# comment", "/old /new 301", "/a /b", "/bad-status /c 200", "just-one-token"].join("\n")),
  ).toEqual([
    { from: "/old", to: "/new", status: 301 },
    { from: "/a", to: "/b", status: 302 },
  ]);
});

test("matchRedirect: exact path, no placeholders", () => {
  const rule = { from: "/old", to: "/new", status: 301 };
  expect(matchRedirect(rule, "/old")).toBe("/new");
  expect(matchRedirect(rule, "/old/extra")).toBeNull();
  expect(matchRedirect(rule, "/other")).toBeNull();
});

test("matchRedirect: :name segments substitute into `to`", () => {
  const rule = { from: "/user/:id", to: "/profile/:id", status: 302 };
  expect(matchRedirect(rule, "/user/42")).toBe("/profile/42");
  expect(matchRedirect(rule, "/user")).toBeNull();
  expect(matchRedirect(rule, "/user/42/extra")).toBeNull();
});

test("matchRedirect: a trailing * captures the rest of the path as :splat", () => {
  const rule = { from: "/blog/*", to: "/articles/:splat", status: 301 };
  expect(matchRedirect(rule, "/blog/2024/hello")).toBe("/articles/2024/hello");
  expect(matchRedirect(rule, "/blog/")).toBe("/articles/");
  expect(matchRedirect(rule, "/blog")).toBeNull();
});

test("matchRedirect: the whole path must match, so a trailing slash is significant", () => {
  const add = { from: "/compare", to: "/compare/", status: 308 };
  expect(matchRedirect(add, "/compare")).toBe("/compare/");
  expect(matchRedirect(add, "/compare/")).toBeNull(); // the loop: this used to match again
  const drop = { from: "/compare/", to: "/compare", status: 308 };
  expect(matchRedirect(drop, "/compare/")).toBe("/compare");
  expect(matchRedirect(drop, "/compare")).toBeNull();
  const named = { from: "/user/:id", to: "/profile/:id", status: 302 };
  expect(matchRedirect(named, "/user/42/")).toBeNull();
  expect(matchRedirect(named, "/user/")).toBeNull();
  const splat = { from: "/blog/*", to: "/posts/:splat", status: 301 };
  expect(matchRedirect(splat, "/blog/a/")).toBe("/posts/a/");
});

test("matchRedirect: a name is one or more characters, backtracks around text, and the splat may sit in the middle", () => {
  expect(matchRedirect({ from: "/files/:name.html", to: "/pages/:name", status: 302 }, "/files/about.html")).toBe(
    "/pages/about",
  );
  expect(matchRedirect({ from: "/:a-:b", to: "/x/:b/:a", status: 302 }, "/one-two")).toBe("/x/two/one");
  expect(matchRedirect({ from: "/a/*/c", to: "/x/:splat", status: 302 }, "/a/b/b2/c")).toBe("/x/b/b2");
  expect(matchRedirect({ from: "/a/*/c", to: "/x/:splat", status: 302 }, "/a/c")).toBeNull();
  expect(matchRedirect({ from: "/a:1", to: "/b", status: 302 }, "/a:1")).toBe("/b"); // a colon with no letter is text
});

test("matchRedirect: a rule with a repeated name or two splats never matches, as on Cloudflare", () => {
  expect(matchRedirect({ from: "/:a/:a", to: "/x", status: 302 }, "/p/p")).toBeNull();
  expect(matchRedirect({ from: "/*/*", to: "/x", status: 302 }, "/p/q")).toBeNull();
});

test("findRedirect: a static rule beats a dynamic one above it; within a kind the first rule wins", () => {
  const rules = parseRedirects(
    "/blog/* /dynamic/:splat\n/blog/old /static\n/blog/old /static-2\n/x/:a /first\n/x/:b /second",
  );
  expect(findRedirect(rules, "/blog/old")).toEqual({ rule: rules[1], location: "/static" });
  expect(findRedirect(rules, "/blog/new")).toEqual({ rule: rules[0], location: "/dynamic/new" });
  expect(findRedirect(rules, "/x/1")).toEqual({ rule: rules[3], location: "/first" });
  expect(findRedirect(rules, "/nothing")).toBeNull();
});

test("a trailing-slash rule is one hop against the asset resolver too", () => {
  const rules = parseRedirects("/compare /compare/ 308");
  const files = new Set(["/compare/index.html"]);
  const first = findRedirect(rules, "/compare");
  expect(first?.location).toBe("/compare/");
  expect(findRedirect(rules, first!.location)).toBeNull();
  expect(resolveAssetKey(first!.location, (key) => files.has(key))).toBe("/compare/index.html");
});

test("readAssetRules: empty when neither file exists, parsed when both do", () => {
  const dir = mkdtempSync(join(tmpdir(), "sb-rules-"));
  expect(readAssetRules(dir)).toEqual({ headers: [], redirects: [] });
  writeFileSync(join(dir, "_headers"), "/*\n  X: 1\n");
  writeFileSync(join(dir, "_redirects"), "/a /b\n");
  const rules = readAssetRules(dir);
  expect(rules.headers).toHaveLength(1);
  expect(rules.redirects).toHaveLength(1);
  rmSync(dir, { recursive: true, force: true });
});

test("parseAssetsIgnore: gitignore rules (Astro's _worker.js, a nested dir, negation, anchoring)", () => {
  const ignored = parseAssetsIgnore(
    "# worker output\n_worker.js\n/secret.txt\nprivate/\n*.map\n!keep.map\nsrc/**/draft.html\n",
  );
  expect(ignored("_worker.js", true)).toBe(true);
  expect(ignored("_worker.js/index.js", false)).toBe(false); // the directory is what gets skipped
  expect(ignored("nested/_worker.js", false)).toBe(true);
  expect(ignored("secret.txt", false)).toBe(true);
  expect(ignored("a/secret.txt", false)).toBe(false);
  expect(ignored("private", true)).toBe(true);
  expect(ignored("private", false)).toBe(false);
  expect(ignored("a/b.map", false)).toBe(true);
  expect(ignored("keep.map", false)).toBe(false);
  expect(ignored("src/x/y/draft.html", false)).toBe(true);
  expect(ignored("index.html", false)).toBe(false);
});

test("walkAssets leaves out what .assetsignore names, and the file itself (the Astro worker leak)", () => {
  const dir = mkdtempSync(join(tmpdir(), "sb-assetsignore-"));
  try {
    mkdirSync(join(dir, "_worker.js", "chunks"), { recursive: true });
    writeFileSync(join(dir, "_worker.js", "index.js"), "export default {}");
    writeFileSync(join(dir, "_worker.js", "chunks", "a.js"), "x");
    writeFileSync(join(dir, "index.html"), "<p>hi</p>");
    writeFileSync(join(dir, "app.js.map"), "{}");
    writeFileSync(join(dir, ".assetsignore"), "_worker.js\n*.map\n");
    expect(Object.keys(walkAssets(dir)).sort()).toEqual(["/index.html"]);
    rmSync(join(dir, ".assetsignore"));
    expect(Object.keys(walkAssets(dir)).sort()).toEqual([
      "/_worker.js/chunks/a.js",
      "/_worker.js/index.js",
      "/app.js.map",
      "/index.html",
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
