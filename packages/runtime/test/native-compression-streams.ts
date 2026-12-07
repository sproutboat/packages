import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync, deflateSync, deflateRawSync, inflateSync, inflateRawSync } from "node:zlib";
import { compileNative } from "./native-compile";
import { preludePath, TRANSPORT_MARKER, transportPath, wrapNativeFetchHandler } from "../src/wrap";

// Hand mode is the shape that used to hang: write and close before anything reads.
const handler = `const SMALL = new TextEncoder().encode("hello hello hello hello");
function big() { const b = new Uint8Array(1024 * 1024); for (let i = 0; i < b.length; i++) b[i] = (i * 7 + 3) & 255; return b; }
async function pack(format, input, mode) {
  if (mode === "pipe") {
    const chunks = [];
    const reader = ReadableStream.from([input]).pipeThrough(new CompressionStream(format)).getReader();
    for (;;) { const part = await reader.read(); if (part.done) break; chunks.push(part.value); }
    return chunks;
  }
  const cs = new CompressionStream(format);
  const writer = cs.writable.getWriter();
  await writer.write(input);
  await writer.close();
  const reader = cs.readable.getReader(); const chunks = [];
  for (;;) { const part = await reader.read(); if (part.done) break; chunks.push(part.value); }
  return chunks;
}
async function unpack(format, data) {
  const ds = new DecompressionStream(format);
  const writer = ds.writable.getWriter();
  await writer.write(data);
  await writer.close();
  const reader = ds.readable.getReader(); const chunks = [];
  for (;;) { const part = await reader.read(); if (part.done) break; chunks.push(part.value); }
  let n = 0; for (const c of chunks) n += c.length;
  const out = new Uint8Array(n); let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}
function hex(bytes) { let s = ""; for (let i = 0; i < bytes.length; i++) s += (bytes[i] < 16 ? "0" : "") + bytes[i].toString(16); return s; }
export default { async fetch(request) {
  const url = new URL(request.url);
  const format = url.searchParams.get("format") || "gzip";
  const size = url.searchParams.get("n") === "big" ? "big" : "small";
  const mode = url.searchParams.get("mode") === "pipe" ? "pipe" : "hand";
  const input = size === "big" ? big() : SMALL;
  if (url.pathname === "/health") return new Response("ok");
  if (url.pathname === "/pack") {
    const chunks = await pack(format, input, mode);
    let n = 0; for (const c of chunks) n += c.length;
    const out = new Uint8Array(n); let at = 0;
    for (const c of chunks) { out.set(c, at); at += c.length; }
    return new Response(hex(out));
  }
  if (url.pathname === "/unpack") {
    const out = await unpack(format, new Uint8Array(await request.arrayBuffer()));
    return new Response(String(out.length) + ":" + hex(out.subarray(0, 32)));
  }
  return new Response("not found", { status: 404 });
} };`;

function freePort(): number {
  const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = listener.port;
  listener.stop(true);
  return port;
}

function fromHex(text: string): Uint8Array {
  return new Uint8Array(text.match(/../g)?.map((pair) => parseInt(pair, 16)) ?? []);
}

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function small(): Uint8Array {
  return new TextEncoder().encode("hello hello hello hello");
}

function big(): Uint8Array {
  const bytes = new Uint8Array(1024 * 1024);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 7 + 3) & 255;
  return bytes;
}

const workdir = await mkdtemp(join(tmpdir(), "sb-native-compression-streams-"));
let server: ReturnType<typeof Bun.spawn> | undefined;
const formats = ["gzip", "deflate", "deflate-raw"] as const;
const zlib = { gzip: gunzipSync, deflate: inflateSync, "deflate-raw": inflateRawSync } as const;
const zlibCompress = { gzip: gzipSync, deflate: deflateSync, "deflate-raw": deflateRawSync } as const;
try {
  const [core, broker] = await Promise.all([readFile(preludePath, "utf8"), readFile(transportPath("broker"), "utf8")]);
  assert(core.includes(TRANSPORT_MARKER), "runtime prelude is missing its transport marker");
  const prelude = core.replace(TRANSPORT_MARKER, broker);
  const generated = join(workdir, "compression.generated.js");
  const binary = join(workdir, "compression-native");
  await writeFile(generated, wrapNativeFetchHandler(handler, prelude));
  await rm(binary, { force: true });

  await compileNative({ generated, binary, dir: workdir });

  const port = freePort();
  server = Bun.spawn([binary], {
    cwd: workdir,
    env: { ...process.env, PORT: String(port) },
    stdout: "ignore",
    stderr: "inherit",
  });
  const get = async (path: string, timeout: number): Promise<string> => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(timeout) });
    assert.equal(response.status, 200, `${path} answered ${response.status}`);
    return response.text();
  };
  const post = async (path: string, body: Uint8Array, timeout: number): Promise<string> => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: "POST",
      body,
      signal: AbortSignal.timeout(timeout),
    });
    assert.equal(response.status, 200, `${path} answered ${response.status}`);
    return response.text();
  };
  for (let attempt = 0; ; attempt++) {
    try {
      assert.equal(await get("/health", 500), "ok");
      break;
    } catch {
      if (server.exitCode !== null) throw new Error("compiled compression handler exited");
      assert(attempt < 100, "compiled compression handler did not start");
      await Bun.sleep(100);
    }
  }

  for (const format of formats) {
    for (const [name, input] of [
      ["small", small()],
      ["big", big()],
    ] as const) {
      for (const mode of ["hand", "pipe"] as const) {
        // 5 s: before the fix this request never answered, because write and close waited for a read.
        const packed = fromHex(await get(`/pack?format=${format}&n=${name}&mode=${mode}`, 5000));
        assert.deepEqual(
          new Uint8Array(zlib[format](packed)),
          input,
          `${format} ${name} ${mode}: zlib does not decode the output`,
        );
        const inflated = await post(`/unpack?format=${format}`, packed, 60_000);
        assert.equal(
          inflated,
          `${input.length}:${[...input.subarray(0, 32)].map((b) => b.toString(16).padStart(2, "0")).join("")}`,
          `${format} ${name}: decompression differs`,
        );
        const fromZlib = await post(`/unpack?format=${format}`, new Uint8Array(zlibCompress[format](input)), 60_000);
        assert.equal(fromZlib, inflated, `${format} ${name}: zlib input decompresses to other bytes`);
      }
    }
  }

  // The reported shape on its own: one 1 MiB write, close, then read, with nobody reading before close.
  const written = fromHex(await get(`/pack?format=gzip&n=big&mode=hand`, 5000));
  assert.deepEqual(new Uint8Array(gunzipSync(written)), big(), "gzip 1 MiB write-close-read");

  const gzip = fromHex(await get(`/pack?format=gzip&n=small&mode=hand`, 5000));
  assert.deepEqual([...gzip.subarray(0, 4)], [0x1f, 0x8b, 8, 0], "gzip header");
  assert.deepEqual([...gzip.subarray(4, 8)], [0, 0, 0, 0], "gzip mtime");
  assert.deepEqual([...gzip.subarray(8, 10)], [0, 0xff], "gzip XFL and OS");
  const deflate = fromHex(await get(`/pack?format=deflate&n=small&mode=hand`, 5000));
  assert.deepEqual([...deflate.subarray(0, 2)], [0x78, 0x9c], "zlib header");
  const raw = fromHex(await get(`/pack?format=deflate-raw&n=small&mode=hand`, 5000));
  // Pinned: the encoder is deterministic, so a change here means the buffering fix altered bytes, not timing.
  assert.equal(toHex(gzip), "1f8b08000000000000ffca48cdc9c957c020010300e3513d8d17000000", "gzip bytes");
  assert.equal(toHex(deflate), "789cca48cdc9c957c020010300680308b1", "deflate bytes");
  assert.equal(toHex(raw), "ca48cdc9c957c020010300", "deflate-raw bytes");
  console.log(
    "Native CompressionStream/DecompressionStream pass gzip, deflate and deflate-raw, both directions, hand and pipe, small and 1 MiB",
  );
} finally {
  if (server) {
    server.kill(9);
    await server.exited;
  }
  await rm(workdir, { recursive: true, force: true });
}
