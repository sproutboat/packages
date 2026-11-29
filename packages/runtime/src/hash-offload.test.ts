import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const source = readFileSync(new URL("./transport-embedded.js", import.meta.url), "utf8");
const block = source.slice(source.indexOf("// ASYNC:BEGIN"), source.indexOf("// ASYNC:END"));

test("hash pool: copies its input, is capped apart from fetch, falls back inline, reports a binary reply", () => {
  expect(block).toContain("sb_hash_submit");
  const dir = mkdtempSync(join(tmpdir(), "sb-hash-"));
  try {
    writeFileSync(
      join(dir, "check.c"),
      `#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include <pthread.h>
typedef unsigned int u32;
static void sb_init_anchors(void) {}
static char* sb_error_json(const char* a, const char* b) { char* s = malloc(256); snprintf(s, 256, "%s%s", a, b); return s; }
static char* sb_http_request(const char* host, int port, const char* path, const char* method,
                             const char* headers, const char* body, size_t body_len, int tls) {
  (void)host; (void)port; (void)path; (void)method; (void)headers; (void)body; (void)body_len; (void)tls;
  return 0;
}
static int fired = 0;
static int results_ok = 0;
void porf_native_fetch_timer_clear(u32 id) { (void)id; }
const char* sb_async_reply(u32 id);
const unsigned char* sb_hash_reply(u32 id, size_t* len);
/* Stand-in for the SHA code: a 4-byte sum with a NUL byte in it, after 100 ms of "hashing". */
size_t sb_hash_oneshot(int kind, int algo, const unsigned char* key, size_t key_len,
                       const unsigned char* msg, size_t msg_len, unsigned char* out) {
  (void)algo;
  usleep(100000);
  unsigned sum = 0;
  if (kind == 1) for (size_t i = 0; i < key_len; i++) sum += key[i];
  for (size_t i = 0; i < msg_len; i++) sum += msg[i];
  out[0] = 0; out[1] = (unsigned char)(sum >> 16); out[2] = (unsigned char)(sum >> 8); out[3] = (unsigned char)sum;
  return 4;
}
void porf_native_fetch_fire_timer(u32 id) {
  size_t n = 0;
  const unsigned char* r = sb_hash_reply(id, &n);
  /* message i is 1000 bytes of value i (key 1 for HMAC ids above 100): sum = 1000 * i (+ key) */
  unsigned want = id > 100 ? 1000u * (id - 100) + 7u : 1000u * id;
  if (r && n == 4 && r[0] == 0 && (unsigned)((r[1] << 16) | (r[2] << 8) | r[3]) == want) results_ok++;
  fired++;
}
${block}
int main(void) {
  unsigned char msg[1000];
  memset(msg, 1, sizeof(msg));
  unsigned char key[1] = { 7 };
  printf("before enable %d\\n", sb_hash_submit(1, 0, 256, 0, 0, msg, sizeof(msg)));
  int fd = sb_async_enable();
  if (fd < 0) return 1;
  struct timespec a, b;
  clock_gettime(CLOCK_MONOTONIC, &a);
  for (u32 i = 1; i <= 6; i++) {
    memset(msg, (int)i, sizeof(msg));
    if (!sb_hash_submit(i, 0, 256, 0, 0, msg, sizeof(msg))) return 2;
    memset(msg, 0xEE, sizeof(msg));  /* the pool must have its own copy */
  }
  while (fired < 6) { struct pollfd p = { fd, POLLIN, 0 }; poll(&p, 1, 5000); sb_async_drain(); }
  clock_gettime(CLOCK_MONOTONIC, &b);
  long ms = (b.tv_sec - a.tv_sec) * 1000 + (b.tv_nsec - a.tv_nsec) / 1000000;
  printf("six digests %s\\n", ms >= 190 && ms < 450 ? "ran on three threads" : "wrong overlap");
  printf("replies %d of 6\\n", results_ok);
  results_ok = 0; fired = 0;
  memset(msg, 1, sizeof(msg));
  if (!sb_hash_submit(101, 1, 256, key, 1, msg, sizeof(msg))) return 3;
  while (fired < 1) { struct pollfd p = { fd, POLLIN, 0 }; poll(&p, 1, 5000); sb_async_drain(); }
  printf("hmac reply %d of 1\\n", results_ok);
  unsigned char* big = malloc(5u << 20);
  memset(big, 0, 5u << 20);
  int first = sb_hash_submit(200, 0, 256, 0, 0, big, 5u << 20);
  int second = sb_hash_submit(201, 0, 256, 0, 0, big, 5u << 20);
  printf("pending cap: first %d second %d\\n", first, second);
  fired = 0;
  while (fired < 1) { struct pollfd p = { fd, POLLIN, 0 }; poll(&p, 1, 5000); sb_async_drain(); }
  printf("outside a callback %s\\n", sb_hash_reply(1, &(size_t){0}) ? "leaks" : "nothing");
  return 0;
}
`,
    );
    const cc = Bun.spawnSync(
      ["cc", "-Wall", "-Werror", "-Wno-unused-function", "-pthread", "-o", join(dir, "check"), join(dir, "check.c")],
      { stderr: "pipe" },
    );
    expect(cc.stderr.toString()).toBe("");
    const lines = Bun.spawnSync([join(dir, "check")])
      .stdout.toString()
      .trimEnd()
      .split("\n");
    expect(lines).toEqual([
      "before enable 0",
      "six digests ran on three threads",
      "replies 6 of 6",
      "hmac reply 1 of 1",
      "pending cap: first 1 second 0",
      "outside a callback nothing",
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
