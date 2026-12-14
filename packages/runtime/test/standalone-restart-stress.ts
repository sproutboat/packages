import {
  chmodSync,
  closeSync,
  copyFileSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  mkdirSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const USAGE =
  "Usage: bun packages/runtime/test/standalone-restart-stress.ts BINARY --mode MODE [--restarts N] [--keepalive N] [--fresh N] [--writes]";

type Mode = "overlap" | "stop-start" | "systemd" | "usr2";

type CliArgs = {
  binary: string;
  mode: Mode;
  restarts: number;
  keepalive: number;
  fresh: number;
  writes: boolean;
  freshDelayMs: number;
  settleMs: number;
  env: string[];
};

type Spawned = ReturnType<typeof Bun.spawn>;
type Failure = { t: number; kind: string; error: string };
type RawResponse = { status: number; body: Buffer; willClose: boolean };
type SctlResult = { code: number; stderr: string };
type StressSignal = "SIGTERM" | "SIGKILL" | "SIGUSR2";

class FatalError extends Error {}

function failUsage(message: string): never {
  console.error(`${USAGE}\nstandalone-restart-stress.ts: error: ${message}`);
  process.exit(2);
}

function isMode(value: string): value is Mode {
  return value === "overlap" || value === "stop-start" || value === "systemd" || value === "usr2";
}

function parseIntArg(name: string, value: string): number {
  if (!/^[+-]?\d+$/.test(value)) failUsage(`argument ${name}: invalid int value: '${value}'`);
  return Number.parseInt(value, 10);
}

function parseFloatArg(name: string, value: string): number {
  if (value.trim() === "") failUsage(`argument ${name}: invalid float value: '${value}'`);
  const parsed = Number(value);
  if (Number.isNaN(parsed) || !Number.isFinite(parsed)) failUsage(`argument ${name}: invalid float value: '${value}'`);
  return parsed;
}

function parseArgs(argv: string[]): CliArgs {
  const parsed: Partial<CliArgs> = {
    restarts: 30,
    keepalive: 3,
    fresh: 3,
    writes: false,
    freshDelayMs: 3,
    settleMs: 250,
    env: [],
  };
  const positional: string[] = [];
  let i = 0;
  while (i < argv.length) {
    const arg = argv[i] ?? "";
    if (arg === "--writes") {
      parsed.writes = true;
      i += 1;
      continue;
    }
    if (arg === "-h" || arg === "--help") {
      console.log(USAGE);
      process.exit(0);
    }
    if (arg === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const name = eq === -1 ? arg : arg.slice(0, eq);
      if (name === "--writes") failUsage("argument --writes: ignored explicit argument");
      let value: string | undefined;
      if (eq !== -1) value = arg.slice(eq + 1);
      else {
        i += 1;
        value = argv[i];
        if (value === undefined) failUsage(`argument ${name}: expected one argument`);
      }
      if (name === "--mode") {
        if (!isMode(value))
          failUsage(
            `argument --mode: invalid choice: '${value}' (choose from 'overlap', 'stop-start', 'systemd', 'usr2')`,
          );
        parsed.mode = value;
      } else if (name === "--restarts") parsed.restarts = parseIntArg(name, value);
      else if (name === "--keepalive") parsed.keepalive = parseIntArg(name, value);
      else if (name === "--fresh") parsed.fresh = parseIntArg(name, value);
      else if (name === "--fresh-delay-ms") parsed.freshDelayMs = parseFloatArg(name, value);
      else if (name === "--settle-ms") parsed.settleMs = parseIntArg(name, value);
      else if (name === "--env") parsed.env?.push(value);
      else failUsage(`unrecognized arguments: ${arg}`);
      i += 1;
      continue;
    }
    if (arg.startsWith("-") && arg.length > 1) failUsage(`unrecognized arguments: ${arg}`);
    positional.push(arg);
    i += 1;
  }
  if (positional.length === 0) failUsage("the following arguments are required: binary");
  if (positional.length > 1) failUsage(`unrecognized arguments: ${positional.slice(1).join(" ")}`);
  if (parsed.mode === undefined) failUsage("the following arguments are required: --mode");
  const binary = positional[0] ?? "";
  return {
    binary,
    mode: parsed.mode,
    restarts: parsed.restarts ?? 30,
    keepalive: parsed.keepalive ?? 3,
    fresh: parsed.fresh ?? 3,
    writes: parsed.writes ?? false,
    freshDelayMs: parsed.freshDelayMs ?? 3,
    settleMs: parsed.settleMs ?? 250,
    env: parsed.env ?? [],
  };
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function errorLabel(error: Error): string {
  return `${error.name}: ${error.message.slice(0, 80)}`;
}

const REQUEST_TIMEOUT_MS = 20_000;

class HttpConn {
  private socket: net.Socket | null = null;
  private buffer: Buffer = Buffer.alloc(0);
  private ended = false;
  private error: Error | null = null;
  private wake: (() => void) | null = null;

  constructor(private readonly port: number) {}

  private notify(): void {
    const wake = this.wake;
    this.wake = null;
    if (wake !== null) wake();
  }

  private waitChange(timeoutMs: number): Promise<void> {
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.wake = null;
        rejectPromise(new Error("timed out"));
      }, timeoutMs);
      this.wake = () => {
        clearTimeout(timer);
        resolvePromise();
      };
    });
  }

  private takeError(): Error {
    const failure = this.error ?? new Error("socket error");
    this.error = null;
    return failure;
  }

  close(): void {
    const sock = this.socket;
    this.socket = null;
    this.ended = true;
    this.wake = null;
    if (sock !== null) sock.destroy();
  }

  private async connect(timeoutMs: number): Promise<void> {
    if (this.socket !== null && !this.ended && this.error === null) return;
    this.close();
    this.buffer = Buffer.alloc(0);
    this.ended = false;
    this.error = null;
    const sock = net.createConnection({ host: "127.0.0.1", port: this.port });
    this.socket = sock;
    sock.on("data", (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.notify();
    });
    sock.on("end", () => {
      this.ended = true;
      this.notify();
    });
    sock.on("close", () => {
      this.ended = true;
      this.notify();
    });
    sock.on("error", (err: Error) => {
      this.error = err;
      this.notify();
    });
    await new Promise<void>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        sock.destroy();
        rejectPromise(new Error("timed out"));
      }, timeoutMs);
      sock.once("connect", () => {
        clearTimeout(timer);
        resolvePromise();
      });
      sock.once("error", (err: Error) => {
        clearTimeout(timer);
        rejectPromise(err);
      });
    });
  }

  private async waitForBytes(count: number, timeoutMs: number): Promise<void> {
    while (this.buffer.length < count) {
      if (this.error !== null) throw this.takeError();
      if (this.ended) throw new Error(`IncompleteRead: got ${this.buffer.length} bytes, expected ${count}`);
      await this.waitChange(timeoutMs);
    }
  }

  private takeBytes(count: number): Buffer {
    const taken = this.buffer.subarray(0, count);
    this.buffer = this.buffer.subarray(count);
    return taken;
  }

  private async readLine(timeoutMs: number): Promise<string> {
    for (;;) {
      const idx = this.buffer.indexOf("\r\n");
      if (idx !== -1) {
        const line = this.buffer.subarray(0, idx).toString("latin1");
        this.buffer = this.buffer.subarray(idx + 2);
        return line;
      }
      if (this.error !== null) throw this.takeError();
      if (this.ended) throw new Error("IncompleteRead: incomplete chunked line");
      await this.waitChange(timeoutMs);
    }
  }

  private async readChunked(timeoutMs: number): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for (;;) {
      const sizeLine = await this.readLine(timeoutMs);
      const sizeText = (sizeLine.split(";")[0] ?? "").trim();
      const size = Number.parseInt(sizeText, 16);
      if (!Number.isFinite(size)) throw new Error(`InvalidChunkSize: ${sizeLine}`);
      if (size === 0) {
        for (;;) {
          const trailer = await this.readLine(timeoutMs);
          if (trailer === "") break;
        }
        return Buffer.concat(chunks);
      }
      await this.waitForBytes(size + 2, timeoutMs);
      chunks.push(Buffer.from(this.takeBytes(size)));
      this.takeBytes(2);
    }
  }

  private async readCloseDelimited(timeoutMs: number): Promise<Buffer> {
    for (;;) {
      if (this.error !== null) throw this.takeError();
      if (this.ended) break;
      await this.waitChange(timeoutMs);
    }
    const body = this.buffer;
    this.buffer = Buffer.alloc(0);
    return body;
  }

  async request(
    method: string,
    path: string,
    body: Buffer | null,
    timeoutMs = REQUEST_TIMEOUT_MS,
  ): Promise<RawResponse> {
    await this.connect(timeoutMs);
    const sock = this.socket;
    if (sock === null) throw new Error("connection closed");
    let head = `${method} ${path} HTTP/1.1\r\nHost: 127.0.0.1:${this.port}\r\nAccept-Encoding: identity\r\nConnection: keep-alive\r\n`;
    if (body !== null) head += `Content-Length: ${body.length}\r\n\r\n`;
    else head += "\r\n";
    const payload = body === null ? Buffer.from(head, "latin1") : Buffer.concat([Buffer.from(head, "latin1"), body]);
    sock.write(payload);

    let headerText = "";
    for (;;) {
      const idx = this.buffer.indexOf("\r\n\r\n");
      if (idx !== -1) {
        headerText = this.buffer.subarray(0, idx).toString("latin1");
        this.buffer = this.buffer.subarray(idx + 4);
        break;
      }
      if (this.error !== null) throw this.takeError();
      if (this.ended) throw new Error("Remote end closed connection without response");
      await this.waitChange(timeoutMs);
    }
    const lines = headerText.split("\r\n");
    const statusLine = lines[0] ?? "";
    const match = /^HTTP\/(\d\.\d) (\d{3})/.exec(statusLine);
    if (match === null) throw new Error(`BadStatusLine: ${statusLine}`);
    const version = `HTTP/${match[1] ?? "1.1"}`;
    const status = Number.parseInt(match[2] ?? "0", 10);
    const headers = new Map<string, string>();
    for (const line of lines.slice(1)) {
      const colon = line.indexOf(":");
      if (colon <= 0) continue;
      const name = line.slice(0, colon).trim().toLowerCase();
      const value = line.slice(colon + 1).trim();
      const existing = headers.get(name);
      headers.set(name, existing === undefined ? value : `${existing}, ${value}`);
    }
    const connection = headers.get("connection") ?? "";
    const connectionTokens = connection
      .toLowerCase()
      .split(",")
      .map((token) => token.trim());
    const chunked = (headers.get("transfer-encoding") ?? "")
      .toLowerCase()
      .split(",")
      .map((token) => token.trim())
      .includes("chunked");
    const contentLengthHeader = headers.get("content-length");

    let bodyBytes: Buffer;
    let closeDelimited = false;
    if ((status >= 100 && status < 200) || status === 204 || status === 304) {
      bodyBytes = Buffer.alloc(0);
    } else if (chunked) {
      bodyBytes = await this.readChunked(timeoutMs);
    } else if (contentLengthHeader !== undefined) {
      const length = Number.parseInt(contentLengthHeader, 10);
      if (!Number.isFinite(length) || length < 0) throw new Error(`InvalidContentLength: ${contentLengthHeader}`);
      await this.waitForBytes(length, timeoutMs);
      bodyBytes = Buffer.from(this.takeBytes(length));
    } else {
      closeDelimited = true;
      bodyBytes = await this.readCloseDelimited(timeoutMs);
    }

    let willClose = closeDelimited;
    if (version === "HTTP/1.0") {
      if (!connectionTokens.includes("keep-alive")) willClose = true;
    } else if (connectionTokens.includes("close")) {
      willClose = true;
    }
    return { status, body: bodyBytes, willClose };
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const binary = resolve(args.binary);
  const scratch = mkdtempSync(join(tmpdir(), "sb-restart-"));
  const installed = join(scratch, "app");
  copyFileSync(binary, installed);
  chmodSync(installed, 0o755);
  const dataDir = join(scratch, "data");
  mkdirSync(dataDir);

  const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = listener.port;
  listener.stop(true);

  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  env.PORT = String(port);
  env.SB_DATA_DIR = dataDir;
  for (const item of args.env) {
    const eq = item.indexOf("=");
    const key = eq === -1 ? item : item.slice(0, eq);
    env[key] = eq === -1 ? "" : item.slice(eq + 1);
  }

  let stop = false;
  const stats = { ok: 0, retried: 0, writesAcked: 0 };
  const failures: Failure[] = [];
  const latencies: number[] = [];
  let tStart = performance.now();

  const noteFailure = (kind: string, error: string): void => {
    failures.push({ t: roundTo((performance.now() - tStart) / 1000, 3), kind, error });
  };

  const oneRequest = async (
    conn: HttpConn,
    write: boolean,
  ): Promise<{ status: number; body: string; willClose: boolean }> => {
    const started = performance.now();
    const res = write ? await conn.request("POST", "/w", Buffer.from("x")) : await conn.request("GET", "/x", null);
    latencies.push((performance.now() - started) / 1000);
    return { status: res.status, body: res.body.toString("utf8"), willClose: res.willClose };
  };

  const record = (status: number, body: string, write: boolean, kind: string): void => {
    if (status === 200 || (write && status === 201)) {
      stats.ok += 1;
      if (write) stats.writesAcked += 1;
    } else {
      noteFailure(kind, `status ${status} ${body.slice(0, 40)}`);
    }
  };

  const freshLoader = async (index: number): Promise<void> => {
    let n = 0;
    while (!stop) {
      await sleepMs(args.freshDelayMs);
      n += 1;
      const write = args.writes && (n + index) % 2 === 0;
      const conn = new HttpConn(port);
      try {
        const { status, body } = await oneRequest(conn, write);
        record(status, body, write, "fresh");
      } catch (error) {
        noteFailure("fresh", error instanceof Error ? errorLabel(error) : String(error).slice(0, 80));
      } finally {
        conn.close();
      }
    }
  };

  const keepaliveLoader = async (index: number): Promise<void> => {
    let conn: HttpConn | null = null;
    let n = 0;
    while (!stop) {
      n += 1;
      const write = args.writes && (n + index) % 2 === 0;
      const reused = conn !== null;
      if (conn === null) conn = new HttpConn(port);
      const active = conn;
      try {
        const { status, body, willClose } = await oneRequest(active, write);
        if (willClose) {
          active.close();
          conn = null;
        }
        record(status, body, write, "keepalive");
      } catch (error) {
        active.close();
        conn = null;
        if (!reused || write) {
          const label = error instanceof Error ? errorLabel(error) : String(error).slice(0, 80);
          noteFailure("keepalive", (reused ? "write on reused connection: " : "new connection: ") + label);
          continue;
        }
        const retryConn = new HttpConn(port);
        try {
          const { status, body } = await oneRequest(retryConn, false);
          stats.retried += 1;
          record(status, body, false, "keepalive");
        } catch (retryError) {
          const label = retryError instanceof Error ? errorLabel(retryError) : String(retryError).slice(0, 80);
          noteFailure("keepalive", "retry failed: " + label);
        } finally {
          retryConn.close();
        }
      }
    }
  };

  const conntrack = (): number => {
    try {
      return Number.parseInt(readFileSync("/proc/sys/net/netfilter/nf_conntrack_count", "utf8"), 10);
    } catch {
      return 0;
    }
  };

  const waitReady = async (timeoutSec = 10): Promise<boolean> => {
    const deadline = performance.now() + timeoutSec * 1000;
    while (performance.now() < deadline) {
      const conn = new HttpConn(port);
      try {
        const res = await conn.request("GET", "/x", null, 2000);
        if (res.status === 200) return true;
      } catch {
        /* not ready yet */
      } finally {
        conn.close();
      }
      await sleepMs(50);
    }
    return false;
  };

  const procs: Spawned[] = [];
  const logFds: number[] = [];
  const unit = `sbrs-${process.pid}`;
  const unitDir = join(homedir(), ".config/systemd/user");
  let logN = 0;

  const spawnProcess = (extraEnv?: Record<string, string>): Spawned => {
    logN += 1;
    const fd = openSync(join(scratch, `run${logN}.log`), "w");
    logFds.push(fd);
    const p = Bun.spawn([installed], {
      cwd: scratch,
      env: extraEnv === undefined ? env : { ...env, ...extraEnv },
      stdin: "ignore",
      stdout: fd,
      stderr: fd,
    });
    procs.push(p);
    return p;
  };

  const waitExited = async (p: Spawned, limitSec: number): Promise<boolean> => {
    if (p.exitCode !== null) return true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<boolean>((resolvePromise) => {
      timer = setTimeout(() => resolvePromise(false), limitSec * 1000);
    });
    const exited = await Promise.race([p.exited.then(() => true), timeout]);
    if (timer !== undefined) clearTimeout(timer);
    return exited;
  };

  const alivePid = (pid: number, child?: Spawned): boolean => {
    if (child !== undefined) return child.exitCode === null;
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const rest = stat
        .slice(stat.lastIndexOf(")") + 1)
        .trim()
        .split(/\s+/);
      return rest[0] !== "Z";
    } catch {
      return false;
    }
  };

  const replaceBinary = (): void => {
    const next = join(scratch, "app.new");
    copyFileSync(binary, next);
    chmodSync(next, 0o755);
    renameSync(next, installed);
  };

  const sctl = (...sctlArgs: string[]): SctlResult => {
    const result = Bun.spawnSync(["systemctl", "--user", ...sctlArgs], { stdout: "pipe", stderr: "pipe" });
    return { code: result.exitCode ?? -1, stderr: result.stderr.toString("utf8") };
  };

  const cleanupSignal = (pid: number, signal: StressSignal): void => {
    try {
      process.kill(pid, signal);
    } catch {
      /* already gone */
    }
  };

  const loaders: Promise<void>[] = [];
  const joinLoader = async (loader: Promise<void>): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolvePromise) => {
      timer = setTimeout(resolvePromise, 30_000);
    });
    await Promise.race([loader, timeout]);
    if (timer !== undefined) clearTimeout(timer);
  };

  let fatalMessage: string | null = null;
  let unexpected: Error | null = null;
  let summaryLine: string | null = null;
  let rowsInTable: number | undefined = undefined;
  let lost: number | string | null = null;
  const swapMs: number[] = [];
  let current: Spawned | null = null;
  let newestPid = 0;
  let conntrackAtStart: number | null = null;
  const seenLogs = new Set<string>();
  let exitBad = false;

  const partialSummary = (): string => {
    const partial = { mode: args.mode, binary, port };
    if (conntrackAtStart === null) return JSON.stringify(partial);
    return JSON.stringify({ ...partial, conntrack_at_start: conntrackAtStart });
  };

  try {
    while (conntrack() > 20000) await sleepMs(5000);
    conntrackAtStart = conntrack();

    if (args.mode === "systemd") {
      mkdirSync(unitDir, { recursive: true });
      writeFileSync(
        join(unitDir, `${unit}.socket`),
        `[Socket]\nListenStream=127.0.0.1:${port}\nBacklog=4096\nTriggerLimitIntervalSec=0\n`,
      );
      writeFileSync(
        join(unitDir, `${unit}.service`),
        `[Unit]\nRequires=${unit}.socket\n# A stress run restarts several times a second; the default limit (5 starts in 10 s) would fail the unit.\nStartLimitIntervalSec=0\n\n[Service]\nExecStart=${installed}\nWorkingDirectory=${scratch}\n` +
          `Environment=PORT=${port} SB_DATA_DIR=${dataDir}\n` +
          args.env.map((item) => `Environment=${item}\n`).join("") +
          "KillSignal=SIGTERM\nTimeoutStopSec=30\nMemoryMax=256M\nMemorySwapMax=0\n",
      );
      for (const step of [["daemon-reload"], ["start", `${unit}.socket`]]) {
        const r = sctl(...step);
        if (r.code !== 0) throw new FatalError(`systemctl ${step.join(" ")} failed: ${r.stderr}`);
      }
    } else {
      const first = spawnProcess();
      current = first;
      newestPid = first.pid;
    }

    if (!(await waitReady())) throw new FatalError("the binary did not answer GET /x");
    tStart = performance.now();
    for (let i = 0; i < args.fresh; i++) loaders.push(freshLoader(i));
    for (let i = 0; i < args.keepalive; i++) loaders.push(keepaliveLoader(i));
    await sleepMs(1000);

    for (let i = 0; i < args.restarts; i++) {
      const t0 = performance.now();
      if (args.mode === "overlap") {
        if (current === null) throw new FatalError("no running process");
        const old = current;
        const nxt = spawnProcess();
        await sleepMs(400);
        process.kill(old.pid, "SIGTERM");
        if (!(await waitExited(old, 15))) {
          noteFailure("restart", "old copy did not exit in 15 s");
          cleanupSignal(old.pid, "SIGKILL");
        }
        current = nxt;
      } else if (args.mode === "stop-start") {
        if (current === null) throw new FatalError("no running process");
        const old = current;
        process.kill(old.pid, "SIGTERM");
        if (!(await waitExited(old, 15))) {
          noteFailure("restart", "old copy did not exit in 15 s");
          cleanupSignal(old.pid, "SIGKILL");
        }
        current = spawnProcess();
      } else if (args.mode === "systemd") {
        replaceBinary();
        const r = sctl("restart", `${unit}.service`);
        if (r.code !== 0) noteFailure("restart", "systemctl restart: " + r.stderr.slice(0, 80));
      } else {
        if (current === null) throw new FatalError("no running process");
        const old = current;
        replaceBinary();
        const pid = newestPid;
        process.kill(pid, "SIGUSR2");
        const deadline = performance.now() + 15_000;
        newestPid = 0;
        const logfile = join(scratch, "run1.log");
        while (performance.now() < deadline && newestPid === 0) {
          let text = "";
          try {
            text = readFileSync(logfile, "utf8");
          } catch {
            text = "";
          }
          for (const line of text.split(/\r?\n/)) {
            if (line.includes("restart: started") && !seenLogs.has(line)) {
              seenLogs.add(line);
              const parsedPid = Number.parseInt(line.slice(line.lastIndexOf(" ") + 1), 10);
              if (Number.isFinite(parsedPid)) newestPid = parsedPid;
            }
          }
          if (newestPid === 0) await sleepMs(50);
        }
        if (newestPid === 0) {
          noteFailure("restart", "no successor started");
          break;
        }
        while (performance.now() < deadline && alivePid(pid, i === 0 ? old : undefined)) await sleepMs(20);
        if (!(await waitReady(10))) noteFailure("restart", "successor never answered");
      }
      swapMs.push(roundTo(performance.now() - t0, 0));
      await sleepMs(args.settleMs);
    }
    await sleepMs(1000);
    stop = true;
    for (const loader of loaders) await joinLoader(loader);

    if (args.writes) {
      const conn = new HttpConn(port);
      try {
        const res = await conn.request("GET", "/n", null);
        const text = res.body.toString("utf8").trim();
        if (!/^[+-]?\d+$/.test(text)) throw new Error(`invalid literal for int() with base 10: '${text}'`);
        rowsInTable = Number.parseInt(text, 10);
        lost = stats.writesAcked - rowsInTable;
      } catch (error) {
        lost = `could not read /n: ${error instanceof Error ? error.message : String(error)}`;
      } finally {
        conn.close();
      }
    }

    const sortedLatencies = [...latencies].sort((a, b) => a - b);
    const sortedSwaps = [...swapMs].sort((a, b) => a - b);
    const medianSwap = sortedSwaps.length === 0 ? 0 : (sortedSwaps[Math.floor(sortedSwaps.length / 2)] ?? 0);
    const maxSwap = sortedSwaps.length === 0 ? 0 : (sortedSwaps[sortedSwaps.length - 1] ?? 0);
    const count = sortedLatencies.length;
    const p50 = count === 0 ? 0 : roundTo((sortedLatencies[Math.floor(count / 2)] ?? 0) * 1000, 2);
    const p99 =
      count === 0 ? 0 : roundTo((sortedLatencies[Math.min(Math.trunc(count * 0.99), count - 1)] ?? 0) * 1000, 1);
    const maxLatency = count === 0 ? 0 : roundTo((sortedLatencies[count - 1] ?? 0) * 1000, 1);

    const summaryBody = {
      mode: args.mode,
      binary,
      port,
      conntrack_at_start: conntrackAtStart,
      rows_in_table: rowsInTable,
      restarts: args.restarts,
      swap_ms_median: medianSwap,
      swap_ms_max: maxSwap,
      requests_ok: stats.ok,
      reused_retried: stats.retried,
      writes_acked: stats.writesAcked,
      writes_unaccounted: lost,
      failed: failures.length,
      failures: failures.slice(0, 12),
      latency_ms: { p50, p99, max: maxLatency },
      seconds: roundTo((performance.now() - tStart) / 1000, 1),
      conntrack_at_end: conntrack(),
      loaders: { fresh: args.fresh, keepalive: args.keepalive },
    };
    summaryLine = JSON.stringify(summaryBody);
    exitBad = failures.length > 0 || (lost !== null && lost !== 0);
  } catch (error) {
    summaryLine = partialSummary();
    if (error instanceof FatalError) fatalMessage = error.message;
    else unexpected = error instanceof Error ? error : new Error(String(error));
  } finally {
    stop = true;
    for (const p of procs) {
      if (p.exitCode === null) cleanupSignal(p.pid, "SIGTERM");
    }
    if (args.mode === "usr2") {
      let logs: string[] = [];
      try {
        logs = readdirSync(scratch).filter((name) => name.startsWith("run") && name.endsWith(".log"));
      } catch {
        logs = [];
      }
      for (const name of logs) {
        let text = "";
        try {
          text = readFileSync(join(scratch, name), "utf8");
        } catch {
          continue;
        }
        for (const line of text.split(/\r?\n/)) {
          if (!line.includes("restart: started")) continue;
          const parsedPid = Number.parseInt(line.slice(line.lastIndexOf(" ") + 1), 10);
          if (Number.isFinite(parsedPid)) cleanupSignal(parsedPid, "SIGKILL");
        }
      }
    }
    if (args.mode === "systemd") {
      sctl("stop", `${unit}.service`, `${unit}.socket`);
      for (const ext of ["socket", "service"]) {
        rmSync(join(unitDir, `${unit}.${ext}`), { force: true });
      }
      sctl("daemon-reload");
    }
    await sleepMs(500);
    if (!process.env.KEEP_SCRATCH) rmSync(scratch, { recursive: true, force: true });
    for (const fd of logFds) {
      try {
        closeSync(fd);
      } catch {
        /* already closed */
      }
    }
  }

  if (summaryLine !== null) console.log(summaryLine);
  if (fatalMessage !== null) {
    console.error(fatalMessage);
    process.exitCode = 1;
    return;
  }
  if (unexpected !== null) throw unexpected;
  if (exitBad) process.exitCode = 1;
}

await main();
