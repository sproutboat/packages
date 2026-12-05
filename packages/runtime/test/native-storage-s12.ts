import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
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
    if (!strcmp(cmd, "seq")) { printf("%llu\\n", (unsigned long long)sb_commit_seq); continue; }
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
    assert.match(text, /^capture-baseline 1\nscope d1,store,do-sql\n$/);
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
  console.log("native-storage-s12: all passed");
} finally {
  await rm(work, { recursive: true, force: true });
}
