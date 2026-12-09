import { describe, expect, test } from "bun:test";
import { COMPILE_RAM_HINT_MIN_BYTES, compileRamHint } from "./scan";

describe("compileRamHint", () => {
  test("small sources get no hint, large ones get the configured value", () => {
    expect(compileRamHint(128, 311_000)).toBeUndefined(); // hello
    expect(compileRamHint(128, 791_000)).toBeUndefined(); // a real app
    expect(compileRamHint(128, COMPILE_RAM_HINT_MIN_BYTES - 1)).toBeUndefined();
    expect(compileRamHint(128, COMPILE_RAM_HINT_MIN_BYTES)).toBe(128);
    expect(compileRamHint(128, 2_100_000)).toBe(128); // Alchemy
  });

  test("no hint when none is configured, whatever the size", () => {
    expect(compileRamHint(undefined, 5_000_000)).toBeUndefined();
    expect(compileRamHint(0, 5_000_000)).toBeUndefined();
  });

  test("a minimum of 0 keeps the old behaviour: every source gets the hint", () => {
    expect(compileRamHint(128, 1, 0)).toBe(128);
    expect(compileRamHint(128, 311_000, 0)).toBe(128);
  });
});
