import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bearsslEnv } from "./bearssl";
import { compileNative } from "./native-compile";
import { EMPTY_BINDINGS, preludePath, TRANSPORT_MARKER, transportPath, wrapNativeFetchHandler } from "../src/wrap";

// A bound secret on a COMPILED standalone binary (the embedded transport reads it from the environment the host fills from the secrets file): a value reads as that value,
// an empty one (`KEY=`, which the host sets with setenv(name, "")) reads "", and one that is not in the environment reads undefined. The environment lookup answers "" for
// both of the last two; __sbEnvSet is what tells them apart.
const work = mkdtempSync(join(tmpdir(), "sb-native-secret-env-"));
const procs: ReturnType<typeof Bun.spawn>[] = [];

const handler = `export default {
  async fetch(request, env) {
    const read = (name) => {
      const value = env[name];
      return value === undefined ? "undefined" : "[" + value + "]";
    };
    return new Response(["FULL", "EMPTY", "UNSET"].map((n) => n + "=" + read(n)).join(" ") + " has=" + ("UNSET" in env));
  }
};`;

function freePort(): number {
  const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = listener.port;
  listener.stop(true);
  return port;
}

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
  const results: Record<string, string> = {};
  for (const date of ["2026-11-07", "2026-11-06"]) {
    const generated = join(work, `${date}.generated.js`);
    const binary = join(work, `${date}-native`);
    writeFileSync(
      generated,
      wrapNativeFetchHandler(
        handler,
        core.replace(TRANSPORT_MARKER, transport),
        {},
        { ...EMPTY_BINDINGS, secrets: ["FULL", "EMPTY", "UNSET"] },
        undefined,
        date,
        "secret-env",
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
    const env = { ...process.env, PORT: String(port), SB_DATA_DIR: data, FULL: "s3cr3t", EMPTY: "", UNSET: undefined };
    const proc = Bun.spawn([binary], { cwd: work, env, stdout: "ignore", stderr: "inherit" });
    procs.push(proc);
    let text = "";
    for (let attempt = 0; attempt < 100 && !text; attempt++) {
      try {
        text = await (await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(5000) })).text();
      } catch {
        if (proc.exitCode !== null) break;
        await Bun.sleep(100);
      }
    }
    assert(text, `${date}: the binary did not answer`);
    results[date] = text;
  }
  for (const [date, text] of Object.entries(results)) {
    assert.equal(
      text,
      "FULL=[s3cr3t] EMPTY=[] UNSET=undefined has=false",
      `${date}: a value reads as itself, an empty one as "", an unset one as undefined`,
    );
  }
  console.log("A bound secret reads its value, an empty one reads the empty string and an unset one reads undefined");
} finally {
  for (const p of procs) p.kill(9);
  rmSync(work, { recursive: true, force: true });
}
