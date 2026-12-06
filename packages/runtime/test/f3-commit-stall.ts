import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Storage S12d, F3 (review 095): measurement tool, not a test. Does the per-commit page-cache drop (sb_ltx_drop_commit) stall writers or neighbours? Writer and idle
// processes run the embedded transport's own C (variants: off = no drops, S12b; drop = S12c) and report insert/request latency, drop-call time and /proc pressure.
// SB_TEST_SQLITE_DIR=DIR (sqlite3.h, sqlite3.o) bun test/f3-commit-stall.ts WORKDIR OUT.json [--variants off,drop] [--writers 1,4] [--idle 4] [--rows N] [--requests N] [--group 0|1]
const [work, out, ...rest] = process.argv.slice(2);
assert(work && out, "usage: f3-commit-stall.ts WORKDIR OUT.json [options]");
const opt = (k: string, d: string) => (rest.includes(k) ? rest[rest.indexOf(k) + 1]! : d);
const variants = opt("--variants", "off,drop").split(",");
const writerCounts = opt("--writers", "1,4").split(",").map(Number);
const idleCount = Number(opt("--idle", "4"));
const rows = Number(opt("--rows", "1000"));
const requests = Number(opt("--requests", "20"));
const idleMs = Number(opt("--idle-ms", "20"));
const repeats = Number(opt("--repeats", "3"));
const groupCommit = opt("--group", "1");
const sqliteDir = process.env.SB_TEST_SQLITE_DIR;
assert(sqliteDir, "SB_TEST_SQLITE_DIR is required");

const transport = await readFile(new URL("../src/transport-embedded.js", import.meta.url), "utf8");
const ltxStart = transport.indexOf("// BEGIN LTX NATIVE"),
  ltxEnd = transport.indexOf("// END LTX NATIVE", ltxStart);
const tableStart = transport.indexOf("// BEGIN DB TABLE NATIVE"),
  tableEnd = transport.indexOf("// END DB TABLE NATIVE", tableStart);
assert(ltxStart > 0 && ltxEnd > ltxStart && tableStart > ltxEnd && tableEnd > tableStart);
const FADVISE = "posix_fadvise(fd, 0, 0, POSIX_FADV_DONTNEED);";
assert(transport.includes(FADVISE), "sb_ltx_drop_cache changed: update this tool");

function variantSource(variant: string): string {
  let ltx = transport.slice(ltxStart, ltxEnd);
  const call =
    variant === "off"
      ? "(void)fd;"
      : // timed: the cost of the call itself, which is where a host-wide drain would show
        "{ struct timespec a, b; clock_gettime(CLOCK_MONOTONIC, &a); " +
        FADVISE +
        " clock_gettime(CLOCK_MONOTONIC, &b); long long us = (b.tv_sec - a.tv_sec) * 1000000LL + (b.tv_nsec - a.tv_nsec) / 1000; f3_drops++; f3_drop_us += us; if (us > f3_drop_max) f3_drop_max = us; if (us > 1000) f3_drop_slow++; }";
  ltx = ltx.replace(FADVISE, call);
  ltx = `static long long f3_drops, f3_drop_us, f3_drop_max, f3_drop_slow;\n` + ltx;
  return `
#define _GNU_SOURCE
#include <sqlite3.h>
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <strings.h>
#include <unistd.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <time.h>
#include <errno.h>
#include <signal.h>
#define SB_MAX_DB 64
static sqlite3* sb_dbs[SB_MAX_DB];
static char sb_db_names[SB_MAX_DB][256];
static int sb_db_count = 0;
${ltx}
${transport.slice(tableStart, tableEnd)}
static long long now_us(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return (long long)t.tv_sec * 1000000LL + t.tv_nsec / 1000; }
static int cmp(const void* a, const void* b) { long long x = *(const long long*)a, y = *(const long long*)b; return x < y ? -1 : x > y; }
// argv: ROOT ROLE(writer|idle) ROWS REQUESTS IDLE_MS STOPFILE. A writer does REQUESTS requests of ROWS inserts; an idle one inserts every IDLE_MS until STOPFILE exists.
// Prints one JSON line: the latency (us) percentiles of every insert, the drop statistics, the wall time.
int main(int argc, char** argv) {
  const char* root = argv[1];
  int writer = !strcmp(argv[2], "writer");
  long rows = atol(argv[3]), requests = atol(argv[4]), idle_ms = atol(argv[5]);
  const char* stop = argv[6];
  int group = getenv("SB_LTX_GROUP") && getenv("SB_LTX_GROUP")[0] == '1';
  char path[800];
  snprintf(path, sizeof path, "%s/data/d1/App.sqlite", root);
  sb_ltx_compat = 1;
  int idx = sb_db_for(path);
  if (idx < 0) { fprintf(stderr, "cannot open\\n"); return 2; }
  if (sqlite3_exec(sb_dbs[idx], "CREATE TABLE IF NOT EXISTS t(id INTEGER PRIMARY KEY, v BLOB)", 0, 0, 0) || sb_ltx_after(idx)) { fprintf(stderr, "create failed\\n"); return 2; }
  long total = writer ? rows * requests : 400000;
  long long* lat = malloc(sizeof(long long) * (size_t)total);
  long n = 0;
  long long* rl = malloc(sizeof(long long) * (size_t)(requests + 1));
  long rn = 0;
  long long t0 = now_us();
  for (long r = 0; writer ? r < requests : (access(stop, F_OK) != 0 && n < total); r++) {
    long long rs = now_us();
    if (writer && group) sb_ltx_group('d');
    for (long i = 0; i < (writer ? rows : 1); i++) {
      long long a = now_us();
      int rc = sqlite3_exec(sb_dbs[idx], "INSERT INTO t(v) VALUES(randomblob(100))", 0, 0, 0);
      if (sb_ltx_after(idx)) rc = 10;
      long long b = now_us();
      if (rc) { fprintf(stderr, "insert failed %d\\n", rc); return 2; }
      lat[n++] = b - a;
      if (!writer) usleep((useconds_t)idle_ms * 1000);
    }
    if (writer && group) { sb_ltx_group('f'); sb_ltx_group('n'); }
    if (writer) rl[rn++] = now_us() - rs;
  }
  long long wall = now_us() - t0;
  qsort(lat, (size_t)n, sizeof(long long), cmp);
  if (rn) qsort(rl, (size_t)rn, sizeof(long long), cmp); else rl[0] = 0;
  long long rp50 = rl[rn / 2], rp99 = rl[rn ? (long)(rn * 0.99) : 0], rmax = rl[rn ? rn - 1 : 0];
  printf("{\\"role\\":\\"%s\\",\\"n\\":%ld,\\"wallUs\\":%lld,\\"p50\\":%lld,\\"p99\\":%lld,\\"p999\\":%lld,\\"max\\":%lld,\\"reqP50\\":%lld,\\"reqP99\\":%lld,\\"reqMax\\":%lld,\\"drops\\":%lld,\\"dropUs\\":%lld,\\"dropMaxUs\\":%lld,\\"dropSlow\\":%lld}\\n",
         argv[2], n, wall, lat[n / 2], lat[(long)(n * 0.99)], lat[(long)(n * 0.999)], lat[n - 1], rp50, rp99, rmax, f3_drops, f3_drop_us, f3_drop_max, f3_drop_slow);
  return 0;
}
`;
}

await mkdir(work, { recursive: true });
const binaries: Record<string, string> = {};
for (const v of variants) {
  const c = join(work, `driver-${v}.c`);
  await writeFile(c, variantSource(v));
  const bin = join(work, `driver-${v}`);
  const r = Bun.spawnSync([
    "cc",
    "-O2",
    `-I${sqliteDir}`,
    c,
    join(sqliteDir, "sqlite3.o"),
    "-lm",
    "-ldl",
    "-lpthread",
    "-o",
    bin,
  ]);
  assert.equal(r.exitCode, 0, r.stderr.toString());
  binaries[v] = bin;
}

const read = async (p: string) => readFile(p, "utf8").catch(() => "");
const psi = async () =>
  Object.fromEntries(
    (await read("/proc/pressure/io"))
      .trim()
      .split("\n")
      .map((l) => [l.split(" ")[0], Number(/total=(\d+)/.exec(l)![1])]),
  );
const vm = async () =>
  Object.fromEntries(
    (await read("/proc/vmstat"))
      .trim()
      .split("\n")
      .map((l) => l.split(" "))
      .filter(([k]) =>
        /^(nr_dirty|nr_writeback|pgpgout|pswpout|nr_file_pages|workingset_refault_file|pgscan_direct|allocstall_normal)$/.test(
          k!,
        ),
      )
      .map(([k, v]) => [k, Number(v)]),
  );
const procStat = async () => Number((await read("/proc/stat")).split("\n")[0]!.split(/\s+/)[5]); // iowait ticks
const pct = (xs: number[], q: number) =>
  xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * q))]! : 0;
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

type Child = {
  role: string;
  reqP50: number;
  reqP99: number;
  reqMax: number;
  n: number;
  wallUs: number;
  p50: number;
  p99: number;
  p999: number;
  max: number;
  drops: number;
  dropUs: number;
  dropMaxUs: number;
  dropSlow: number;
};
const rowsOut: object[] = [];
const order: [string, number, number][] = [];
for (let r = 0; r < repeats; r++) for (const w of writerCounts) for (const v of variants) order.push([v, w, r]);
// the variants alternate within a repeat, so drift on the machine (page cache, other tenants) lands on both
for (const [variant, writers, repeat] of order) {
  const dir = await mkdtemp(join(work, "trial-"));
  const procs: { role: string; p: ReturnType<typeof Bun.spawn> }[] = [];
  const roles: string[] = [...Array<string>(writers).fill("writer"), ...Array<string>(idleCount).fill("idle")];
  const before = { psi: await psi(), vm: await vm(), iowait: await procStat() };
  const t = performance.now();
  const stopFile = join(dir, "stop");
  for (let i = 0; i < roles.length; i++) {
    const root = join(dir, `app-${i}`);
    await mkdir(join(root, "spool"), { recursive: true });
    await mkdir(join(root, "data/d1"), { recursive: true });
    procs.push({
      role: roles[i]!,
      p: Bun.spawn([binaries[variant]!, root, roles[i]!, String(rows), String(requests), String(idleMs), stopFile], {
        env: {
          PATH: process.env.PATH ?? "",
          SB_LTX_ROOT: join(root, "spool"),
          SB_DATA_DIR: join(root, "data"),
          SB_LTX_ENABLE: "1",
          SB_LTX_SCOPE: "d1",
          SB_OWNER_LOCK: "1",
          SB_LTX_GROUP: groupCommit,
        },
        stdout: "pipe",
        stderr: "pipe",
      }),
    });
  }
  const results: Child[] = [];
  const done = async ({ p }: (typeof procs)[number]) => {
    // SAFETY: the drivers are spawned with stdout and stderr "pipe", so both are streams.
    const text = await new Response(p.stdout as ReadableStream).text();
    const code = await p.exited;
    // SAFETY: as above.
    const errors = code === 0 ? "" : await new Response(p.stderr as ReadableStream).text();
    if (code !== 0) throw new Error(`driver exited ${code}: ${errors}`);
    // SAFETY: the driver prints one JSON line of the Child shape.
    return JSON.parse(text) as Child;
  };
  // the idle neighbours run until every writer has finished
  const writerRuns = procs.filter((x) => x.role === "writer").map(done);
  const idleRuns = procs.filter((x) => x.role === "idle").map(done);
  results.push(...(await Promise.all(writerRuns)));
  await writeFile(stopFile, "");
  results.push(...(await Promise.all(idleRuns)));
  const wall = (performance.now() - t) / 1000;
  const after = { psi: await psi(), vm: await vm(), iowait: await procStat() };
  const group = (role: string) => results.filter((c) => c.role === role);
  const lat = (role: string) => {
    const g = group(role);
    return {
      procs: g.length,
      n: sum(g.map((c) => c.n)),
      p50us: pct(
        g.map((c) => c.p50),
        0.5,
      ),
      p99us: Math.max(0, ...g.map((c) => c.p99)),
      p999us: Math.max(0, ...g.map((c) => c.p999)),
      maxUs: Math.max(0, ...g.map((c) => c.max)),
    };
  };
  const wr = group("writer");
  const row = {
    variant,
    writers,
    idle: idleCount,
    repeat,
    wallS: wall,
    group,
    writer: {
      ...lat("writer"),
      requestP50us: pct(
        wr.map((c) => c.reqP50),
        0.5,
      ),
      requestP99us: Math.max(0, ...wr.map((c) => c.reqP99)),
      requestMaxUs: Math.max(0, ...wr.map((c) => c.reqMax)),
      commitsPerSecPerProc: sum(wr.map((c) => c.n)) / writers / (Math.max(...wr.map((c) => c.wallUs)) / 1e6),
    },
    neighbour: lat("idle"),
    drop: {
      calls: sum(results.map((c) => c.drops)),
      totalMs: sum(results.map((c) => c.dropUs)) / 1000,
      maxUs: Math.max(0, ...results.map((c) => c.dropMaxUs)),
      over1ms: sum(results.map((c) => c.dropSlow)),
    },
    ioPressureDeltaUs: { some: after.psi.some! - before.psi.some!, full: after.psi.full! - before.psi.full! },
    iowaitTicksDelta: after.iowait - before.iowait,
    vmDelta: Object.fromEntries(Object.keys(after.vm).map((k) => [k, after.vm[k]! - before.vm[k]!])),
  };
  rowsOut.push(row);
  console.log(JSON.stringify(row));
  await rm(dir, { recursive: true, force: true });
  await writeFile(
    out,
    JSON.stringify(
      {
        host: (await read("/proc/version")).trim(),
        nproc: navigator.hardwareConcurrency,
        rows,
        requests,
        idleMs,
        runs: rowsOut,
      },
      null,
      2,
    ),
  );
}
