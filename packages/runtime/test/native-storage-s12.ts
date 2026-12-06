import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { restore } from "./ltx-restore.ts";

// Storage S12 (design 059): the baseline pass on the embedded transport's exact inline C. With SB_LTX_BASELINE=1 every existing database is snapshotted before
// the first captured open; the marker DATA/.capture-baseline is the runtime's (no host) or the host's, behind the position (SB_TEST_SQLITE_DIR=DIR: host SQLite).
const transport = await readFile(new URL("../src/transport-embedded.js", import.meta.url), "utf8");
const ltxStart = transport.indexOf("// BEGIN LTX NATIVE"),
  ltxEnd = transport.indexOf("// END LTX NATIVE", ltxStart);
const tableStart = transport.indexOf("// BEGIN DB TABLE NATIVE"),
  tableEnd = transport.indexOf("// END DB TABLE NATIVE", tableStart);
assert(ltxStart > 0 && ltxEnd > ltxStart && tableStart > ltxEnd && tableEnd > tableStart);
const work = await mkdtemp(join(tmpdir(), "sb-native-s12-"));
const source = `
#include <sqlite3.h>
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <strings.h>
#include <unistd.h>
#include <fcntl.h>
#include <dirent.h>
#include <sys/stat.h>
#include <time.h>
#include <errno.h>
#define SB_MAX_DB 64
// A listing that fails part way: TEST_READDIR_FAIL=N makes the Nth readdir call return NULL with errno EIO.
static int test_readdir_calls;
static struct dirent* test_readdir(DIR* d) {
  const char* n = getenv("TEST_READDIR_FAIL");
  if (n && ++test_readdir_calls == atoi(n)) { errno = EIO; return 0; }
  return readdir(d);
}
#define readdir test_readdir
static sqlite3* sb_dbs[SB_MAX_DB];
static char sb_db_names[SB_MAX_DB][256];
static int sb_db_count = 0;
${transport.slice(ltxStart, ltxEnd)}
${transport.slice(tableStart, tableEnd)}
static char root[512];
static int hooked;
static int test_hook(const char* text, size_t length) { fprintf(stderr, "NOTE %.*s\\n", (int)length, text); return 1; }
static int path_of(char* out, const char* kind, const char* name) {
  if (!strcmp(kind, "d1")) return snprintf(out, 700, "%s/data/d1/%s.sqlite", root, name);
  if (!strcmp(kind, "store")) return snprintf(out, 700, "%s/data/store.sqlite", root);
  if (!strcmp(kind, "do")) return snprintf(out, 700, "%s/data/do-sql/%s.sqlite", root, name);
  return snprintf(out, 700, "%s/data/volatile.sqlite", root);
}
int main(int argc, char** argv) {
  snprintf(root, sizeof root, "%s", argv[1]);
  sb_ltx_compat = 1;
  for (int i = 2; i < argc; i++) {
    if (!strcmp(argv[i], "hook")) sb_baseline_hook = test_hook;
    if (!strcmp(argv[i], "gate")) sb_gate_op("e");
  }
  char *line = 0; size_t cap = 0;
  setvbuf(stdout, 0, _IOLBF, 0);
  puts("ready");
  while (getline(&line, &cap, stdin) > 0) {
    line[strcspn(line, "\\n")] = 0;
    char cmd[16] = "", kind[8] = "", name[200] = "", p[800];
    int n = 0;
    sscanf(line, "%15s %7s %199s%n", cmd, kind, name, &n);
    const char* rest = line + n; if (*rest == ' ') rest++;
    if (!strcmp(cmd, "quit")) break;
    if (!strcmp(cmd, "hold")) { printf("%llu\\n", (unsigned long long)sb_commit_hold); continue; }
    if (!strcmp(cmd, "seq")) { printf("%llu\\n", (unsigned long long)sb_commit_seq); continue; }
    if (!strcmp(cmd, "cpu")) { printf("%lld\\n", sb_cpu_ms()); continue; }
    if (!strcmp(cmd, "req")) { sb_request_begin(); puts("0"); continue; }
    if (!strcmp(cmd, "burn")) { long long until = sb_cpu_ms() + atoll(kind); volatile unsigned long x = 0; while (sb_cpu_ms() < until) x++; puts("0"); continue; }
    if (!strcmp(cmd, "state")) { printf("%d %d\\n", sb_baseline_state, sb_baseline_v1); continue; }
    path_of(p, kind, name);
    if (!strcmp(cmd, "open")) { printf("%d\\n", sb_db_for(p)); continue; }
    if (!strcmp(cmd, "close")) { printf("%d\\n", sb_db_close_path(p)); continue; }
    if (!strcmp(cmd, "sql")) {
      int idx = sb_db_for(p);
      if (idx < 0) { printf("-1 cannot open\\n"); continue; }
      char* err = 0;
      int rc = sb_ltx_states[idx].failed ? 10 : sqlite3_exec(sb_dbs[idx], rest, 0, 0, &err);
      if (sb_ltx_after(idx)) rc = 10;
      printf("%d %s\\n", rc, err ? err : "ok");
      sqlite3_free(err);
      continue;
    }
    printf("?\\n");
  }
  return 0;
}
`;
await writeFile(join(work, "driver.c"), source);
const binary = join(work, "driver");
const amalgamation = process.env.SB_TEST_SQLITE_DIR;
const compile = Bun.spawnSync(
  amalgamation
    ? [
        "cc",
        "-O2",
        `-I${amalgamation}`,
        join(work, "driver.c"),
        join(amalgamation, "sqlite3.o"),
        "-lm",
        "-ldl",
        "-lpthread",
        "-o",
        binary,
      ]
    : ["cc", "-O1", join(work, "driver.c"), "-lsqlite3", "-o", binary],
);
assert.equal(compile.exitCode, 0, compile.stderr.toString());

type Driver = { send(line: string): Promise<string>; quit(): Promise<string>; pid: number };
async function spawn(dir: string, args: string[] = [], env: Record<string, string> = {}): Promise<Driver> {
  const child = Bun.spawn([binary, dir, ...args], {
    env: {
      PATH: process.env.PATH ?? "",
      SB_LTX_ROOT: join(dir, "spool"),
      SB_DATA_DIR: join(dir, "data"),
      SB_LTX_ENABLE: "1",
      SB_LTX_SCOPE: "d1,store,do-sql",
      SB_OWNER_LOCK: "1",
      SB_LTX_BASELINE: "1",
      ...env,
    },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const reader = child.stdout.getReader();
  let buffer = "";
  async function line(): Promise<string> {
    while (!buffer.includes("\n")) {
      const r = await reader.read();
      if (r.done) throw new Error("driver exited: " + (await new Response(child.stderr).text()));
      buffer += new TextDecoder().decode(r.value);
    }
    const i = buffer.indexOf("\n");
    const out = buffer.slice(0, i);
    buffer = buffer.slice(i + 1);
    return out;
  }
  assert.equal(await line(), "ready");
  return {
    pid: child.pid,
    async send(text: string) {
      child.stdin.write(text + "\n");
      child.stdin.flush();
      return line();
    },
    async quit() {
      child.stdin.write("quit\n");
      child.stdin.end();
      await child.exited;
      return await new Response(child.stderr).text();
    },
  };
}
const HEX = "0123456789abcdef".repeat(4);
async function fresh(): Promise<string> {
  const dir = await mkdtemp(join(work, "run-"));
  await mkdir(join(dir, "spool"), { recursive: true });
  await mkdir(join(dir, "data/d1"), { recursive: true });
  await mkdir(join(dir, `data/do-sql/Room`), { recursive: true });
  return dir;
}
// Databases that predate capture: a D1 database, the KV store, a Durable Object's SQL, and the volatile one, which is never captured.
function seedExisting(dir: string) {
  const make = (path: string, table: string, n: number) => {
    const db = new Database(path, { create: true });
    db.exec("PRAGMA journal_mode=WAL");
    db.exec(`CREATE TABLE ${table}(id INTEGER PRIMARY KEY, v TEXT)`);
    for (let i = 0; i < n; i++) db.exec(`INSERT INTO ${table}(v) VALUES('${table}-${i}')`);
    db.close();
  };
  make(join(dir, "data/d1/Old.sqlite"), "t", 40);
  make(join(dir, "data/d1/Dormant.sqlite"), "t", 7);
  make(join(dir, "data/store.sqlite"), "kv", 11);
  make(join(dir, `data/do-sql/Room/${HEX}.sqlite`), "o", 23);
  make(join(dir, "data/volatile.sqlite"), "rl", 3);
}
async function exists(path: string) {
  return stat(path).then(
    () => true,
    () => false,
  );
}
async function epochOf(spool: string) {
  const text = await readFile(join(spool, "position"), "utf8");
  return text.split("\n")[1];
}
async function assertSnapshot(spool: string, db: string, label: string) {
  const out = join(work, "restored-" + Math.random().toString(36).slice(2));
  await restore(join(spool, await epochOf(spool)), out);
  const a = new Uint8Array(await readFile(out)),
    b = new Uint8Array(await readFile(db));
  assert.equal(a.length, b.length, label + ": size");
  assert(Buffer.compare(a, b) === 0, label + ": the spool's base image differs from the database");
  await rm(out);
}
const marker = (dir: string) => join(dir, "data/.capture-baseline");

// S12_MEASURE=MIB[,MIB...] (and S12_PAGE_SIZES=4096,512): CPU of one base image per MiB on this machine, for SB_BASELINE_US_PER_MIB. Not a test.
if (process.env.S12_MEASURE) {
  const pageSizes = (process.env.S12_PAGE_SIZES ?? "4096").split(",").map(Number);
  for (const pageSize of pageSizes)
    for (const mib of process.env.S12_MEASURE.split(",").map(Number)) {
      const rows: number[] = [];
      for (let rep = 0; rep < 3; rep++) {
        const dir = await fresh();
        const path = join(dir, "data/d1/Big.sqlite");
        const db = new Database(path, { create: true });
        db.exec(`PRAGMA page_size=${pageSize}; PRAGMA journal_mode=WAL; CREATE TABLE t(x)`);
        const rowBytes = Math.max(pageSize / 2, 200);
        db.exec(
          `INSERT INTO t SELECT randomblob(${rowBytes}) FROM (WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM c WHERE i<${Math.ceil((mib * 1048576) / (rowBytes + 8))}) SELECT i FROM c)`,
        );
        db.close();
        const size = (await stat(path)).size;
        if (process.env.S12_COLD) {
          // The file's pages out of the page cache (GNU dd, after the data is on disk), as for a database that has not been read for a while.
          Bun.spawnSync(["sync", path]);
          Bun.spawnSync(["dd", `if=${path}`, "iflag=nocache", "count=0", "status=none"]);
        }
        const d = await spawn(dir, [], { SB_LTX_BASELINE: "" });
        const before = Number(await d.send("cpu")),
          start = performance.now();
        assert(Number(await d.send("open d1 Big")) >= 0);
        rows.push(((Number(await d.send("cpu")) - before) * 1000) / (size / 1048576));
        if (rep === 2) console.log(`  ${mib} MiB wall ${(performance.now() - start).toFixed(0)} ms`);
        await d.quit();
        await rm(dir, { recursive: true, force: true });
      }
      console.log(`page ${pageSize} ${mib} MiB: us/MiB ${rows.map((r) => r.toFixed(0)).join(" ")}`);
    }
  await rm(work, { recursive: true, force: true });
  process.exit(0);
}

try {
  // 1. The runtime exports the capability the host checks for.
  {
    const dir = await fresh();
    const d = await spawn(dir);
    assert.equal(await d.send("state"), "0 1", "sb_baseline_v1 is 1 and the pass has not run");
    await d.quit();
    console.log("PASS the runtime exports sb_baseline_v1");
  }

  // 2. Existing databases of every kind are snapshotted before the first open, with no host: the runtime writes the marker.
  {
    const dir = await fresh();
    seedExisting(dir);
    assert(!(await exists(marker(dir))));
    const d = await spawn(dir);
    // The first captured open is a database that is new (not yet on disk); the pass runs first.
    assert.equal(await d.send("open d1 Fresh").then((s) => (Number(s) >= 0 ? "ok" : s)), "ok");
    assert.equal(await d.send("state"), "2 1");
    const err = await d.quit();
    assert.match(
      err,
      /sproutd-baseline: 4 databases snapshotted \(position 0\)/,
      "d1 Old and Dormant, store and the Durable Object: four, volatile not",
    );
    assert(await exists(marker(dir)), "the marker is written");
    const text = await readFile(marker(dir), "utf8");
    assert.match(text, /^capture-baseline 2\nscope d1,store,do-sql\nepoch 0\n$/);
    assert.equal((await stat(marker(dir))).isFile(), true);
    assert(!(await exists(join(dir, "data/.capture-baseline.tmp"))));
    // Each existing file has a base image in its own spool, equal to the file as it was, and no spool of the volatile one.
    await assertSnapshot(join(dir, "spool/d1/Old"), join(dir, "data/d1/Old.sqlite"), "d1 Old");
    await assertSnapshot(
      join(dir, "spool/d1/Dormant"),
      join(dir, "data/d1/Dormant.sqlite"),
      "d1 Dormant (never opened by the app)",
    );
    await assertSnapshot(join(dir, "spool/store"), join(dir, "data/store.sqlite"), "store");
    await assertSnapshot(join(dir, `spool/do-sql/Room/${HEX}`), join(dir, `data/do-sql/Room/${HEX}.sqlite`), "do-sql");
    assert(!(await exists(join(dir, "spool/volatile"))), "volatile.sqlite is never captured");
    // The dirty list names every key, so the store's barrier reads them.
    const dirty = (await readFile(join(dir, "spool/dirty"), "utf8")).split("\n").filter(Boolean);
    for (const key of ["d1/Old", "d1/Dormant", "store", `do-sql/Room/${HEX}`])
      assert(dirty.includes(key), "dirty list names " + key + ": " + dirty.join(","));
    // The databases are intact and the app's own files are usable.
    const check = new Database(join(dir, "data/d1/Old.sqlite"), { readonly: true });
    assert.equal(Number(check.query("SELECT count(*) FROM t").values()[0][0]), 40);
    check.close();
    console.log(
      "PASS baseline: four existing databases snapshotted and dirty-listed, volatile skipped, marker written, data intact",
    );
  }

  // 3. A second worker finds the marker and does not run the pass again (a database added since is not snapshotted by it).
  {
    const dir = await fresh();
    seedExisting(dir);
    const a = await spawn(dir);
    assert.equal(await a.send("open d1 Fresh").then((s) => (Number(s) >= 0 ? "ok" : s)), "ok");
    await a.quit();
    await rm(join(dir, "spool/d1/Dormant"), { recursive: true });
    const b = await spawn(dir);
    assert.equal(await b.send("open d1 Fresh").then((s) => (Number(s) >= 0 ? "ok" : s)), "ok");
    const err = await b.quit();
    assert.doesNotMatch(err, /baseline/, "with the marker there, no pass");
    assert(!(await exists(join(dir, "spool/d1/Dormant"))), "the second worker did not snapshot it again");
    console.log("PASS baseline: a worker that finds the marker does not run the pass");
  }

  // 4. Off unless the host asks: no SB_LTX_BASELINE, no pass, no marker (today's behaviour).
  {
    const dir = await fresh();
    seedExisting(dir);
    const d = await spawn(dir, [], { SB_LTX_BASELINE: "" });
    assert.equal(await d.send("open d1 Fresh").then((s) => (Number(s) >= 0 ? "ok" : s)), "ok");
    await d.quit();
    assert(!(await exists(marker(dir))));
    assert(!(await exists(join(dir, "spool/d1/Dormant"))), "a dormant database is not touched without the pass");
    console.log("PASS baseline: off without SB_LTX_BASELINE, nothing else changes");
  }

  // 5. The pass needs the owner lock: with SB_OWNER_LOCK off it does not run (it would race another worker).
  {
    const dir = await fresh();
    seedExisting(dir);
    const d = await spawn(dir, [], { SB_OWNER_LOCK: "0" });
    assert.equal(await d.send("open d1 Fresh").then((s) => (Number(s) >= 0 ? "ok" : s)), "ok");
    await d.quit();
    assert(!(await exists(marker(dir))), "no marker without the owner lock");
    console.log("PASS baseline: not run without the owner lock");
  }

  // 6. A host takes the note: the runtime writes no marker, with the gate on it counts one commit and names that position.
  {
    const dir = await fresh();
    seedExisting(dir);
    const d = await spawn(dir, ["hook", "gate"], { SB_LTX_GATE: "1" });
    assert.equal(await d.send("seq"), "0");
    assert.equal(await d.send("open d1 Fresh").then((s) => (Number(s) >= 0 ? "ok" : s)), "ok");
    assert.equal(await d.send("seq"), "1", "one commit counted for the whole pass, after the dirty lines");
    assert.equal(await d.send("hold"), "0", "no client reply waits for the pass's position");
    const err = await d.quit();
    assert(
      !(await exists(marker(dir))),
      "the host writes the marker once position 1 is confirmed; the runtime does not",
    );
    assert.match(err, /NOTE baseline 1\n/, "the host is told the position");
    assert.match(err, /4 databases snapshotted \(position 1\)/);
    console.log("PASS baseline: with a host the marker is the host's, behind position 1");
  }
  // 6b. The note names position 0 when nothing existed (nothing to confirm); the position is not counted.
  {
    const dir = await fresh();
    const d = await spawn(dir, ["hook", "gate"], { SB_LTX_GATE: "1" });
    const s = await d.send("open d1 Fresh");
    assert(Number(s) >= 0);
    assert.equal(await d.send("seq"), "0", "nothing existed: no position");
    const err = await d.quit();
    assert.match(err, /NOTE baseline 0\n/);
    assert.match(err, /0 databases snapshotted \(position 0\)/);
    console.log("PASS baseline: a fresh app names position 0");
  }

  // 7. A file the pass cannot open (not a database) stops it: no marker, no position, the app's own call still works, and a later worker tries again.
  {
    const dir = await fresh();
    seedExisting(dir);
    await writeFile(
      join(dir, "data/d1/Zbroken.sqlite"),
      "this is not a database, but it is named like one\n".repeat(200),
    );
    const d = await spawn(dir, ["hook", "gate"], { SB_LTX_GATE: "1" });
    assert(Number(await d.send("open d1 Fresh")) >= 0, "the app's own open is not blocked by the failed pass");
    assert.equal(await d.send("seq"), "0", "no position for a pass that did not finish");
    const err = await d.quit();
    assert.match(err, /the baseline pass failed after \d+ databases; no marker written/);
    assert(!(await exists(marker(dir))));
    assert(!err.includes("snapshotted"));
    // Fixed, and the next worker finishes it.
    await rm(join(dir, "data/d1/Zbroken.sqlite"));
    const e = await spawn(dir);
    assert(Number(await e.send("open d1 Fresh")) >= 0);
    await e.quit();
    assert(await exists(marker(dir)), "a later worker finishes the pass");
    console.log("PASS baseline: a failed file leaves no marker and no position; the next worker retries");
  }

  // 8. A link named like the marker is not one: a symlink or a directory does not count and the pass writes a regular file over the link's name.
  {
    const dir = await fresh();
    seedExisting(dir);
    await writeFile(join(dir, "elsewhere"), "x");
    await Bun.spawn(["ln", "-s", join(dir, "elsewhere"), marker(dir)]).exited;
    const d = await spawn(dir);
    assert(Number(await d.send("open d1 Fresh")) >= 0);
    const err = await d.quit();
    assert.match(err, /snapshotted/, "a symlink is not the marker: the pass ran");
    assert.equal(await readFile(join(dir, "elsewhere"), "utf8"), "x", "the link target was not written through");
    console.log("PASS baseline: a symlink named like the marker is not one");
  }

  // 9. After the pass the app captures as before: commits continue the epoch the pass began.
  {
    const dir = await fresh();
    seedExisting(dir);
    const d = await spawn(dir);
    assert.match(await d.send("sql d1 Old INSERT INTO t(v) VALUES('after')"), /^0 /);
    await d.send("close d1 Old");
    await d.quit();
    const out = join(work, "after-" + Math.random().toString(36).slice(2));
    await restore(join(dir, "spool/d1/Old", await epochOf(join(dir, "spool/d1/Old"))), out);
    const check = new Database(out);
    assert.equal(Number(check.query("SELECT count(*) FROM t").values()[0][0]), 41, "the base plus the later commit");
    check.close();
    console.log("PASS baseline: a commit after the pass is in the same chain (41 rows restored)");
  }

  // 10. F1: a host is present but the gate is off for this app: the snapshots are taken, there is no note and no marker (nothing confirms them), even at position 0.
  {
    const dir = await fresh();
    seedExisting(dir);
    const d = await spawn(dir, ["hook"]);
    assert(Number(await d.send("open d1 Fresh")) >= 0);
    const err = await d.quit();
    assert.doesNotMatch(err, /NOTE/, "no note: the host would write the marker at once");
    assert.match(err, /4 databases snapshotted; the acknowledgement gate is off for this app, so no marker is written/);
    assert(!(await exists(marker(dir))));
    await assertSnapshot(
      join(dir, "spool/d1/Dormant"),
      join(dir, "data/d1/Dormant.sqlite"),
      "the pass still snapshots",
    );
    const empty = await fresh();
    const e = await spawn(empty, ["hook"]);
    assert(Number(await e.send("open d1 Fresh")) >= 0);
    assert.doesNotMatch(await e.quit(), /NOTE/, "an empty app without the gate gets no marker either");
    console.log("PASS baseline: a host and no gate: snapshots, no note, no marker");
  }

  // 11. F2: a marker of another scope, another epoch, or the old format is stale: removed, and the pass runs again; the same scope and epoch is kept.
  {
    const dir = await fresh();
    seedExisting(dir);
    const first = await spawn(dir, [], { SB_LTX_EPOCH: "3" });
    assert(Number(await first.send("open d1 Fresh")) >= 0);
    await first.quit();
    assert.match(await readFile(marker(dir), "utf8"), /^capture-baseline 2\nscope d1,store,do-sql\nepoch 3\n$/);
    const same = await spawn(dir, [], { SB_LTX_EPOCH: "3" });
    assert(Number(await same.send("open d1 Fresh")) >= 0);
    assert.doesNotMatch(await same.quit(), /baseline/, "same scope and epoch: the marker stands");
    await rm(join(dir, "spool/d1/Dormant"), { recursive: true });
    // Epoch raised (capture went off and on): stale.
    const next = await spawn(dir, [], { SB_LTX_EPOCH: "4" });
    assert(Number(await next.send("open d1 Fresh")) >= 0);
    const err = await next.quit();
    assert.match(err, /another scope or capture epoch removed \(epoch 4\)/);
    assert.match(err, /5 databases snapshotted/, "the four and Fresh, which the first worker made");
    assert(await exists(join(dir, "spool/d1/Dormant")), "the pass ran again");
    assert.match(await readFile(marker(dir), "utf8"), /epoch 4\n$/);
    // Scope widened (d1,store first, then the DOs too).
    await rm(marker(dir));
    const narrow = await spawn(dir, [], { SB_LTX_EPOCH: "4", SB_LTX_SCOPE: "d1,store" });
    assert(Number(await narrow.send("open d1 Fresh")) >= 0);
    await narrow.quit();
    assert.match(await readFile(marker(dir), "utf8"), /^capture-baseline 2\nscope d1,store\nepoch 4\n$/);
    const wide = await spawn(dir, [], { SB_LTX_EPOCH: "4", SB_LTX_SCOPE: "d1,store,do-sql" });
    assert(Number(await wide.send("open d1 Fresh")) >= 0);
    assert.match(await wide.quit(), /another scope or capture epoch removed/);
    // The format of the first S12 generation (version 1) is stale too.
    await writeFile(marker(dir), "capture-baseline 1\nscope d1,store,do-sql\n");
    const old = await spawn(dir, [], { SB_LTX_EPOCH: "4", SB_LTX_SCOPE: "d1,store,do-sql" });
    assert(Number(await old.send("open d1 Fresh")) >= 0);
    assert.match(await old.quit(), /another scope or capture epoch removed/);
    // With a host the stale marker is gone while the host waits for the new position (no reseed trusts it).
    const host = await spawn(dir, ["hook", "gate"], { SB_LTX_GATE: "1", SB_LTX_EPOCH: "5" });
    assert(Number(await host.send("open d1 Fresh")) >= 0);
    await host.quit();
    assert(
      !(await exists(marker(dir))),
      "the stale marker is removed and the host's new one is not there until confirmed",
    );
    console.log(
      "PASS baseline: a marker of another scope or epoch (or the old format) is removed and the pass runs again",
    );
  }

  // 12. F8: a directory listing that fails (EIO) fails the pass: no marker, no position.
  {
    const dir = await fresh();
    seedExisting(dir);
    const d = await spawn(dir, ["hook", "gate"], { SB_LTX_GATE: "1", TEST_READDIR_FAIL: "1" });
    assert(Number(await d.send("open d1 Fresh")) >= 0, "the app's own open still works");
    assert.equal(await d.send("seq"), "0");
    const err = await d.quit();
    assert.match(err, /the baseline pass failed after \d+ databases; no marker written/);
    assert.doesNotMatch(err, /NOTE/);
    assert(!(await exists(marker(dir))));
    console.log("PASS baseline: a readdir error fails the pass, no short marker");
  }

  // 13. F6: the time budget. A pass cut by it writes no marker and keeps its progress; a later open continues it and finishes.
  {
    const dir = await fresh();
    for (let i = 0; i < 6; i++) {
      const db = new Database(join(dir, "data/d1/D" + i + ".sqlite"), { create: true });
      db.exec("PRAGMA journal_mode=WAL; CREATE TABLE t(x); INSERT INTO t VALUES(1)");
      db.close();
    }
    const d = await spawn(dir, [], { SB_LTX_BASELINE_MS: "1", SB_LTX_BASELINE_RETRY_MS: "20" });
    assert(Number(await d.send("open d1 Fresh")) >= 0);
    assert.equal(await d.send("state"), "3 1", "waiting: cut by the budget");
    assert(!(await exists(marker(dir))), "a cut pass writes no marker");
    // The app keeps its handle open the whole time (no close, no reopen): its later calls on it still continue the pass (review 093, N1).
    for (let i = 0; i < 12 && (await d.send("state")) !== "2 1"; i++) {
      await Bun.sleep(60);
      assert.match(await d.send("sql d1 Fresh SELECT 1"), /^0 /);
    }
    assert.equal(await d.send("state"), "2 1", "continued at later calls on an open handle and finished");
    const err = await d.quit();
    assert.match(err, /time budget spent after \d+ databases/);
    assert(await exists(marker(dir)), "finished: marker");
    for (let i = 0; i < 6; i++) assert(await exists(join(dir, "spool/d1/D" + i)), "D" + i + " is in the spool");
    console.log("PASS baseline: a pass cut by its time budget continues at later calls on an open handle and finishes");
  }

  // 14. F6: a file over the size limit is left to the app's own capture; the pass snapshots the rest and writes no marker.
  {
    const dir = await fresh();
    seedExisting(dir);
    const big = new Database(join(dir, "data/d1/Big.sqlite"), { create: true });
    big.exec("PRAGMA journal_mode=WAL; CREATE TABLE t(x)");
    big.exec(
      "INSERT INTO t SELECT randomblob(1000) FROM (WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM c WHERE i<200) SELECT i FROM c)",
    );
    big.close();
    const d = await spawn(dir, ["hook", "gate"], { SB_LTX_GATE: "1", SB_LTX_BASELINE_MAX_BYTES: "100000" });
    assert(Number(await d.send("open d1 Fresh")) >= 0);
    assert.equal(await d.send("state"), "2 1", "over: not retried in this process (it would fail the same way)");
    const err = await d.quit();
    assert.match(err, /Big\.sqlite is \d+ bytes, over the limit of 100000/);
    assert.match(err, /4 databases snapshotted, 1 too large for the pass; no marker written/);
    assert.doesNotMatch(err, /NOTE/);
    assert(!(await exists(marker(dir))));
    assert(await exists(join(dir, "spool/d1/Dormant")), "the others are snapshotted");
    console.log("PASS baseline: a file over the size limit is skipped, no marker, the rest snapshotted");
  }

  // 15. F6: pacing. Before its slot (AT plus its offset in the spread) the app does not run the pass; after it, it does.
  {
    const dir = await fresh();
    seedExisting(dir);
    const future = String(Math.floor(Date.now() / 1000) + 3600);
    const d = await spawn(dir, [], { SB_LTX_BASELINE_AT: future, SB_LTX_BASELINE_SPREAD: "60" });
    assert(Number(await d.send("open d1 Fresh")) >= 0);
    assert.equal(await d.send("state"), "3 1", "waiting for its slot");
    assert.doesNotMatch(await d.quit(), /baseline/);
    assert(!(await exists(marker(dir))));
    assert(!(await exists(join(dir, "spool/d1/Dormant"))));
    const past = String(Math.floor(Date.now() / 1000) - 100);
    const e = await spawn(dir, [], { SB_LTX_BASELINE_AT: past, SB_LTX_BASELINE_SPREAD: "60" });
    assert(Number(await e.send("open d1 Fresh")) >= 0);
    assert.match(await e.quit(), /[45] databases snapshotted/);
    assert(await exists(marker(dir)));
    console.log("PASS baseline: paced by the app's offset in the spread");
  }
  // 16. N1: a paced app that keeps its handle open past its slot still gets the pass (it never reopens anything).
  {
    const dir = await fresh();
    seedExisting(dir);
    const at = String(Math.floor(Date.now() / 1000) + 2);
    const d = await spawn(dir, [], { SB_LTX_BASELINE_AT: at, SB_LTX_BASELINE_SPREAD: "1" });
    assert(Number(await d.send("open d1 Fresh")) >= 0);
    assert.equal(await d.send("state"), "3 1", "before its slot");
    assert.match(await d.send("sql d1 Fresh CREATE TABLE IF NOT EXISTS t(x)"), /^0 /);
    assert(!(await exists(marker(dir))));
    await Bun.sleep(2300);
    assert.match(await d.send("sql d1 Fresh SELECT 1"), /^0 /, "the same open handle, long after the slot");
    assert.equal(await d.send("state"), "2 1");
    assert.match(await d.quit(), /[45] databases snapshotted/);
    assert(await exists(marker(dir)), "marker, though the app never opened a second database");
    assert(await exists(join(dir, "spool/d1/Dormant")));
    console.log("PASS baseline: a paced pass runs at the next call on a handle the app already holds");
  }

  // 17. N3: a stale marker is removed at once, before the app's slot, not when the pass finally runs.
  {
    const dir = await fresh();
    seedExisting(dir);
    const first = await spawn(dir, [], { SB_LTX_EPOCH: "3" });
    assert(Number(await first.send("open d1 Fresh")) >= 0);
    await first.quit();
    assert(await exists(marker(dir)));
    const future = String(Math.floor(Date.now() / 1000) + 3600);
    const d = await spawn(dir, [], { SB_LTX_EPOCH: "4", SB_LTX_BASELINE_AT: future, SB_LTX_BASELINE_SPREAD: "60" });
    assert(Number(await d.send("open d1 Fresh")) >= 0);
    assert.equal(await d.send("state"), "3 1", "paced: its slot is an hour away");
    assert(!(await exists(marker(dir))), "the epoch-3 marker is gone at the first open, not at the slot");
    assert.match(await d.quit(), /another scope or capture epoch removed \(epoch 4\)/);
    // A current marker is not touched by a paced app.
    const keep = await spawn(dir, [], { SB_LTX_EPOCH: "4" });
    assert(Number(await keep.send("open d1 Fresh")) >= 0);
    await keep.quit();
    assert(await exists(marker(dir)));
    const paced = await spawn(dir, [], { SB_LTX_EPOCH: "4", SB_LTX_BASELINE_AT: future, SB_LTX_BASELINE_SPREAD: "60" });
    assert(Number(await paced.send("open d1 Fresh")) >= 0);
    assert.equal(await paced.send("state"), "2 1", "a current marker ends the pass before pacing");
    await paced.quit();
    assert(await exists(marker(dir)));
    console.log("PASS baseline: a stale marker is removed before pacing, a current one ends the pass");
  }

  // 18. N2: the pass is budgeted in CPU against the request limit. A file that alone would not fit is skipped, a file the estimate lets through but that spends the
  // hard stop is cut inside its base image (the process lives and the pass is over), and the process's CPU stays under the limit either way.
  {
    const dir = await fresh();
    seedExisting(dir);
    const big = new Database(join(dir, "data/d1/Big.sqlite"), { create: true });
    big.exec("PRAGMA journal_mode=WAL; CREATE TABLE t(x)");
    big.exec(
      "INSERT INTO t SELECT randomblob(1000) FROM (WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM c WHERE i<65000) SELECT i FROM c)",
    );
    big.close();
    const size = (await stat(join(dir, "data/d1/Big.sqlite"))).size;
    assert(size > 60 * 1024 * 1024, "a 60+ MiB database");
    // The size limit is left off by a huge override, so only the in-snapshot stop can end it: limit 100 ms, stop at 70 ms.
    const d = await spawn(dir, ["hook", "gate"], {
      SB_LTX_GATE: "1",
      SB_CPU_LIMIT_MS: "100",
      SB_LTX_BASELINE_MAX_BYTES: String(2 ** 40),
      SB_LTX_BASELINE_WALL_MS: "0",
      SB_LTX_BASELINE_RETRY_MS: "20",
    });
    const before = Number(await d.send("cpu"));
    assert(Number(await d.send("open d1 Fresh")) >= 0, "the app's own open works");
    // The big file is left for a later attempt when it does not fit the CPU left (it may come after the small ones), then it is first and gets cut.
    for (let i = 0; i < 20 && (await d.send("state")) !== "2 1"; i++) {
      await Bun.sleep(60);
      assert.match(await d.send("sql d1 Fresh SELECT 1"), /^0 /);
    }
    const spent = Number(await d.send("cpu")) - before;
    assert.equal(await d.send("state"), "2 1", "over: a cut base image is not retried");
    assert(spent < 100 + 80, "the pass stopped near its CPU stop (spent " + spent + " ms for a limit of 100)");
    const err = await d.quit();
    assert.match(err, /a base image would spend more CPU than the request limit allows \(SB_CPU_LIMIT_MS 100\)/);
    assert.doesNotMatch(err, /NOTE/);
    assert(!(await exists(marker(dir))));
    // Without the override the same file is over the size limit derived from the limit and is skipped before it costs anything.
    const e = await spawn(dir, ["hook", "gate"], { SB_LTX_GATE: "1", SB_CPU_LIMIT_MS: "100" });
    assert(Number(await e.send("open d1 Fresh")) >= 0);
    const err2 = await e.quit();
    assert.match(err2, /Big\.sqlite is \d+ bytes, over the limit of \d+: not snapshotted by the pass/);
    assert.match(err2, /1 too large for the pass; no marker written/);
    console.log("PASS baseline: the pass stays under the request CPU limit (skip by size, cut inside a base image)");
  }

  const bigDb = (path: string, pageSize: number, rows: number) => {
    const db = new Database(path, { create: true });
    db.exec(`PRAGMA page_size=${pageSize}; PRAGMA journal_mode=WAL; CREATE TABLE t(x)`);
    db.exec(
      `INSERT INTO t SELECT randomblob(1000) FROM (WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM c WHERE i<${rows}) SELECT i FROM c)`,
    );
    db.close();
  };

  // 19. F1: the pass budgets from the request's start. A request that has already spent its share leaves the pass for another request, and that is neither a failed
  // try (ten hot requests do not use up the eight tries) nor a cut; a cheap request then runs it.
  {
    const dir = await fresh();
    seedExisting(dir);
    const d = await spawn(dir, ["hook", "gate"], {
      SB_LTX_GATE: "1",
      SB_CPU_LIMIT_MS: "200",
      SB_LTX_BASELINE_RETRY_MS: "20",
      SB_LTX_BASELINE_WALL_MS: "0",
    });
    for (let i = 0; i < 10; i++) {
      assert.equal(await d.send("req"), "0");
      assert.equal(await d.send("burn 100"), "0"); // 100 of the limit's 200 ms: past the 40% share
      await Bun.sleep(30);
      assert.match(await d.send("sql d1 Fresh CREATE TABLE IF NOT EXISTS t(x)"), /^0 /);
      assert.equal(await d.send("state"), "3 1", "a hot request leaves the pass waiting (round " + i + ")");
    }
    assert(!(await exists(marker(dir))));
    assert.equal(await d.send("req"), "0");
    await Bun.sleep(30);
    assert.match(await d.send("sql d1 Fresh SELECT 1"), /^0 /);
    assert.equal(await d.send("state"), "2 1", "a cheap request runs the pass");
    const err = await d.quit();
    assert.match(err, /the request has already spent \d+ ms of CPU \(limit 200\); the pass waits for another request/);
    assert.doesNotMatch(err, /giving up/);
    assert.match(
      err,
      /NOTE baseline \d+/,
      "the host is told the pass is done once it ran (the host writes the marker)",
    );
    console.log("PASS baseline: a request that already spent its CPU share defers the pass without using up its tries");
  }
  // The first file too: a request with some CPU spent defers a file that does not fit what is left but would fit an empty request; a cheap request gets it.
  {
    const dir = await fresh();
    seedExisting(dir);
    bigDb(join(dir, "data/d1/Big.sqlite"), 4096, 65000);
    const d = await spawn(dir, ["hook", "gate"], {
      SB_LTX_GATE: "1",
      SB_CPU_LIMIT_MS: "1000",
      SB_LTX_BASELINE_MAX_BYTES: String(2 ** 40),
      SB_LTX_BASELINE_RETRY_MS: "20",
      SB_LTX_BASELINE_WALL_MS: "0",
    });
    assert.equal(await d.send("req"), "0");
    assert.equal(await d.send("burn 300"), "0"); // under the 40% share (400): the pass starts, but Big (est. 520 ms, hard stop 700) cannot fit in what is left
    assert(Number(await d.send("open d1 Fresh")) >= 0);
    assert.equal(await d.send("state"), "3 1", "the big file waits for a request with room");
    await Bun.sleep(30);
    assert.equal(await d.send("req"), "0");
    const before = Number(await d.send("cpu"));
    assert.match(await d.send("sql d1 Fresh SELECT 1"), /^0 /);
    const spent = Number(await d.send("cpu")) - before;
    // Big takes the request's budget (no new file after 40%), so the small files wait for the next request.
    assert(
      spent < 700 + 80,
      "the pass stayed near its stop, counted from the request (spent " + spent + " ms for a limit of 1000)",
    );
    for (let i = 0; i < 10 && (await d.send("state")) !== "2 1"; i++) {
      await Bun.sleep(30);
      assert.equal(await d.send("req"), "0");
      assert.match(await d.send("sql d1 Fresh SELECT 1"), /^0 /);
    }
    assert.equal(await d.send("state"), "2 1", "taken in a cheap request, the pass then finishes");
    const err = await d.quit();
    assert.doesNotMatch(err, /giving up/);
    assert.match(err, /NOTE baseline \d+/, "a cheap request snapshotted it");
    console.log(
      "PASS baseline: a first file that does not fit what the request has left waits; in a cheap request it is taken",
    );
  }
  // A file that would not fit even an empty request is not waited for, whatever the request has spent: it is the first file and is cut at the hard stop.
  {
    const dir = await fresh();
    seedExisting(dir);
    bigDb(join(dir, "data/d1/Big.sqlite"), 4096, 65000);
    const d = await spawn(dir, ["hook", "gate"], {
      SB_LTX_GATE: "1",
      SB_CPU_LIMIT_MS: "200",
      SB_LTX_BASELINE_MAX_BYTES: String(2 ** 40),
      SB_LTX_BASELINE_RETRY_MS: "20",
      SB_LTX_BASELINE_WALL_MS: "0",
    });
    assert.equal(await d.send("req"), "0");
    assert.equal(await d.send("burn 30"), "0");
    const before = Number(await d.send("cpu"));
    for (let i = 0; i < 20 && (await d.send("state")) !== "2 1"; i++) {
      assert(Number(await d.send("open d1 Fresh")) >= 0);
      await Bun.sleep(30);
      assert.equal(await d.send("req"), "0");
    }
    assert.equal(await d.send("state"), "2 1", "cut, not waited for for ever");
    assert(Number(await d.send("cpu")) - before < 140 + 80 + 60, "the cut stayed near the stop");
    const err = await d.quit();
    assert.match(err, /a base image would spend more CPU than the request limit allows \(SB_CPU_LIMIT_MS 200\)/);
    console.log("PASS baseline: a file that would not fit an empty request is cut at the hard stop, not waited for");
  }

  // 20. F2: a cpu-ms too small for the pass (below 50) skips it, and a small one gets a size limit in proportion (never 0, which would mean none).
  {
    const dir = await fresh();
    seedExisting(dir);
    const d = await spawn(dir, ["hook", "gate"], { SB_LTX_GATE: "1", SB_CPU_LIMIT_MS: "10" });
    assert(Number(await d.send("open d1 Fresh")) >= 0);
    assert.equal(await d.send("state"), "2 1");
    const err = await d.quit();
    assert.match(err, /the app's cpu-ms \(10\) is below 50, too small for the baseline pass; not run, no marker/);
    assert(!(await exists(marker(dir))));
    const dir2 = await fresh();
    seedExisting(dir2);
    bigDb(join(dir2, "data/d1/Five.sqlite"), 4096, 5000);
    const e = await spawn(dir2, ["hook", "gate"], { SB_LTX_GATE: "1", SB_CPU_LIMIT_MS: "60" });
    assert(Number(await e.send("open d1 Fresh")) >= 0);
    const err2 = await e.quit();
    assert.match(err2, /Five\.sqlite is \d+ bytes, over the limit of 3932160: not snapshotted by the pass/);
    console.log("PASS baseline: a tiny cpu-ms skips the pass, a small one gets a proportional size limit");
  }
  // F2: the CPU stop is read about once per MiB, also at 64 KiB pages (it was every 256 pages, 16 MiB, ~85 ms of CPU).
  {
    const dir = await fresh();
    seedExisting(dir);
    bigDb(join(dir, "data/d1/Big.sqlite"), 65536, 65000);
    const d = await spawn(dir, ["hook", "gate"], {
      SB_LTX_GATE: "1",
      SB_CPU_LIMIT_MS: "100",
      SB_LTX_BASELINE_MAX_BYTES: String(2 ** 40),
      SB_LTX_BASELINE_WALL_MS: "0",
      SB_LTX_BASELINE_RETRY_MS: "20",
    });
    const before = Number(await d.send("cpu"));
    assert(Number(await d.send("open d1 Fresh")) >= 0);
    for (let i = 0; i < 20 && (await d.send("state")) !== "2 1"; i++) {
      await Bun.sleep(60);
      assert.match(await d.send("sql d1 Fresh SELECT 1"), /^0 /);
    }
    const spent = Number(await d.send("cpu")) - before;
    assert.equal(await d.send("state"), "2 1");
    assert(
      spent < 70 + 80,
      "a 64 KiB-page image is cut within ~1 MiB of the stop (spent " + spent + " ms for a stop at 70)",
    );
    assert.match(await d.quit(), /a base image would spend more CPU than the request limit allows/);
    console.log("PASS baseline: the CPU stop is read about once per MiB at 64 KiB pages too");
  }
  console.log("native-storage-s12: all passed");
} finally {
  await rm(work, { recursive: true, force: true });
}
