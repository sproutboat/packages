import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OBJECT_CACHE_KEEP, pruneObjectCache } from "./standalone-build";

async function flagsDir(root: string, name: string, ageSeconds: number) {
  const dir = join(root, name);
  await mkdir(dir);
  await writeFile(join(dir, "porf_runtime.o"), "object");
  const when = new Date(Date.now() - ageSeconds * 1000);
  await utimes(dir, when, when);
}

test("pruneObjectCache keeps the current and the most recent flags directories, and drops the rest and loose objects", async () => {
  const root = await mkdtemp(join(tmpdir(), "sb-objroot-"));
  try {
    await writeFile(join(root, "porf_runtime.o"), "from before the split");
    await writeFile(join(root, "porf_runtime.o.stamp"), "stamp");
    await flagsDir(root, "O3-lto-aaaa", 400);
    await flagsDir(root, "O3-bbbb", 300);
    await flagsDir(root, "O0-cccc", 200);
    await flagsDir(root, "O3-dddd", 100);
    // the current one is the oldest and is still kept, with the most recent other one
    const removed = await pruneObjectCache(root, "O3-lto-aaaa", 2);
    expect((await readdir(root)).sort()).toEqual(["O3-dddd", "O3-lto-aaaa"]);
    expect(removed.sort()).toEqual(["O0-cccc", "O3-bbbb", "porf_runtime.o", "porf_runtime.o.stamp"]);
    // nothing to prune: no error, nothing removed; a missing root is fine too
    expect(await pruneObjectCache(root, "O3-lto-aaaa", 2)).toEqual([]);
    expect(await pruneObjectCache(join(root, "missing"), "x")).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a release and a normal build fit in the default cache with a spare", () => {
  expect(OBJECT_CACHE_KEEP).toBeGreaterThanOrEqual(3);
});
