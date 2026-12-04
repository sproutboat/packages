import { describe, expect, test } from "bun:test";
import { declarations, definesJsvalFunction, findFunction, mentionsAny, splitLines } from "./c-text";
import { pythonJson } from "./python-json";

const SOURCE = [
  '#include "porf.h"',
  "static const u8 porf_data[] = {0};",
  "jsval one(void) {",
  '  const char* s = "} not the end {";',
  "  char c = '}';",
  "  /* } { */",
  "  // }",
  "  if (c) { return JV_UNDEFINED; }",
  "  return JV_NULL;",
  "}",
  "PORF_CC jsval two(u64 a) { return a; }",
  "static inline u32 three(void) {",
  "  return 3;",
  "}",
  "jsval porf_thk_7(u64 a, jsval b) {",
  "  return b;",
  "}",
  "jsval g;",
  "u32 porf_count = 4;",
  "const u32 porf_not_a_declaration = 1;",
  "i32 porf_table = {1, 2, 3};",
  "",
].join("\n");

describe("findFunction", () => {
  test("ends at the brace that closes the first, not at braces inside literals and comments", () => {
    const found = findFunction(SOURCE, "one");
    expect(found.text.startsWith("jsval one(void) {")).toBe(true);
    expect(found.text.endsWith("  return JV_NULL;\n}")).toBe(true);
    expect(SOURCE.slice(found.start, found.end)).toBe(found.text);
  });

  test("finds static and inline heads, and heads with a calling-convention prefix", () => {
    expect(findFunction(SOURCE, "three").text).toBe("static inline u32 three(void) {\n  return 3;\n}");
    expect(findFunction(SOURCE, "two").text).toBe("PORF_CC jsval two(u64 a) { return a; }");
  });

  test("an unknown name is an error, and so is a body that never closes", () => {
    expect(() => findFunction(SOURCE, "missing")).toThrow("no function missing");
    expect(() => findFunction("void open(void) {\n  {\n", "open")).toThrow("does not close");
  });

  test("an unterminated quote counts as an ordinary character", () => {
    expect(findFunction("void f(void) {\n  x = '\n}\n", "f").text).toBe("void f(void) {\n  x = '\n}");
  });
});

describe("text helpers", () => {
  test("definesJsvalFunction looks at line starts, with or without the prefix", () => {
    expect(definesJsvalFunction(SOURCE, "porf_thk_7")).toBe(true);
    expect(definesJsvalFunction(SOURCE, "two")).toBe(true);
    expect(definesJsvalFunction(SOURCE, "porf_thk_8")).toBe(false);
  });

  test("declarations lists top-level declarations, with their initializers", () => {
    expect(declarations(SOURCE)).toEqual(["jsval g;", "u32 porf_count = 4;", "i32 porf_table = {1, 2, 3};"]);
  });

  test("splitLines is Python's splitlines", () => {
    expect(splitLines("a\nb\r\nc\n")).toEqual(["a", "b", "c"]);
    expect(splitLines("a\n\nb")).toEqual(["a", "", "b"]);
    expect(splitLines("")).toEqual([]);
    expect(splitLines("x\vy\fz")).toEqual(["x", "y", "z"]);
  });

  test("mentionsAny matches whole words only", () => {
    const names = new Set(["porf_a"]);
    expect(mentionsAny("x = porf_a + 1;", names)).toBe(true);
    expect(mentionsAny("x = porf_ab + 1;", names)).toBe(false);
    expect(mentionsAny("x = app_porf_a;", names)).toBe(false);
  });
});

describe("pythonJson", () => {
  test("uses Python's separators and escapes", () => {
    expect(pythonJson({ a: 1, b: [true, null, "é\n"], c: {}, d: [] })).toBe(
      '{"a": 1, "b": [true, null, "\\u00e9\\n"], "c": {}, "d": []}',
    );
  });

  test("indents like indent=2 and drops undefined members", () => {
    expect(pythonJson({ a: [1, 2], b: undefined, c: { d: "x" } }, 2)).toBe(
      '{\n  "a": [\n    1,\n    2\n  ],\n  "c": {\n    "d": "x"\n  }\n}',
    );
  });
});
