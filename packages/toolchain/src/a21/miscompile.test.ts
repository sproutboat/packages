import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { extractPatchedTree } from "./patched-tree";

// Three miscompiles the control-plane spike found on Porffor alpha 22 (postgres.js and drizzle-orm
// run into all three; still there on alpha 23 to 26, the stock repros fail on all three). Each program is
// compiled to a native binary with the shipped patched tree.

// The review of PR #352 (architecture-review-20261212/152) found no typed array coverage here, while
// that PR rewrites every element read and store. The program below is the same JS run under node and
// bun; TYPED_ARRAY_EXPECTED is its output on both (node 26.5.1, bun 1.4.4), not hand-written.
const TYPED_ARRAY_KINDS = [
  "Int8Array",
  "Uint8Array",
  "Uint8ClampedArray",
  "Int16Array",
  "Uint16Array",
  "Int32Array",
  "Uint32Array",
  "Float32Array",
  "Float64Array",
  "BigInt64Array",
  "BigUint64Array",
] as const;

function typedArrayProgram(): string {
  // Top-level blocks, not functions: functions with the same body get merged into one shared
  // dispatch (patch 0011), which makes the receiver unknown again.
  const monoBlocks = TYPED_ARRAY_KINDS.map((kind) => {
    const big = kind.startsWith("Big");
    const init = big ? "1n, 2n, 3n, 4n" : "1, 2, 3, 4";
    const value = big ? "5n" : "259.5";
    return `{
  const a = new ${kind}([ ${init} ]);
  const reads = idxs.map(k => fmt(a[k])).join(",");
  const writes = idxs.map(k => {
    const c = new ${kind}([ ${init} ]);
    c[k] = ${value};
    return fmt(c[k]) + "|" + [ ...c ].map(fmt).join(",");
  }).join(" ");
  let calls = 0;
  a[1] = { valueOf() { calls++; return ${value}; } };
  a[9] = { valueOf() { calls++; return ${value}; } };
  a[1.5] = { valueOf() { calls++; return ${value}; } };
  p("MONO", reads + " " + writes + " " + calls + " " + fmt(a[1]));
}`;
  }).join("\n");
  const polyCalls = TYPED_ARRAY_KINDS.map((kind) => `poly(${kind}, ${kind.startsWith("Big")});`).join("\n");
  return `const out = [];
const p = (...a) => out.push(a.join(" "));
const fmt = v => v === undefined ? "u" : typeof v === "bigint" ? v + "n" : v !== v ? "NaN" : (v === 0 && 1 / v < 0) ? "-0" : String(v);
function get(a, i) { return a[i]; }
function set(a, i, v) { a[i] = v; }
// keep the sites polymorphic: a plain array and an object pass through them first
get([ 1 ], 0); set([ 1 ], 0, 1); get({ 0: 1 }, 0); set({}, 0, 1);
const idxs = [ 0, 3, 4, NaN, -0, 1.5, -1, 2 ** 32 ];

// the same unknown-receiver site over every element kind
function poly(C, big) {
  const init = big ? [ 1n, 2n, 3n, 4n ] : [ 1, 2, 3, 4 ];
  const V = big ? 5n : 259.5;
  const a = new C(init);
  p("P-read", C.name, idxs.map(k => fmt(get(a, k))).join(","));
  p("P-write", C.name, idxs.map(k => {
    const c = new C(init);
    set(c, k, V);
    return fmt(get(c, k)) + "|" + [ ...c ].map(fmt).join(",");
  }).join(" "));
  let calls = 0;
  set(a, 1, { valueOf() { calls++; return V; } });
  const c1 = calls;
  set(a, 9, { valueOf() { calls++; return V; } });
  const c2 = calls;
  set(a, 1.5, { valueOf() { calls++; return V; } });
  p("VO", C.name, c1, c2, calls, fmt(get(a, 1)));
  const n = C.BYTES_PER_ELEMENT;
  const buf = new ArrayBuffer(64);
  const full = new C(buf), s = full.subarray(1, 3), o = new C(buf, 8, 2);
  set(s, 0, big ? 5n : 5); set(s, 1, big ? 6n : 6); set(s, 2, big ? 7n : 7);
  set(o, 0, big ? 8n : 8); set(o, 1, big ? 9n : 9); set(o, 2, big ? 10n : 10);
  p("SUB", C.name, [ get(s, 0), get(s, 1), get(s, 2), get(o, 0), get(o, 1), get(o, 2) ].map(fmt).join(","), [ ...full ].slice(0, 8 / n + 3).map(fmt).join(","));
  const db = new ArrayBuffer(8 * n);
  const d = new C(db), ds = d.subarray(2, 4), dobj = new C(db, 4 * n, 2);
  set(d, 1, big ? 11n : 11); set(ds, 0, big ? 22n : 22); set(dobj, 0, big ? 33n : 33);
  const copy = db.transfer();
  set(d, 1, big ? 99n : 99); set(ds, 0, big ? 99n : 99); set(dobj, 0, big ? 99n : 99);
  p("DET", C.name, [ get(d, 1), get(ds, 0), get(dobj, 0) ].map(fmt).join(","), [ ...new C(copy) ].map(fmt).join(","));
  const vb = new ArrayBuffer(4 * n);
  const view = new C(vb);
  set(view, 1, big ? 5n : 5);
  let detached;
  let detachCalls = 0;
  set(view, 1, { valueOf() { detachCalls++; detached = vb.transfer(); return big ? 77n : 77; } });
  p("VDET", C.name, detachCalls, fmt(get(view, 1)), [ ...new C(detached) ].map(fmt).join(","));
  const rb = new ArrayBuffer(8 * n, { maxByteLength: 16 * n });
  const t = new C(rb), f = new C(rb, 2 * n, 4), lt = new C(rb, 2 * n);
  let shrinks = 0;
  set(t, 6, { valueOf() { shrinks++; rb.resize(4 * n); return big ? 66n : 66; } });
  set(f, 1, { valueOf() { shrinks++; rb.resize(3 * n); return big ? 55n : 55; } });
  p("RAB", C.name, shrinks, t.length, f.length, lt.length, [ get(t, 2), get(f, 0), get(lt, 0), get(t, 6) ].map(fmt).join(","));
  rb.resize(8 * n);
  set(f, 3, big ? 9n : 9); set(lt, 5, big ? 8n : 8); set(t, 12, big ? 1n : 1);
  p("RAB2", C.name, [ ...t ].map(fmt).join(","), lt.length, fmt(get(lt, 5)), fmt(get(t, 12)));
  rb.resize(12 * n);
  set(t, 11, big ? 4n : 4);
  p("RAB3", C.name, t.length, fmt(get(t, 11)), fmt(get(lt, 9)));
  rb.resize(2 * n);
  p("RAB4", C.name, f.length, lt.length, [ get(f, 0), get(lt, 0), get(t, 1) ].map(fmt).join(","));
  const nb = rb.transfer();
  set(t, 0, big ? 3n : 3);
  p("RAB5", C.name, t.length, fmt(get(t, 0)), [ ...new C(nb) ].map(fmt).join(","));
  if (typeof SharedArrayBuffer === "function") {
    const sab = new SharedArrayBuffer(2 * n, { maxByteLength: 8 * n });
    const g = new C(sab);
    set(g, 3, big ? 1n : 1);
    sab.grow(4 * n);
    set(g, 3, big ? 2n : 2);
    p("SAB", C.name, g.length, fmt(get(g, 3)));
  }
}

${polyCalls}

function m_f32_rounding() {
  const a = new Float32Array(6);
  const vs = [ 16777217, 0.1, 3.4028235677973366e38, 3.4028236e38, 1e-46, 1.4e-45 ];
  const r = [];
  for (const v of vs) { a[0] = v; r.push(fmt(a[0])); }
  return r.join(",");
}
function m_u8c_rounding() {
  const a = new Uint8ClampedArray(11);
  const vs = [ 0.5, 1.5, 2.5, 3.5, 254.5, 255.5, -0.5, Infinity, -Infinity, NaN, 256 ];
  const r = [];
  for (const v of vs) { a[0] = v; r.push(fmt(a[0])); }
  return r.join(",");
}

${monoBlocks}
p("F32-rounding", m_f32_rounding());
p("U8C-rounding", m_u8c_rounding());
const u8c = new Uint8ClampedArray(1);
const u8cOut = [];
for (const v of [ 0.5, 1.5, 2.5, 3.5, 254.5, 255.5, -0.5, Infinity, -Infinity, NaN, 256 ]) { set(u8c, 0, v); u8cOut.push(fmt(get(u8c, 0))); }
p("U8C-poly", u8cOut.join(","));
console.log(out.join("\\n"));
`;
}

const TYPED_ARRAY_EXPECTED = `P-read Int8Array 1,4,u,u,1,u,u,u
P-write Int8Array 3|3,2,3,4 3|1,2,3,3 u|1,2,3,4 u|1,2,3,4 3|3,2,3,4 u|1,2,3,4 u|1,2,3,4 u|1,2,3,4
VO Int8Array 1 2 3 3
SUB Int8Array 5,6,u,8,9,u 0,5,6,0,0,0,0,0,8,9,0
DET Int8Array u,u,u 0,11,22,0,33,0,0,0
VDET Int8Array 1 u 0,5,0,0
RAB Int8Array 2 3 0 1 0,u,0,u
RAB2 Int8Array 0,0,0,0,0,9,0,8 6 8 u
RAB3 Int8Array 12 4 4
RAB4 Int8Array 0 0 u,u,0
RAB5 Int8Array 0 u 0,0
SAB Int8Array 4 2
P-read Uint8Array 1,4,u,u,1,u,u,u
P-write Uint8Array 3|3,2,3,4 3|1,2,3,3 u|1,2,3,4 u|1,2,3,4 3|3,2,3,4 u|1,2,3,4 u|1,2,3,4 u|1,2,3,4
VO Uint8Array 1 2 3 3
SUB Uint8Array 5,6,u,8,9,u 0,5,6,0,0,0,0,0,8,9,0
DET Uint8Array u,u,u 0,11,22,0,33,0,0,0
VDET Uint8Array 1 u 0,5,0,0
RAB Uint8Array 2 3 0 1 0,u,0,u
RAB2 Uint8Array 0,0,0,0,0,9,0,8 6 8 u
RAB3 Uint8Array 12 4 4
RAB4 Uint8Array 0 0 u,u,0
RAB5 Uint8Array 0 u 0,0
SAB Uint8Array 4 2
P-read Uint8ClampedArray 1,4,u,u,1,u,u,u
P-write Uint8ClampedArray 255|255,2,3,4 255|1,2,3,255 u|1,2,3,4 u|1,2,3,4 255|255,2,3,4 u|1,2,3,4 u|1,2,3,4 u|1,2,3,4
VO Uint8ClampedArray 1 2 3 255
SUB Uint8ClampedArray 5,6,u,8,9,u 0,5,6,0,0,0,0,0,8,9,0
DET Uint8ClampedArray u,u,u 0,11,22,0,33,0,0,0
VDET Uint8ClampedArray 1 u 0,5,0,0
RAB Uint8ClampedArray 2 3 0 1 0,u,0,u
RAB2 Uint8ClampedArray 0,0,0,0,0,9,0,8 6 8 u
RAB3 Uint8ClampedArray 12 4 4
RAB4 Uint8ClampedArray 0 0 u,u,0
RAB5 Uint8ClampedArray 0 u 0,0
SAB Uint8ClampedArray 4 2
P-read Int16Array 1,4,u,u,1,u,u,u
P-write Int16Array 259|259,2,3,4 259|1,2,3,259 u|1,2,3,4 u|1,2,3,4 259|259,2,3,4 u|1,2,3,4 u|1,2,3,4 u|1,2,3,4
VO Int16Array 1 2 3 259
SUB Int16Array 5,6,u,8,9,u 0,5,6,0,8,9,0
DET Int16Array u,u,u 0,11,22,0,33,0,0,0
VDET Int16Array 1 u 0,5,0,0
RAB Int16Array 2 3 0 1 0,u,0,u
RAB2 Int16Array 0,0,0,0,0,9,0,8 6 8 u
RAB3 Int16Array 12 4 4
RAB4 Int16Array 0 0 u,u,0
RAB5 Int16Array 0 u 0,0
SAB Int16Array 4 2
P-read Uint16Array 1,4,u,u,1,u,u,u
P-write Uint16Array 259|259,2,3,4 259|1,2,3,259 u|1,2,3,4 u|1,2,3,4 259|259,2,3,4 u|1,2,3,4 u|1,2,3,4 u|1,2,3,4
VO Uint16Array 1 2 3 259
SUB Uint16Array 5,6,u,8,9,u 0,5,6,0,8,9,0
DET Uint16Array u,u,u 0,11,22,0,33,0,0,0
VDET Uint16Array 1 u 0,5,0,0
RAB Uint16Array 2 3 0 1 0,u,0,u
RAB2 Uint16Array 0,0,0,0,0,9,0,8 6 8 u
RAB3 Uint16Array 12 4 4
RAB4 Uint16Array 0 0 u,u,0
RAB5 Uint16Array 0 u 0,0
SAB Uint16Array 4 2
P-read Int32Array 1,4,u,u,1,u,u,u
P-write Int32Array 259|259,2,3,4 259|1,2,3,259 u|1,2,3,4 u|1,2,3,4 259|259,2,3,4 u|1,2,3,4 u|1,2,3,4 u|1,2,3,4
VO Int32Array 1 2 3 259
SUB Int32Array 5,8,u,8,9,u 0,5,8,9,0
DET Int32Array u,u,u 0,11,22,0,33,0,0,0
VDET Int32Array 1 u 0,5,0,0
RAB Int32Array 2 3 0 1 0,u,0,u
RAB2 Int32Array 0,0,0,0,0,9,0,8 6 8 u
RAB3 Int32Array 12 4 4
RAB4 Int32Array 0 0 u,u,0
RAB5 Int32Array 0 u 0,0
SAB Int32Array 4 2
P-read Uint32Array 1,4,u,u,1,u,u,u
P-write Uint32Array 259|259,2,3,4 259|1,2,3,259 u|1,2,3,4 u|1,2,3,4 259|259,2,3,4 u|1,2,3,4 u|1,2,3,4 u|1,2,3,4
VO Uint32Array 1 2 3 259
SUB Uint32Array 5,8,u,8,9,u 0,5,8,9,0
DET Uint32Array u,u,u 0,11,22,0,33,0,0,0
VDET Uint32Array 1 u 0,5,0,0
RAB Uint32Array 2 3 0 1 0,u,0,u
RAB2 Uint32Array 0,0,0,0,0,9,0,8 6 8 u
RAB3 Uint32Array 12 4 4
RAB4 Uint32Array 0 0 u,u,0
RAB5 Uint32Array 0 u 0,0
SAB Uint32Array 4 2
P-read Float32Array 1,4,u,u,1,u,u,u
P-write Float32Array 259.5|259.5,2,3,4 259.5|1,2,3,259.5 u|1,2,3,4 u|1,2,3,4 259.5|259.5,2,3,4 u|1,2,3,4 u|1,2,3,4 u|1,2,3,4
VO Float32Array 1 2 3 259.5
SUB Float32Array 5,8,u,8,9,u 0,5,8,9,0
DET Float32Array u,u,u 0,11,22,0,33,0,0,0
VDET Float32Array 1 u 0,5,0,0
RAB Float32Array 2 3 0 1 0,u,0,u
RAB2 Float32Array 0,0,0,0,0,9,0,8 6 8 u
RAB3 Float32Array 12 4 4
RAB4 Float32Array 0 0 u,u,0
RAB5 Float32Array 0 u 0,0
SAB Float32Array 4 2
P-read Float64Array 1,4,u,u,1,u,u,u
P-write Float64Array 259.5|259.5,2,3,4 259.5|1,2,3,259.5 u|1,2,3,4 u|1,2,3,4 259.5|259.5,2,3,4 u|1,2,3,4 u|1,2,3,4 u|1,2,3,4
VO Float64Array 1 2 3 259.5
SUB Float64Array 8,9,u,8,9,u 0,8,9,0
DET Float64Array u,u,u 0,11,22,0,33,0,0,0
VDET Float64Array 1 u 0,5,0,0
RAB Float64Array 2 3 0 1 0,u,0,u
RAB2 Float64Array 0,0,0,0,0,9,0,8 6 8 u
RAB3 Float64Array 12 4 4
RAB4 Float64Array 0 0 u,u,0
RAB5 Float64Array 0 u 0,0
SAB Float64Array 4 2
P-read BigInt64Array 1n,4n,u,u,1n,u,u,u
P-write BigInt64Array 5n|5n,2n,3n,4n 5n|1n,2n,3n,5n u|1n,2n,3n,4n u|1n,2n,3n,4n 5n|5n,2n,3n,4n u|1n,2n,3n,4n u|1n,2n,3n,4n u|1n,2n,3n,4n
VO BigInt64Array 1 2 3 5n
SUB BigInt64Array 8n,9n,u,8n,9n,u 0n,8n,9n,0n
DET BigInt64Array u,u,u 0n,11n,22n,0n,33n,0n,0n,0n
VDET BigInt64Array 1 u 0n,5n,0n,0n
RAB BigInt64Array 2 3 0 1 0n,u,0n,u
RAB2 BigInt64Array 0n,0n,0n,0n,0n,9n,0n,8n 6 8n u
RAB3 BigInt64Array 12 4n 4n
RAB4 BigInt64Array 0 0 u,u,0n
RAB5 BigInt64Array 0 u 0n,0n
SAB BigInt64Array 4 2n
P-read BigUint64Array 1n,4n,u,u,1n,u,u,u
P-write BigUint64Array 5n|5n,2n,3n,4n 5n|1n,2n,3n,5n u|1n,2n,3n,4n u|1n,2n,3n,4n 5n|5n,2n,3n,4n u|1n,2n,3n,4n u|1n,2n,3n,4n u|1n,2n,3n,4n
VO BigUint64Array 1 2 3 5n
SUB BigUint64Array 8n,9n,u,8n,9n,u 0n,8n,9n,0n
DET BigUint64Array u,u,u 0n,11n,22n,0n,33n,0n,0n,0n
VDET BigUint64Array 1 u 0n,5n,0n,0n
RAB BigUint64Array 2 3 0 1 0n,u,0n,u
RAB2 BigUint64Array 0n,0n,0n,0n,0n,9n,0n,8n 6 8n u
RAB3 BigUint64Array 12 4n 4n
RAB4 BigUint64Array 0 0 u,u,0n
RAB5 BigUint64Array 0 u 0n,0n
SAB BigUint64Array 4 2n
MONO 1,4,u,u,1,u,u,u 3|3,2,3,4 3|1,2,3,3 u|1,2,3,4 u|1,2,3,4 3|3,2,3,4 u|1,2,3,4 u|1,2,3,4 u|1,2,3,4 3 3
MONO 1,4,u,u,1,u,u,u 3|3,2,3,4 3|1,2,3,3 u|1,2,3,4 u|1,2,3,4 3|3,2,3,4 u|1,2,3,4 u|1,2,3,4 u|1,2,3,4 3 3
MONO 1,4,u,u,1,u,u,u 255|255,2,3,4 255|1,2,3,255 u|1,2,3,4 u|1,2,3,4 255|255,2,3,4 u|1,2,3,4 u|1,2,3,4 u|1,2,3,4 3 255
MONO 1,4,u,u,1,u,u,u 259|259,2,3,4 259|1,2,3,259 u|1,2,3,4 u|1,2,3,4 259|259,2,3,4 u|1,2,3,4 u|1,2,3,4 u|1,2,3,4 3 259
MONO 1,4,u,u,1,u,u,u 259|259,2,3,4 259|1,2,3,259 u|1,2,3,4 u|1,2,3,4 259|259,2,3,4 u|1,2,3,4 u|1,2,3,4 u|1,2,3,4 3 259
MONO 1,4,u,u,1,u,u,u 259|259,2,3,4 259|1,2,3,259 u|1,2,3,4 u|1,2,3,4 259|259,2,3,4 u|1,2,3,4 u|1,2,3,4 u|1,2,3,4 3 259
MONO 1,4,u,u,1,u,u,u 259|259,2,3,4 259|1,2,3,259 u|1,2,3,4 u|1,2,3,4 259|259,2,3,4 u|1,2,3,4 u|1,2,3,4 u|1,2,3,4 3 259
MONO 1,4,u,u,1,u,u,u 259.5|259.5,2,3,4 259.5|1,2,3,259.5 u|1,2,3,4 u|1,2,3,4 259.5|259.5,2,3,4 u|1,2,3,4 u|1,2,3,4 u|1,2,3,4 3 259.5
MONO 1,4,u,u,1,u,u,u 259.5|259.5,2,3,4 259.5|1,2,3,259.5 u|1,2,3,4 u|1,2,3,4 259.5|259.5,2,3,4 u|1,2,3,4 u|1,2,3,4 u|1,2,3,4 3 259.5
MONO 1n,4n,u,u,1n,u,u,u 5n|5n,2n,3n,4n 5n|1n,2n,3n,5n u|1n,2n,3n,4n u|1n,2n,3n,4n 5n|5n,2n,3n,4n u|1n,2n,3n,4n u|1n,2n,3n,4n u|1n,2n,3n,4n 3 5n
MONO 1n,4n,u,u,1n,u,u,u 5n|5n,2n,3n,4n 5n|1n,2n,3n,5n u|1n,2n,3n,4n u|1n,2n,3n,4n 5n|5n,2n,3n,4n u|1n,2n,3n,4n u|1n,2n,3n,4n u|1n,2n,3n,4n 3 5n
F32-rounding 16777216,0.10000000149011612,Infinity,Infinity,0,1.401298464324817e-45
U8C-rounding 0,2,2,4,254,255,0,255,0,0,255
U8C-poly 0,2,2,4,254,255,0,255,0,0,255`;

for (const channel of ["alpha-28"] as const) {
  describe(channel, () => {
    let root = "";
    let work = "";
    beforeAll(async () => {
      root = await extractPatchedTree(channel);
      work = join(root, "work");
      await Bun.write(join(root, "work/.keep"), "");
    }, 120_000);
    afterAll(async () => {
      if (root) await rm(root, { recursive: true, force: true });
    });

    async function run(name: string, program: string): Promise<string[]> {
      const source = join(work, `${name}.js`);
      const binary = join(work, name);
      await writeFile(source, program);
      const compile = Bun.spawnSync(["bun", join(root, "runtime/index.js"), "native", source, "-o", binary], {
        cwd: work,
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(compile.exitCode, new TextDecoder().decode(compile.stderr)).toBe(0);
      const out = Bun.spawnSync([binary], { stdout: "pipe", stderr: "pipe" });
      expect(out.exitCode, new TextDecoder().decode(out.stderr)).toBe(0);
      return new TextDecoder()
        .decode(out.stdout)
        .replace(/\u001b\[[0-9;]*m/g, "")
        .trim()
        .split("\n");
    }

    test("a method call on an unknown receiver evaluates its arguments left to right (Buffer#toString(enc, i, i += n))", async () => {
      // postgres.js decodes every DataRow value as x.toString('utf8', index, index += length).
      const lines = await run(
        "dispatch",
        `function decode(x, index, length) { return x.toString("utf8", index, index += length) + "|" + index; }
  function sub(x, index, length) { return JSON.stringify(Array.from(x.subarray(index, index += length))) + "|" + index; }
  function pick(x, index, length) { return x.slice(index, index += length) + "|" + index; }
  const buf = Buffer.from("hello world");
  console.log(decode(buf, 0, 5));
  console.log(decode(buf, 6, 5));
  console.log(sub(buf, 1, 2));
  console.log(pick("abcdef", 2, 3));
  console.log(pick([1, 2, 3, 4, 5], 1, 2).replace(/,/g, ""));
  `,
      );
      expect(lines).toEqual(["hello|5", "world|11", "[101,108]|3", "cde|5", "23|3"]);
    }, 60_000);

    test("Date parses Postgres text timestamps (space separator, +00 and +0000 offsets)", async () => {
      const samples: [string, number][] = [
        ["2026-11-08 14:48:19.097+00", Date.UTC(2026, 10, 8, 14, 48, 19, 97)],
        ["2026-11-08 14:48:19.097+0000", Date.UTC(2026, 10, 8, 14, 48, 19, 97)],
        ["2026-11-08 14:48:19+00", Date.UTC(2026, 10, 8, 14, 48, 19)],
        ["2026-11-08T14:48:19.097+0530", Date.UTC(2026, 10, 8, 9, 18, 19, 97)],
        ["2026-11-08 14:48:19.097-05", Date.UTC(2026, 10, 8, 19, 48, 19, 97)],
        ["2026-11-08 14:48:19.097-05:30", Date.UTC(2026, 10, 8, 20, 18, 19, 97)],
        ["2026-11-08 14:48:19.097+00:00", Date.UTC(2026, 10, 8, 14, 48, 19, 97)],
      ];
      const lines = await run(
        "dates",
        `for (const s of ${JSON.stringify(samples.map(([s]) => s))}) console.log(new Date(s).getTime());
  for (const s of ["2026-11-08 14:48:19+0", "2026-11-08 14:48:19+000", "2026-11-08 14:48:19+99", "2026-11-08 14:48:19+0075", "2026-11-08 14:48:19+00x"]) console.log(new Date(s).getTime());
  `,
      );
      expect(lines.slice(0, samples.length).map(Number)).toEqual(samples.map(([, t]) => t));
      expect(lines.slice(samples.length)).toEqual(["NaN", "NaN", "NaN", "NaN", "NaN"]);
    }, 60_000);

    test("a class binding can be reassigned: the TypeScript namespace-merge pattern", async () => {
      // drizzle's sql/sql.js: class SQL {}; (function (SQL) { ... })(SQL || (SQL = {}));
      const lines = await run(
        "classwrite",
        `class SQL { static x = 1; static hi() { return "hi"; } }
  (SQL || (SQL = {}));
  console.log(typeof SQL, SQL.x, SQL.hi(), new SQL() instanceof SQL);
  class Other { static y = 2; }
  Other = Other;
  console.log(typeof Other, Other.y);
  class Swapped { static z = 3; }
  const old = Swapped;
  Swapped = { z: 4 };
  console.log(old.z, Swapped.z);
  function scoped() { class L { static v = 5; } (L || (L = {})); return L.v; }
  console.log(scoped());
  const captured = (() => { class C { static w = 6; } C || (C = {}); return { f() { return typeof C + C.w; } }; })();
  console.log(captured.f());
  (function (Q) { Q.extra = 9; })(SQL || (SQL = {}));
  console.log(SQL.extra);
  `,
      );
      expect(lines).toEqual(["function 1 hi true", "function 2", "3 4", "5", "function6", "9"]);
    }, 60_000);

    test("an assignment on the right of || / && / ?? does not retype the left operand (was P13, fixed upstream by 7e94c96f)", async () => {
      // the compile-time type of a local followed the assignment although the branch may not run
      const lines = await run(
        "logicinfer",
        `const a = (() => { let o = 1; o || (o = {}); return typeof o; })();
  const b = (() => { let o = 0; o || (o = "s"); return typeof o; })();
  const c = (() => { let o = 1; o && (o = "t"); return typeof o; })();
  const d = (() => { let o = 1; o ?? (o = {}); return typeof o; })();
  const e = (() => { let o = 1; const r = o || (o = {}); return typeof o + typeof r; })();
  const f = (() => { class L { static v = 5; } L || (L = {}); const t = typeof L; return t + L.v + new L().constructor.name; })();
  console.log([a, b, c, d, e, f].join(" "));
  `,
      );
      expect(lines).toEqual(["number string string number numbernumber function5L"]);
    }, 60_000);

    test("a function declared after a caller that was moved up is still declared first (Alchemy bundle shape; was P15, fixed upstream by e12413a4)", async () => {
      // A strict block moves a function up to just before its first use, in one pass. B moves above A, but B calls P, which
      // stayed behind it, and B generates its nested closures when it is declared: P was never found, never compiled, and the
      // call threw a TypeError with no message. Alchemy v2 bundles are init_Resource() / init_Output() / proxy() in this order.
      const lines = await run(
        "fnorder",
        `export {};
  {
    function A() { return (A = () => { B(); })(); }
    function P(e) { return new Proxy(Object.assign(() => {}, e), {}); }
    function B() { return (B = () => (() => P({}))())(); }
    A();
    console.log(B() === undefined ? "undefined" : "ok");
  }
  {
    var Base, Res;
    function init() { return (init = () => { Base = class { kind = "b"; }; Res = class extends Base { constructor() { return super(), proxy(this); } }; })(); }
    function proxy(e) { const n = new Proxy(Object.assign(() => {}, e), { get: (t, k) => k === "self" ? n : e[k] }); return n; }
    function outer() { return init(); }
    outer();
    console.log(new Res().kind);
  }
  `,
      );
      expect(lines).toEqual(["ok", "b"]);
    }, 60_000);

    test("Date parses the en-US toLocaleString shape, RFC 2822 and toString shapes with offsets (was P16, fixed upstream in alpha 28)", async () => {
      const samples: [string, number][] = [
        ["11/25/2026, 6:22:39 PM", Date.UTC(2026, 10, 25, 18, 22, 39)],
        ["1/5/2026, 12:00:00 AM", Date.UTC(2026, 0, 5, 0, 0, 0)],
        ["12/31/2026 12:30 PM", Date.UTC(2026, 11, 31, 12, 30)],
        ["2026/11/25 6:22 PM", Date.UTC(2026, 10, 25, 18, 22)],
        ["2026-11-25 10:30", Date.UTC(2026, 10, 25, 10, 30)],
        ["Nov 26, 2026", Date.UTC(2026, 10, 26)],
        ["November 26, 2026 10:00:00 GMT+0100", Date.UTC(2026, 10, 26, 9, 0, 0)],
        ["26 November 2026 10:00", Date.UTC(2026, 10, 26, 10, 0)],
        ["Thu, 26 Nov 2026 10:00:00 +0100", Date.UTC(2026, 10, 26, 9, 0, 0)],
        ["Thu Nov 26 2026 10:00:00 GMT-0500 (EST)", Date.UTC(2026, 10, 26, 15, 0, 0)],
        ["Sun May 12 2024 02:44:13 GMT+0100 (CET)", Date.UTC(2024, 4, 12, 1, 44, 13)],
        ["Sun, 12 May 2024 02:44:10 GMT", Date.UTC(2024, 4, 12, 2, 44, 10)],
        ["Sat, 02 Jan 2021 03:04:05 GMT", Date.UTC(2021, 0, 2, 3, 4, 5)],
        ["1/2/21", Date.UTC(2021, 0, 2)],
      ];
      const lines = await run(
        "datelocale",
        `for (const s of ${JSON.stringify(samples.map(([s]) => s))}) console.log(new Date(s).getTime());
  for (const s of ["garbage", "13/45/2026", "Nov 32, 2026", ""]) console.log(new Date(s).getTime());
  const d = new Date(1795630959123);
  console.log(new Date(d.toUTCString()).getTime(), new Date(d.toString()).getTime(), new Date(d.toISOString()).getTime());
  `,
      );
      expect(lines.slice(0, samples.length).map(Number)).toEqual(samples.map(([, t]) => t));
      expect(lines.slice(samples.length, samples.length + 4)).toEqual(["NaN", "NaN", "NaN", "NaN"]);
      expect(lines.slice(samples.length + 4)).toEqual(["1795630959000 1795630959000 1795630959123"]);
    }, 60_000);

    test("storing an object with no prototype into an array by a string index works; -0 stays -0 (P17, Hono's RegExpRouter)", async () => {
      const lines = await run(
        "arraystore",
        `const a = []; const k = "2"; a[k] = Object.create(null); console.log(a.length);
  const b = []; b["0"] = -0; const c = []; c["1"] = 0; console.log(Object.is(b[0], -0), Object.is(c[1], 0));
  const handlerMap = []; const indexMap = []; indexMap[2] = 0;
  const data = [[["h", Object.create(null)]]];
  for (const i in indexMap) handlerMap[i] = data[indexMap[i]];
  console.log(handlerMap.length, handlerMap[2][0][0]);
  `,
      );
      expect(lines).toEqual(["3", "true true", "3 h"]);
    }, 60_000);

    test("a binding named like a builtin shadows it in its own scope only (P18, Effect's `const console`)", async () => {
      // Each shadow is the only binding of its name in the program: the stock pass saw only plain declarations and plain params, so a
      // destructured name or a catch parameter compiled `Math.floor(x)` to the builtin, and one `function g(Math)` turned the rewrite off everywhere.
      const lines = await run(
        "shadowscope",
        `const fake = (n) => ({ floor: () => n, keys: () => n, parse: () => n, stringify: () => n, max: () => n, abs: () => n });
  function destructured(o) { const { Math } = o; return Math.floor(1.5); }
  function param({ JSON }) { return JSON.stringify(1); }
  function caught() { try { throw fake("catch"); } catch (Date) { return Date.floor(1.5); } }
  function caughtPattern() { try { throw { Set: fake("pattern") }; } catch ({ Set }) { return Set.floor(1.5); } }
  function forOf() { for (const Promise of [fake("forof")]) return Promise.floor(1.5); }
  function rest(...[Number]) { return Number.floor(1.5); }
  function nested() { const String = fake("nested"); return (() => (() => String.floor(1.5))())(); }
  function unrelated(Symbol) { return Symbol; }
  function real() { return [Math.floor(1.5), Object.keys({ a: 1 }).length, JSON.stringify([1]), Math.max(1, 2), Array.isArray([]), Reflect.has({ a: 1 }, "a")].join(); }
  console.log(destructured({ Math: fake("destructured") }), param({ JSON: fake("param") }), caught(), caughtPattern(), forOf(), rest(fake("rest")), nested(), typeof unrelated(1));
  console.log(real());
  `,
      );
      expect(lines).toEqual(["destructured param catch pattern forof rest nested number", "1,1,[1],2,true,true"]);
    }, 60_000);

    test("a local binding named like a builtin does not change how the runtime compiles Math (P18, abi_rejected on the shared prelude)", async () => {
      const compile = async (name: string, program: string) => {
        const source = join(work, `${name}.js`);
        const out = join(work, `${name}.c`);
        await Bun.write(source, program);
        const run = Bun.spawnSync(["bun", join(root, "runtime/index.js"), "c", source, "-o", out], {
          cwd: work,
          stdout: "pipe",
          stderr: "pipe",
        });
        expect(run.exitCode, new TextDecoder().decode(run.stderr)).toBe(0);
        return Bun.file(out).text();
      };
      const handler = `export default { fetch() { return new Response(String(f())); } };`;
      const plain = await compile("shadow-none", `function f() { return 1; }\n${handler}`);
      const shadowed = await compile("shadow-some", `function f() { const Math = 1; return Math; }\n${handler}`);
      const mathFunctions = (c: string) => new Set(c.match(/p_builtins___Math_\w+/g) ?? []);
      expect(mathFunctions(shadowed)).toEqual(mathFunctions(plain));
    }, 120_000);

    test("a class method or accessor named like a block-scoped binding keeps its name (P19, Effect's get text() on an Alchemy bundle)", async () => {
      const lines = await run(
        "methodkey",
        `const out = [];
  { const text = 1; class A { text() { return "m"; } get g() { return "g"; } static s() { return "s"; } } out.push(new A().text(), new A().g, A.s()); }
  { let text = 1; class B { get text() { return "acc"; } set text(v) { this.v = v; } static get text() { return "sacc"; } } const b = new B(); b.text = 5; out.push(b.text, b.v, B.text, text); }
  function f() { { const text = 1; } class A { get text() { return "acc"; } } var text; return new A().text; }
  out.push(f());
  { const k = "dyn"; class C { [k]() { return "c"; } k() { return "plain"; } } out.push(new C().dyn(), new C().k(), k); }
  { const m = 2; class D { m() { return m; } } out.push(new D().m()); }
  console.log(out.join(" "));
  `,
      );
      expect(lines).toEqual(["m g s acc 5 sacc 1 acc c plain dyn 2"]);
    }, 60_000);

    // PR #352 rewrites every typed array element site: all kinds through an unknown- and a known-receiver
    // site, awkward indices, Float32/Uint8Clamped rounding, valueOf once (also detaching or shrinking
    // mid-store), subarray/offset, resizable/growable and detached views.
    test("typed array element access, views and valueOf side effects match the spec", async () => {
      const lines = await run("typedarrays", typedArrayProgram());
      expect(lines).toEqual(TYPED_ARRAY_EXPECTED.split("\n"));
    }, 180_000);
  });
}
