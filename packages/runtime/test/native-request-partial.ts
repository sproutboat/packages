import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileNative } from "./native-compile";
import { preludePath, TRANSPORT_MARKER, transportPath, wrapNativeFetchHandler } from "../src/wrap";

// A request body read only in part (one chunk, then an answer or a throw) is dropped once the answer is complete: before 2026-12-08
// the standalone server kept the rest for the process's life (150-250 MB per 1,000 300 KB requests). A waitUntil reader still reads
// to the end, an echo streams, a client gone mid-read leaves nothing, and the keep-alive connection carries the next request.
const handler = `let waited = "none";
export default {async fetch(request, env, ctx) {
  const path = new URL(request.url).pathname;
  if (path === "/partial") {
    const { value } = await request.body.getReader().read();
    return new Response("partial:" + (value ? value.length : 0));
  }
  if (path === "/partial-late") {
    // The rest of the body has arrived by the time this answers.
    const { value } = await request.body.getReader().read();
    await new Promise((resolve) => setTimeout(resolve, 20));
    return new Response("late:" + (value ? value.length : 0));
  }
  if (path === "/throw-reading") {
    request.body.getReader().read();
    throw new Error("boom");
  }
  if (path === "/wait-text") {
    waited = "pending";
    ctx.waitUntil(request.text().then((t) => { waited = "bytes:" + t.length; }, (e) => { waited = "error:" + e.message; }));
    return new Response("ok");
  }
  if (path === "/wait-text-late") {
    // Bytes are already buffered when the reader starts, in the same turn as the answer.
    await new Promise((resolve) => setTimeout(resolve, 20));
    waited = "pending";
    ctx.waitUntil(request.text().then((t) => { waited = "bytes:" + t.length; }, (e) => { waited = "error:" + e.message; }));
    return new Response("ok");
  }
  if (path === "/waited") return new Response(waited);
  if (path === "/echo-transform") return new Response(request.body.pipeThrough(new TransformStream()));
  if (path === "/count") {
    const reader = request.body.getReader();
    let bytes = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.length;
    }
    return new Response("count:" + bytes);
  }
  if (path === "/ping") return new Response("pong");
  return new Response("no route " + path, { status: 404 });
}};`;

function freePort(): number {
  const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = listener.port;
  listener.stop(true);
  return port;
}

/** One keep-alive connection that sends a body in two writes (the head with 64 KiB, the rest a moment later). */
class Conn {
  private buf = Buffer.alloc(0);
  private waiting: (() => void) | null = null;
  private closed = false;
  socket!: Awaited<ReturnType<typeof Bun.connect>>;
  static async open(port: number): Promise<Conn> {
    const conn = new Conn();
    conn.socket = await Bun.connect({
      hostname: "127.0.0.1",
      port,
      socket: {
        data: (_s, data) => {
          conn.buf = Buffer.concat([conn.buf, data]);
          conn.waiting?.();
        },
        close: () => {
          conn.closed = true;
          conn.waiting?.();
        },
        drain: () => conn.waiting?.(),
        error: () => {
          conn.closed = true;
          conn.waiting?.();
        },
      },
    });
    return conn;
  }
  private async tick() {
    await new Promise<void>((resolve) => {
      this.waiting = resolve;
      setTimeout(resolve, 50);
    });
    this.waiting = null;
  }
  private async write(bytes: Uint8Array) {
    let at = 0;
    while (at < bytes.length) {
      if (this.closed) throw new Error("connection closed while sending");
      const n = this.socket.write(bytes.subarray(at));
      at += n;
      if (at < bytes.length) await this.tick();
    }
  }
  /** Sends the request; the body goes out in two parts so the server sees its head before the rest. */
  async request(path: string, body: Uint8Array): Promise<{ status: number; text: string }> {
    const head = `POST ${path} HTTP/1.1\r\nHost: x\r\nContent-Length: ${body.length}\r\n\r\n`;
    const first = Math.min(65536, body.length);
    await this.write(new TextEncoder().encode(head));
    await this.write(body.subarray(0, first));
    const rest = (async () => {
      await Bun.sleep(1);
      await this.write(body.subarray(first));
    })();
    const response = await this.response();
    await rest;
    return response;
  }
  async response(): Promise<{ status: number; text: string }> {
    for (;;) {
      const end = this.buf.indexOf("\r\n\r\n");
      if (end >= 0) {
        const head = this.buf.subarray(0, end).toString();
        const status = Number(head.split(" ")[1]);
        const length = Number(/content-length:\s*(\d+)/i.exec(head)?.[1] ?? -1);
        if (length >= 0 && this.buf.length >= end + 4 + length) {
          const text = this.buf.subarray(end + 4, end + 4 + length).toString();
          this.buf = this.buf.subarray(end + 4 + length);
          return { status, text };
        }
        if (length < 0) {
          if (!/transfer-encoding:\s*chunked/i.test(head))
            throw new Error(`no body framing in ${JSON.stringify(head)}`);
          // Chunked: the whole body once the last (empty) chunk is in.
          const parts: Buffer[] = [];
          let at = end + 4;
          let done = false;
          for (;;) {
            const line = this.buf.indexOf("\r\n", at);
            if (line < 0) break;
            const size = parseInt(this.buf.subarray(at, line).toString(), 16);
            if (this.buf.length < line + 2 + size + 2) break;
            if (size === 0) {
              at = line + 4;
              done = true;
              break;
            }
            parts.push(this.buf.subarray(line + 2, line + 2 + size));
            at = line + 2 + size + 2;
          }
          if (done) {
            const text = Buffer.concat(parts).toString("latin1");
            this.buf = this.buf.subarray(at);
            return { status, text };
          }
        }
      }
      if (this.closed) throw new Error(`connection closed; got ${JSON.stringify(this.buf.toString().slice(0, 200))}`);
      await this.tick();
    }
  }
  close() {
    this.socket.end();
  }
}

const BODY = 300 * 1024;
const body = new Uint8Array(BODY);
for (let i = 0; i < BODY; i++) body[i] = i % 251;

const workdir = await mkdtemp(join(tmpdir(), "sb-native-request-partial-"));
let server: ReturnType<typeof Bun.spawn> | undefined;
try {
  const [core, broker] = await Promise.all([readFile(preludePath, "utf8"), readFile(transportPath("broker"), "utf8")]);
  assert(core.includes(TRANSPORT_MARKER), "runtime prelude is missing its transport marker");
  const generated = join(workdir, "partial.generated.js");
  const binary = join(workdir, "partial-native");
  const source = wrapNativeFetchHandler(
    handler,
    core.replace(TRANSPORT_MARKER, broker),
    {},
    undefined,
    undefined,
    "2026-11-01",
  );
  await writeFile(generated, source);
  await compileNative({ generated, binary, dir: workdir });

  const port = freePort();
  const linux = process.platform === "linux";
  server = Bun.spawn([binary], {
    cwd: workdir,
    env: { ...process.env, PORT: String(port) },
    stdout: "ignore",
    stderr: "ignore",
  });
  let ready = false;
  for (let attempt = 0; attempt < 50 && !ready; attempt++) {
    try {
      ready =
        (await (await fetch(`http://127.0.0.1:${port}/ping`, { signal: AbortSignal.timeout(500) })).text()) === "pong";
    } catch {
      if (server.exitCode !== null) break;
      await Bun.sleep(100);
    }
  }
  assert(ready, "compiled handler did not start");
  const rss = async () =>
    Number(/VmRSS:\s+(\d+) kB/.exec(await readFile(`/proc/${server!.pid}/status`, "utf8"))?.[1] ?? 0) / 1024;

  const conn = await Conn.open(port);
  const round = async (path: string, expect: (r: { status: number; text: string }) => boolean) => {
    const r = await conn.request(path, body);
    assert(expect(r), `${path}: ${r.status} ${r.text.slice(0, 80)}`);
    // The next request on the same connection still parses: the dropped body's bytes were consumed.
    const ping = await conn.request("/count", new Uint8Array(70000));
    assert.equal(ping.text, "count:70000", `${path}: the next request on the connection`);
  };

  // The paths that read in part, then the ones that must keep working.
  const partial = (r: { text: string }) => /^partial:\d+$/.test(r.text) && r.text !== "partial:0";
  const late = (r: { text: string }) => /^late:\d+$/.test(r.text) && r.text !== "late:0";
  const threw = (r: { status: number }) => r.status === 500;
  for (let i = 0; i < 200; i++) {
    await round("/partial", partial);
    await round("/throw-reading", threw);
    await round("/partial-late", late);
  }
  const before = linux ? await rss() : 0;
  const N = 1000;
  for (let i = 0; i < N; i++) {
    await round("/partial", partial);
    await round("/throw-reading", threw);
    await round("/partial-late", late);
  }
  const after = linux ? await rss() : 0;
  console.log(
    linux
      ? `${N} each of /partial, /throw-reading and /partial-late (${BODY / 1024} KiB bodies, keep-alive): RSS ${before.toFixed(1)} -> ${after.toFixed(1)} MiB`
      : `${N} each of the partial reads answered (RSS is measured on Linux only)`,
  );
  // Before the fix: about +150 to +250 MiB per path per 1,000 requests.
  if (linux)
    assert(after - before < 16, `RSS grew ${(after - before).toFixed(1)} MiB over ${3 * N} partly read 300 KiB bodies`);

  // A ctx.waitUntil reader of a body still arriving at the answer reads all of it.
  const big = new Uint8Array(3 * 1024 * 1024 + 5).fill(7);
  for (const [route, sent] of [
    ["/wait-text", body],
    ["/wait-text-late", body],
    ["/wait-text-late", big],
  ] as const) {
    for (let i = 0; i < 20; i++) {
      assert.equal((await conn.request(route, sent)).text, "ok");
      let waited = "";
      for (let tries = 0; tries < 100; tries++) {
        waited = (await conn.request("/waited", new Uint8Array(1))).text;
        if (waited !== "pending") break;
        await Bun.sleep(5);
      }
      assert.equal(waited, `bytes:${sent.length}`, `ctx.waitUntil(request.text()) on ${route}, ${sent.length} bytes`);
    }
  }
  // An echo through a transform still streams the whole body.
  for (let i = 0; i < 20; i++) {
    const echoed = await conn.request("/echo-transform", body);
    assert.equal(echoed.status, 200);
    assert(Buffer.from(echoed.text, "latin1").equals(Buffer.from(body)), "the echo is the body, byte for byte");
  }
  console.log("ctx.waitUntil(request.text()) gets every byte; an echo through a TransformStream streams");
  conn.close();

  // A client that goes away with a read parked (the rest of the body never comes) leaves nothing behind.
  const abortBefore = linux ? await rss() : 0;
  for (let i = 0; i < 300; i++) {
    const gone = await Conn.open(port);
    const head = `POST /count HTTP/1.1\r\nHost: x\r\nContent-Length: ${BODY}\r\n\r\n`;
    gone.socket.write(new TextEncoder().encode(head));
    gone.socket.write(body.subarray(0, 65536));
    await Bun.sleep(2);
    gone.close();
  }
  await Bun.sleep(200);
  assert.equal(
    await (await fetch(`http://127.0.0.1:${port}/ping`)).text(),
    "pong",
    "the server answers after the aborts",
  );
  if (linux) {
    const abortAfter = await rss();
    console.log(
      `300 clients gone mid-body with a read parked: RSS ${abortBefore.toFixed(1)} -> ${abortAfter.toFixed(1)} MiB`,
    );
    assert(
      abortAfter - abortBefore < 8,
      `RSS grew ${(abortAfter - abortBefore).toFixed(1)} MiB over 300 aborted reads`,
    );
  }
} finally {
  if (server) {
    server.kill(9);
    await server.exited;
  }
  await rm(workdir, { recursive: true, force: true });
}
