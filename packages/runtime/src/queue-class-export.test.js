import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The embedded transport's queue pass (sproutd, the Cloud) calls queue() on an instance of a class export, as the broker
// and cron paths do. Prelude and transport run as one program over bun:sqlite, with the C entry points stubbed.
const prelude = readFileSync(new URL("./native-fetch-prelude.js", import.meta.url), "utf8");
const transport = readFileSync(new URL("./transport-embedded.js", import.meta.url), "utf8");
const MARKER = "// TRANSPORT: wrap.ts splices one of transport-broker.js / transport-embedded.js here.";
const source = prelude
  .replace(MARKER, () => transport)
  .replace("function __sbSqlRaw(", "function __sbSqlRawC(")
  .replace("function __sbEnv(", "function __sbEnvC(")
  .replace("function __sbDirBytesRaw(", "function __sbDirBytesRawC(");
expect(prelude).toContain(MARKER);

const dirs = [];
const dbs = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function boot(compat = "2026-11-18") {
  const dir = mkdtempSync(join(tmpdir(), "sb-queue-class-"));
  dirs.push(dir);
  const db = new Database(join(dir, "store.sqlite"), { create: true });
  dbs.push(db);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000");
  const sqlRaw = (_path, sql, paramsJson) => {
    try {
      const stmt = db.query(sql);
      const params = JSON.parse(paramsJson);
      if (stmt.columnNames.length) return JSON.stringify({ ok: true, rows: stmt.values(...params) });
      const r = stmt.run(...params);
      return JSON.stringify({ ok: true, rows: [], changes: r.changes, rowid: Number(r.lastInsertRowid) });
    } catch (e) {
      return JSON.stringify({ ok: false, error: String(e.message) });
    }
  };
  const environment = { SB_DATA_DIR: dir };
  globalThis.__sbCompat = compat;
  globalThis.env = { SEEN: [] };
  // oxlint-disable-next-line no-function-constructor -- the prelude and transport are spliced in as text in production too
  const load = new Function(
    "Porffor",
    "__sbSqlRaw",
    "__sbEnv",
    "__sbDirBytesRaw",
    `${source}\nreturn { setup: __sbQueueSetup, pass: __sbQueuePass, store: __sbStore, ensure: __sbEnsureSchema };`,
  );
  const t = load(
    { c: () => "" },
    sqlRaw,
    (k) => environment[k] || "",
    () => "0 0",
  );
  t.setup({ queues: ["JOBS"], queueConfig: [{ binding: "JOBS", queue: "jobs" }] });
  t.ensure();
  const send = (id) =>
    db
      .query(
        "INSERT INTO mq (queue, id, body, attempts, visible_at, sent_at, claim_token, dead) VALUES ('JOBS', ?, ?, 0, 0, ?, '', 0)",
      )
      .run(id, JSON.stringify({ id }), Date.now());
  const left = () =>
    db
      .query("SELECT id FROM mq WHERE queue='JOBS' AND dead=0")
      .all()
      .map((r) => r.id);
  return { t, send, left };
}

test("a class export's queue() is called on an instance, with env and ctx", async () => {
  const { t, send, left } = boot();
  send("m1");
  send("m2");
  const seen = [];
  class Consumer {
    constructor(ctx, env) {
      this.ctx = ctx;
      this.env = env;
    }
    async queue(batch, env, ctx) {
      seen.push({
        self: this instanceof Consumer,
        ctor: this.ctx.waitUntil instanceof Function,
        queue: batch.queue,
        ids: batch.messages.map((m) => m.body.id),
        env: env === globalThis.env,
        ctx: ctx.waitUntil instanceof Function,
      });
    }
  }
  await t.pass(Consumer, ["JOBS"]);
  expect(seen).toEqual([{ self: true, ctor: true, queue: "jobs", ids: ["m1", "m2"], env: true, ctx: true }]);
  // the handler returned, so every message nothing decided is acked
  expect(left()).toEqual([]);
});

test("a class consumer's ack() and retry() reach the store", async () => {
  const { t, send, left } = boot();
  send("keep");
  send("drop");
  class Consumer {
    queue(batch) {
      for (const m of batch.messages) {
        if (m.body.id === "keep") m.retry({ delaySeconds: 60 });
        else m.ack();
      }
    }
  }
  await t.pass(Consumer, ["JOBS"]);
  expect(left()).toEqual(["keep"]);
});

test("an object export's queue() still works", async () => {
  const { t, send, left } = boot();
  send("m1");
  const seen = [];
  const handlers = {
    async queue(batch) {
      seen.push({ self: this === handlers, ids: batch.messages.map((m) => m.body.id) });
    },
  };
  await t.pass(handlers, ["JOBS"]);
  expect(seen).toEqual([{ self: true, ids: ["m1"] }]);
  expect(left()).toEqual([]);
});
