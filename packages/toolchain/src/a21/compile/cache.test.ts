import { afterAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  admissionCacheLocation,
  compileCacheEntryKey,
  compileCacheFlags,
  readAdmissionCache,
  scanPrograms,
  type ScanRow,
  type ScanSpec,
} from "./scan";

const dirs: string[] = [];
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "a21-cache-test-"));
  dirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function write(path: string, body: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
}

const META = {
  appUnit: "worker.js",
  fnBase: { "worker.js": 0 },
  dbase: { "worker.js": 16 },
  zbase: { "worker.js": 0 },
  fnrecBase: {},
  fnNameOff: [],
  imageEnd: 16,
  staticEnd: 16,
  funcs: [],
  globals: [],
};

interface Fixture {
  dir: string;
  frozen: string;
  cache: string;
  counter: string;
  bun: string;
  generated: string;
}

function fixture(options: { abi?: string; delayMs?: number } = {}): Fixture {
  const dir = scratch();
  const frozen = join(dir, "frozen");
  write(join(frozen, "manifest.json"), JSON.stringify({ abi: options.abi ?? "testgen" }));
  write(join(frozen, "compiler/runtime/index.js"), "// compiler runtime placeholder\n");
  write(join(frozen, "compiler/compiler/render.js"), "// compiler placeholder\n");
  write(join(frozen, "app-0/metadata.json"), JSON.stringify(META));
  write(join(frozen, "app-0/metadata.json.bin"), "");
  write(join(frozen, "app-0/shared-prelude.js"), "// shared prelude\n");
  write(join(frozen, "app-0/anchor-ns.js"), "// anchor ns\n");
  write(join(frozen, "app-0/app.js"), "// app template\n");
  write(
    join(frozen, "app-0/worker.js"),
    'const prelude = "shared prelude";\nif (new URL(request.url).pathname === "/runtime-init") { /* independent-0 */ }\n',
  );
  write(join(frozen, "app-0/c/porf.h"), "/* porf header */\n");
  write(join(frozen, "app-0/c/porf__main.c"), "void p__main__23main(void) {\n\tp_a__23mod_b();\n}\n");
  write(join(frozen, "app-0/c/worker.js.0.c"), "void p_a__23mod_b(void) {\n}\n");
  write(join(frozen, "app-0/c/common.c"), "int common_unit = 1;\n");
  const counter = join(dir, "compiles");
  write(counter, "");
  const bun = join(dir, "fake-bun");
  const sleep = options.delayMs === undefined ? "" : `sleep ${(options.delayMs / 1000).toFixed(3)}\n`;
  write(
    bun,
    [
      "#!/bin/sh",
      `echo x >> "${counter}"`,
      sleep.trim(),
      'app="$(dirname "$SB_DYNAMIC_META")"',
      'if grep -q COMPILE_FAIL "$app/worker.js"; then echo "failed as asked"; exit 7; fi',
      'mkdir -p "$app/c"',
      `cp -R "${join(frozen, "app-0/c")}/." "$app/c/"`,
      `cp "${join(frozen, "app-0/metadata.json")}" "$app/metadata.json"`,
      `cp "${join(frozen, "app-0/metadata.json.bin")}" "$app/metadata.json.bin"`,
      'if grep -q REJECT_ABI "$app/worker.js"; then printf "/* changed */" > "$app/c/porf.h"; fi',
      'echo "compiler ran"',
      "exit 0",
      "",
    ]
      .filter((line) => line !== "")
      .join("\n"),
  );
  chmodSync(bun, 0o755);
  const generated = join(dir, "generated.js");
  write(
    generated,
    "globalThis.__sbCompat = 1;\nexport default {\n  fetch() {\n    return new Response('ok');\n  },\n};\n",
  );
  return { dir, frozen, cache: join(dir, "cache"), counter, bun, generated };
}

function compiles(f: Fixture): number {
  return readFileSync(f.counter, "utf8").split("\n").filter(Boolean).length;
}

async function scan(
  f: Fixture,
  specs: ScanSpec[],
  options: { out?: string; slim?: boolean; useCache?: boolean; cache?: string; frozen?: string } = {},
) {
  const outDir = options.out ?? join(f.dir, `out-${Math.random().toString(36).slice(2)}`);
  return scanPrograms({
    frozen: options.frozen ?? f.frozen,
    specs,
    outDir,
    bun: f.bun,
    jobs: 2,
    slim: options.slim ?? true,
    useCache: options.useCache ?? true,
    cacheRoot: options.cache ?? f.cache,
    failFast: false,
    allowRejected: new Set(),
    timeoutSeconds: 20,
    environment: { PATH: "/usr/bin:/bin", TMPDIR: f.dir },
  });
}

function withoutCached(row: ScanRow): ScanRow {
  const rest = { ...row };
  delete rest.cached;
  delete rest.command;
  return rest;
}

const SPECS: ScanSpec[] = [
  { id: 0, family: "ok-a", body: "return new Response('a');" },
  { id: 1, family: "ok-b", body: "return new Response('b');" },
  { id: 2, family: "reject", body: "/* REJECT_ABI */ return new Response('r');" },
  { id: 3, family: "fail", body: "/* COMPILE_FAIL */ return new Response('f');" },
];

describe("per-program admission cache", () => {
  test("cold scan misses and stores, warm scan hits with identical rows and verdicts", async () => {
    const f = fixture();
    const cold = await scan(f, SPECS, { slim: true });
    expect(cold.rows.map((row) => row.status)).toEqual(["admitted", "admitted", "abi_rejected", "compile_failed"]);
    expect(cold.summary).toMatchObject({ admitted: 2, abiRejected: 1, compileFailed: 1, cached: 0 });
    expect(compiles(f)).toBe(4);

    const warm = await scan(f, SPECS, { slim: true });
    expect(compiles(f)).toBe(4);
    expect(warm.rows.every((row) => row.cached === true)).toBe(true);
    expect(warm.rows.map(withoutCached)).toEqual(cold.rows.map(withoutCached));
    expect(warm.summary).toMatchObject({ admitted: 2, abiRejected: 1, compileFailed: 1, cached: 4 });
    expect(warm.summary.status).toBe(cold.summary.status);

    const location = admissionCacheLocation(f.cache, f.frozen);
    expect(warm.summary.cacheKey).toBe(location.cacheKey);
    const entries = readdirSync(location.dir).filter((name) => !name.startsWith("."));
    expect(entries.length).toBe(4);
  });

  test("a warm non-slim scan hits thinned entries and materializes full trees for packing", async () => {
    const f = fixture();
    await scan(f, SPECS, { slim: true });
    const outDir = join(f.dir, "warm-nonslim");
    const warm = await scan(f, SPECS, { slim: false, out: outDir });
    expect(compiles(f)).toBe(4);
    expect(warm.rows.every((row) => row.cached === true)).toBe(true);
    expect(warm.summary.admitted).toBe(2);
    for (const id of [0, 1]) {
      const app = join(outDir, `app-${id}`);
      expect(existsSync(join(app, "metadata.json.bin"))).toBe(true);
      expect(existsSync(join(app, "metadata.json.bin.gz"))).toBe(false);
      expect(existsSync(join(app, "c/porf__main.c"))).toBe(true);
      expect(existsSync(join(app, "c/porf__main.c.gz"))).toBe(false);
      expect(existsSync(join(app, "shared-prelude.js"))).toBe(true);
      expect(existsSync(join(app, "anchor-ns.js"))).toBe(true);
      expect(existsSync(join(app, "c/common.c"))).toBe(true);
      expect(readFileSync(join(app, "c/porf__main.c"), "utf8")).toContain("p__main__23main");
      expect(readFileSync(join(app, "c/worker.js.0.c"), "utf8")).toContain("p_a__23mod_b");
    }
    const log = join(outDir, "results.json");
    const rows = JSON.parse(readFileSync(log, "utf8")).results;
    expect(rows.every((row: { cached?: boolean }) => row.cached === true)).toBe(true);
  });

  test("flags are part of the key: the same source with different allow-intrinsics flags does not cross-hit", async () => {
    const f = fixture();
    const base = { id: 0, family: "g", generated: f.generated };
    const withFlag = await scan(f, [{ ...base, firstParty: true }]);
    expect(withFlag.rows[0]!.status).toBe("admitted");
    expect(compiles(f)).toBe(1);
    const withFlagWarm = await scan(f, [{ ...base, firstParty: true }]);
    expect(withFlagWarm.rows[0]!.cached).toBe(true);
    expect(compiles(f)).toBe(1);

    const withoutFlag = await scan(f, [base]);
    expect(withoutFlag.rows[0]!.status).toBe("admitted");
    expect(withoutFlag.rows[0]!.cached).toBeUndefined();
    expect(compiles(f)).toBe(2);
    const withoutFlagWarm = await scan(f, [base]);
    expect(withoutFlagWarm.rows[0]!.cached).toBe(true);
    expect(compiles(f)).toBe(2);

    const source = withFlag.rows[0]!.sourceSha256!;
    expect(source).toBe(withoutFlag.rows[0]!.sourceSha256!);
    const sourceFlags = compileCacheFlags(true, Bun.version);
    const otherFlags = compileCacheFlags(false, Bun.version);
    const location = admissionCacheLocation(f.cache, f.frozen);
    expect(compileCacheEntryKey(location.generationKey, source, sourceFlags)).not.toBe(
      compileCacheEntryKey(location.generationKey, source, otherFlags),
    );
    expect(compileCacheEntryKey(location.generationKey, source, sourceFlags)).not.toBe(
      compileCacheEntryKey(location.generationKey, source, compileCacheFlags(true, "0.0.0-other")),
    );
    expect(readAdmissionCache({ location, sourceSha256: source, flags: sourceFlags })).toBeDefined();
    expect(readAdmissionCache({ location, sourceSha256: source, flags: otherFlags })).toBeDefined();
    expect(
      readAdmissionCache({ location, sourceSha256: source, flags: compileCacheFlags(true, "0.0.0-other") }),
    ).toBeUndefined();
  });

  test("generation identity isolates entries and copied foreign entries are misses, never poison", async () => {
    const f = fixture();
    const a = await scan(f, [SPECS[0]!]);
    expect(a.summary.admitted).toBe(1);
    const other = fixture({ abi: "othergen" });
    const locationA = admissionCacheLocation(f.cache, f.frozen);
    const locationB = admissionCacheLocation(f.cache, other.frozen);
    expect(locationA.cacheKey).not.toBe(locationB.cacheKey);
    const source = a.rows[0]!.sourceSha256!;
    cpSync(join(locationA.dir, source), join(locationB.dir, source), { recursive: true });
    expect(
      readAdmissionCache({ location: locationB, sourceSha256: source, flags: compileCacheFlags(true) }),
    ).toBeUndefined();
    const b = await scan(f, [SPECS[0]!], { frozen: other.frozen });
    expect(b.rows[0]!.status).toBe("admitted");
    expect(b.rows[0]!.cached).toBeUndefined();
    expect(compiles(f)).toBe(2);
    const bWarm = await scan(f, [SPECS[0]!], { frozen: other.frozen });
    expect(bWarm.rows[0]!.cached).toBe(true);
    expect(compiles(f)).toBe(2);
    expect(bWarm.rows[0]!.sourceSha256).toBe(source);
  });

  test("tampered or corrupt entries are rejected and repaired on the next scan", async () => {
    const f = fixture();
    const cold = await scan(f, [SPECS[0]!]);
    const source = cold.rows[0]!.sourceSha256!;
    const location = admissionCacheLocation(f.cache, f.frozen);
    const entry = join(location.dir, source);
    expect(existsSync(join(entry, "entry.json"))).toBe(true);

    const rowText = readFileSync(join(entry, "row.json"), "utf8");
    writeFileSync(join(entry, "row.json"), rowText.replace('"admitted"', '"abi_rejected"'));
    const afterRowTamper = await scan(f, [SPECS[0]!]);
    expect(afterRowTamper.rows[0]!.status).toBe("admitted");
    expect(afterRowTamper.rows[0]!.cached).toBeUndefined();
    expect(compiles(f)).toBe(2);
    expect((await scan(f, [SPECS[0]!])).rows[0]!.cached).toBe(true);
    expect(compiles(f)).toBe(2);

    writeFileSync(join(entry, "app/c/worker.js.0.c"), "void p_a__23mod_b(void) { /* tampered */ }\n");
    const afterAppTamper = await scan(f, [SPECS[0]!], { slim: false });
    expect(afterAppTamper.rows[0]!.status).toBe("admitted");
    expect(afterAppTamper.rows[0]!.cached).toBeUndefined();
    expect(compiles(f)).toBe(3);
    expect(readFileSync(join(entry, "app/c/worker.js.0.c"), "utf8")).toBe(
      readFileSync(join(f.frozen, "app-0/c/worker.js.0.c"), "utf8"),
    );
    expect(existsSync(join(entry, "app/metadata.json.bin.gz"))).toBe(true);
    expect((await scan(f, [SPECS[0]!], { slim: false })).rows[0]!.cached).toBe(true);
    expect(compiles(f)).toBe(3);

    writeFileSync(join(entry, "entry.json"), "{ not json");
    const afterManifestCorruption = await scan(f, [SPECS[0]!]);
    expect(afterManifestCorruption.rows[0]!.status).toBe("admitted");
    expect(afterManifestCorruption.rows[0]!.cached).toBeUndefined();
    expect(compiles(f)).toBe(4);
    expect((await scan(f, [SPECS[0]!])).rows[0]!.cached).toBe(true);
    expect(compiles(f)).toBe(4);
  });

  test("a legacy entry without a manifest is ignored and replaced", async () => {
    const f = fixture();
    const cold = await scan(f, [SPECS[0]!]);
    const source = cold.rows[0]!.sourceSha256!;
    const location = admissionCacheLocation(f.cache, f.frozen);
    const entry = join(location.dir, source);
    rmSync(join(entry, "entry.json"));
    const legacy = await scan(f, [SPECS[0]!]);
    expect(legacy.rows[0]!.cached).toBeUndefined();
    expect(legacy.rows[0]!.status).toBe("admitted");
    expect(compiles(f)).toBe(2);
    expect((await scan(f, [SPECS[0]!])).rows[0]!.cached).toBe(true);
  });

  test("a copied cache root works on another worker path (portable seed)", async () => {
    const f = fixture();
    const cold = await scan(f, SPECS, { slim: true });
    expect(compiles(f)).toBe(4);
    const otherRoot = join(f.dir, "cache-on-worker-2");
    mkdirSync(otherRoot, { recursive: true });
    cpSync(join(f.cache, "admission"), join(otherRoot, "admission"), { recursive: true });
    const locationA = admissionCacheLocation(f.cache, f.frozen);
    const locationB = admissionCacheLocation(otherRoot, f.frozen);
    expect(locationB.dir).not.toBe(locationA.dir);
    const seeded = await scan(f, SPECS, { slim: false, cache: otherRoot });
    expect(compiles(f)).toBe(4);
    expect(seeded.rows.every((row) => row.cached === true)).toBe(true);
    expect(seeded.rows.map(withoutCached)).toEqual(cold.rows.map(withoutCached));
    expect(seeded.summary).toMatchObject({ admitted: 2, abiRejected: 1, compileFailed: 1, cached: 4 });
  });

  test("concurrent writers publish one complete, consistent entry", async () => {
    const f = fixture();
    const location = admissionCacheLocation(f.cache, f.frozen);
    const flags = compileCacheFlags(true);
    const source = "a".repeat(64);
    const workers = 4;
    const apps: string[] = [];
    for (let variant = 0; variant < workers; variant++) {
      const app = join(f.dir, `variant-app-${variant}`);
      write(join(app, "metadata.json"), JSON.stringify({ variant }));
      write(join(app, "metadata.json.bin"), "");
      write(join(app, "c/porf.h"), "/* porf */\n");
      write(join(app, "c/porf__main.c"), "void p__main__23main(void) {\n\tp_a__23mod_b();\n}\n");
      write(join(app, "c/worker.js.0.c"), `/* variant ${variant} */\n`);
      write(join(app, "c/common.c"), "/* common */\n");
      apps.push(app);
    }
    const script = join(f.dir, "writer.ts");
    write(
      script,
      [
        `import { admissionCacheLocation, compileCacheFlags, writeAdmissionCache } from ${JSON.stringify(join(import.meta.dir, "scan.ts"))};`,
        `const variant = Number(process.argv[2]);`,
        `const location = admissionCacheLocation(${JSON.stringify(f.cache)}, ${JSON.stringify(f.frozen)});`,
        `const sourceSha256 = ${JSON.stringify(source)};`,
        `const app = ${JSON.stringify(apps[0]!.replace(/-0$/, "-"))} + String(variant);`,
        `const row = { id: variant, family: "t", sourceSha256, status: "admitted", changed: [], commonFunctionCount: 0, compileMs: 1000 + variant };`,
        `await writeAdmissionCache({ location, sourceSha256, flags: compileCacheFlags(true), row, app, appIsThinned: false });`,
        "",
      ].join("\n"),
    );
    const children = Array.from({ length: workers }, (_, variant) =>
      Bun.spawn([process.execPath, script, String(variant)], { stdout: "pipe", stderr: "pipe" }),
    );
    const exits = await Promise.all(children.map((child) => child.exited));
    expect(exits).toEqual([0, 0, 0, 0]);
    expect(readdirSync(location.dir).filter((name) => name.startsWith("."))).toEqual([]);
    const hit = readAdmissionCache({ location, sourceSha256: source, flags });
    expect(hit).toBeDefined();
    const winner = Number(readFileSync(join(hit!.entryDir, "app/metadata.json"), "utf8").match(/"variant":(\d+)/)?.[1]);
    expect(hit!.row.compileMs).toBe(1000 + winner);
    expect(readFileSync(join(hit!.entryDir, "app/c/worker.js.0.c"), "utf8")).toBe(`/* variant ${winner} */\n`);
    const target = join(f.dir, "materialized");
    hit!.materialize(target, true);
    expect(readFileSync(join(target, "metadata.json.bin"), "utf8")).toBe("");
    expect(readFileSync(join(target, "c/porf__main.c"), "utf8")).toContain("p__main__23main");
    expect(flags.bunVersion).toBe(Bun.version);
  });

  test("concurrent scan processes all succeed and agree on one cache entry", async () => {
    const f = fixture({ delayMs: 250 });
    const script = join(f.dir, "scanner.ts");
    write(
      script,
      [
        `import { scanPrograms } from ${JSON.stringify(join(import.meta.dir, "scan.ts"))};`,
        `const n = process.argv[2];`,
        `const result = await scanPrograms({`,
        `  frozen: ${JSON.stringify(f.frozen)}, specs: [{ id: 0, family: "ok", body: "return new Response('c');" }],`,
        `  outDir: ${JSON.stringify(join(f.dir, "out-"))} + n, bun: ${JSON.stringify(f.bun)}, jobs: 1, slim: true, useCache: true,`,
        `  cacheRoot: ${JSON.stringify(f.cache)}, failFast: false, allowRejected: new Set(), timeoutSeconds: 20,`,
        `  environment: { PATH: "/usr/bin:/bin", TMPDIR: ${JSON.stringify(f.dir)} },`,
        `});`,
        `console.log(JSON.stringify(result.summary));`,
        "",
      ].join("\n"),
    );
    const children = ["a", "b", "c"].map((name) =>
      Bun.spawn([process.execPath, script, name], { stdout: "pipe", stderr: "pipe" }),
    );
    const results = await Promise.all(
      children.map(async (child) => {
        const code = await child.exited;
        const out = await new Response(child.stdout).text();
        return {
          code,
          summary: out.trim() ? JSON.parse(out.trim().split("\n").pop()!) : undefined,
          err: await new Response(child.stderr).text(),
        };
      }),
    );
    for (const result of results) {
      expect(result.code).toBe(0);
      expect(result.summary.status).toBe("completed");
      expect(result.summary.admitted).toBe(1);
    }
    const location = admissionCacheLocation(f.cache, f.frozen);
    expect(readdirSync(location.dir).filter((name) => name.startsWith("."))).toEqual([]);
    const compiled = compiles(f);
    const warm = await scan(f, [{ id: 0, family: "ok", body: "return new Response('c');" }]);
    expect(warm.rows[0]!.cached).toBe(true);
    expect(warm.rows[0]!.status).toBe("admitted");
    expect(compiles(f)).toBe(compiled);
  });
});
