import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { compileNative } from "./native-compile";
import { preludePath, TRANSPORT_MARKER, transportPath, wrapNativeFetchHandler } from "../src/wrap";

// A standalone binary listens on 127.0.0.1 unless SB_HOST says otherwise ("*" or "all": every interface).
const handler = `export default {fetch() { return new Response("up"); }};`;

function freePort(): number {
  const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = listener.port;
  listener.stop(true);
  return port;
}

/** A non-loopback IPv4 address of this machine, when it has one (a CI container usually does). */
function lanAddress(): string | undefined {
  for (const list of Object.values(networkInterfaces()))
    for (const entry of list ?? []) if (entry.family === "IPv4" && !entry.internal) return entry.address;
  return undefined;
}

const workdir = await mkdtemp(join(tmpdir(), "sb-native-listen-host-"));
let server: ReturnType<typeof Bun.spawn> | undefined;

async function start(binary: string, env: Record<string, string>): Promise<number> {
  const port = freePort();
  server = Bun.spawn([binary], {
    cwd: workdir,
    env: { ...process.env, SB_HOST: "", ...env, PORT: String(port) },
    stdout: "ignore",
    stderr: "pipe",
  });
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(500) });
      if (response.status === 200) return port;
    } catch {
      if (server.exitCode !== null) break;
      await Bun.sleep(100);
    }
  }
  throw new Error(`the binary did not answer on 127.0.0.1:${port} (env ${JSON.stringify(env)})`);
}

async function stop() {
  if (!server) return;
  server.kill(9);
  await server.exited;
  server = undefined;
}

async function reaches(address: string, port: number): Promise<boolean> {
  try {
    const response = await fetch(`http://${address}:${port}/`, { signal: AbortSignal.timeout(1000) });
    return response.status === 200 && (await response.text()) === "up";
  } catch {
    return false;
  }
}

try {
  const [core, broker] = await Promise.all([readFile(preludePath, "utf8"), readFile(transportPath("broker"), "utf8")]);
  assert(core.includes(TRANSPORT_MARKER), "runtime prelude is missing its transport marker");
  const generated = join(workdir, "listen.generated.js");
  const binary = join(workdir, "listen-native");
  await writeFile(generated, wrapNativeFetchHandler(handler, core.replace(TRANSPORT_MARKER, broker)));
  await compileNative({ generated, binary, dir: workdir });

  const lan = lanAddress();

  // Default: loopback only.
  let port = await start(binary, {});
  if (lan) assert.equal(await reaches(lan, port), false, `the default listener answered on ${lan}`);
  await stop();

  // SB_HOST=127.0.0.1 is the default spelled out.
  port = await start(binary, { SB_HOST: "127.0.0.1" });
  if (lan) assert.equal(await reaches(lan, port), false, `SB_HOST=127.0.0.1 answered on ${lan}`);
  await stop();

  // SB_HOST=* and SB_HOST=all: every interface.
  for (const value of ["*", "all"]) {
    port = await start(binary, { SB_HOST: value });
    if (lan) assert.equal(await reaches(lan, port), true, `SB_HOST=${value} did not answer on ${lan}`);
    await stop();
  }

  // A literal address binds just that one.
  if (lan) {
    const lanPort = freePort();
    server = Bun.spawn([binary], {
      cwd: workdir,
      env: { ...process.env, SB_HOST: lan, PORT: String(lanPort) },
      stdout: "ignore",
      stderr: "ignore",
    });
    for (let attempt = 0; attempt < 50 && !(await reaches(lan, lanPort)); attempt++) await Bun.sleep(100);
    assert.equal(await reaches(lan, lanPort), true, `SB_HOST=${lan} did not answer on ${lan}`);
    assert.equal(await reaches("127.0.0.1", lanPort), false, `SB_HOST=${lan} answered on 127.0.0.1`);
    await stop();
  }
  console.log(
    `Native standalone listens on loopback by default and on every interface for SB_HOST=*${lan ? "" : " (no LAN address here: the non-loopback checks were skipped)"}`,
  );
} finally {
  await stop();
  await rm(workdir, { recursive: true, force: true });
}
