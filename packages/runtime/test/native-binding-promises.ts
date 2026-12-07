import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bearsslEnv } from "./bearssl";
import { compileNative } from "./native-compile";
import { EMPTY_BINDINGS, preludePath, TRANSPORT_MARKER, transportPath, wrapNativeFetchHandler } from "../src/wrap";

// workerd returns promises from every Cache API method and from env.<RATE_LIMIT>.limit(). A handler that awaits them
// reads the same either way, so both compatibility dates are compiled here: 2026-12-15 and later promise, earlier
// the plain value, which is what an app pinned before that date still sees.
const DATES = ["2026-12-15", "2026-12-14"];

const handler = `export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === "/ratelimit") {
      const result = env.THROTTLE.limit({ key: "k" });
      const promised = result instanceof Promise;
      const { success, resetAt } = await result;
      return Response.json({ promised, success, resetAt: Number(resetAt) > 0 });
    }
    const key = "https://cache.test" + path;
    const opened = caches.open("native");
    const miss = caches.default.match(key);
    const put = caches.default.put(key, new Response("cached", { headers: { "cache-control": "max-age=600" } }));
    await put;
    const hit = caches.default.match(key);
    const removed = caches.default.delete(key);
    const entry = await hit;
    const named = await opened;
    return Response.json({
      promised: opened instanceof Promise && miss instanceof Promise && put instanceof Promise &&
        hit instanceof Promise && removed instanceof Promise,
      same: named === (await caches.open("native")),
      miss: (await miss) === undefined,
      body: entry === undefined ? null : await entry.text(),
      removed: (await removed) === true,
      gone: (await caches.default.match(key)) === undefined,
    });
  }
};`;

function freePort(): number {
  const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = listener.port;
  listener.stop(true);
  return port;
}

const work = mkdtempSync(join(tmpdir(), "sb-native-binding-promises-"));
const procs: ReturnType<typeof Bun.spawn>[] = [];

try {
  const bear = await bearsslEnv();
  writeFileSync(
    join(work, "anchors.c"),
    "#include <stddef.h>\n#include <bearssl.h>\nconst br_x509_trust_anchor sb_trust_anchors[1];\nconst size_t sb_trust_anchor_count = 0;\n",
  );
  const anchors = Bun.spawnSync([
    "cc",
    "-c",
    ...bear.SB_EXTRA_CFLAGS.split(" "),
    join(work, "anchors.c"),
    "-o",
    join(work, "anchors.o"),
  ]);
  assert.equal(anchors.exitCode, 0, anchors.stderr.toString());

  const core = readFileSync(preludePath, "utf8");
  const transport = readFileSync(transportPath("embedded"), "utf8");
  assert(core.includes(TRANSPORT_MARKER), "runtime prelude is missing its transport marker");
  const results: Record<string, { ratelimit: JsonReply; cache: JsonReply }> = {};
  for (const date of DATES) {
    const generated = join(work, `${date}.generated.js`);
    const binary = join(work, `${date}-native`);
    writeFileSync(
      generated,
      wrapNativeFetchHandler(
        handler,
        core.replace(TRANSPORT_MARKER, transport),
        {},
        { ...EMPTY_BINDINGS, ratelimiters: [{ binding: "THROTTLE", limit: 3, period: 60 }] },
        undefined,
        date,
        "binding-promises",
        undefined,
        "embedded",
      ),
    );
    await compileNative({
      generated,
      binary,
      dir: work,
      cacheRoot: work,
      bearssl: true,
      extraLink: [join(work, "anchors.o"), "-lsqlite3"],
    });
    const port = freePort();
    const data = join(work, `${date}-data`);
    mkdirSync(data, { recursive: true });
    const proc = Bun.spawn([binary], {
      cwd: work,
      env: { ...process.env, PORT: String(port), SB_DATA_DIR: data },
      stdout: "ignore",
      stderr: "inherit",
    });
    procs.push(proc);
    const read = async (path: string): Promise<JsonReply> => {
      for (let attempt = 0; attempt < 100; attempt++) {
        try {
          // SAFETY: both routes above reply with this flat object; the assertions below compare it field by field.
          return (await (
            await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(5000) })
          ).json()) as JsonReply;
        } catch {
          if (proc.exitCode !== null) break;
          await Bun.sleep(100);
        }
      }
      assert.fail(`${date}: ${path} did not answer`);
    };
    results[date] = { ratelimit: await read("/ratelimit"), cache: await read("/cache/one") };
  }

  for (const date of DATES) {
    const promised = date === "2026-12-15";
    const { ratelimit, cache } = results[date]!;
    assert.deepEqual(
      ratelimit,
      { promised, success: true, resetAt: true },
      `${date}: limit() answers ${promised ? "a promise" : "the plain object"} with success and resetAt`,
    );
    assert.deepEqual(
      cache,
      { promised, same: true, miss: true, body: "cached", removed: true, gone: true },
      `${date}: the Cache API ${promised ? "promises" : "returns"} match, put, delete and open`,
    );
  }
  console.log("Cache and rate limit answers are promises from 2026-12-15 and the plain values before it");
} finally {
  for (const p of procs) p.kill(9);
  rmSync(work, { recursive: true, force: true });
}

/** What both routes reply: booleans, plus the cached body on the hit. */
type JsonReply = Record<string, boolean | string | null>;
