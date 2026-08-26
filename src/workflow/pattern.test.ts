import { describe, expect, test } from "vite-plus/test";
import { compilePattern, matches, PatternError } from "./pattern.ts";

describe("compilePattern", () => {
  // The table from GitHub's own filter pattern cheat sheet, plus the cases that
  // separate these patterns from ordinary globs.
  const cases: readonly [pattern: string, value: string, expected: boolean][] = [
    // `*` stops at a separator.
    ["*.js", "app.js", true],
    ["*.js", "src/app.js", false],
    ["*", "README.md", true],
    ["*", "docs/README.md", false],

    // `**` does not.
    ["**.js", "src/deep/app.js", true],
    ["**", "anything/at/all", true],
    ["pages/**", "pages/a/b.md", true],
    ["pages/**", "pages", false],
    ["docs/**", "src/docs/a.md", false],

    // `**/` also stands for no directory at all.
    ["**/README.md", "README.md", true],
    ["**/README.md", "docs/guides/README.md", true],
    ["src/**/index.ts", "src/index.ts", true],
    ["src/**/index.ts", "src/a/b/index.ts", true],

    // `?` and `+` quantify what precedes them, as in a regular expression.
    ["ma?in", "main", true],
    ["ma?in", "min", true],
    ["ma?in", "maain", false],
    ["mai+n", "main", true],
    ["mai+n", "maiiin", true],
    ["mai+n", "man", false],

    // A character class, and a range inside one.
    ["v[0-9]", "v2", true],
    ["v[0-9]", "va", false],
    ["releases/v[12].[0-9]", "releases/v1.4", true],

    // A pattern matches the whole path, never a prefix of it.
    ["src", "src/app.ts", false],
    ["releases/**", "releases/v1/notes.md", true],

    // Regular expression metacharacters are literal.
    ["a.b", "a.b", true],
    ["a.b", "axb", false],
    ["a(b)", "a(b)", true],

    // A backslash escapes what follows it.
    ["a\\*b", "a*b", true],
    ["a\\*b", "axb", false],
  ];

  for (const [pattern, value, expected] of cases) {
    test(`${pattern} ${expected ? "matches" : "does not match"} ${value}`, () => {
      expect(compilePattern(pattern).test(value)).toBe(expected);
    });
  }

  test("a quantifier binds to the whole of what precedes it", () => {
    // `.*?` would be a lazy match rather than an optional one, and would then
    // match the empty string only.
    expect(compilePattern("a**?b").test("a/x/b")).toBe(true);
    expect(compilePattern("a**?b").test("ab")).toBe(true);
  });

  test("an unclosed character class is rejected", () => {
    expect(() => compilePattern("v[0-9")).toThrow(PatternError);
  });

  test("a trailing backslash is rejected", () => {
    expect(() => compilePattern("src\\")).toThrow(PatternError);
  });
});

describe("matches", () => {
  test("nothing matching at all is not a match", () => {
    expect(matches(["src/**"], "docs/a.md")).toBe(false);
    expect(matches([], "docs/a.md")).toBe(false);
  });

  test("a negation after a positive pattern takes the path back out", () => {
    expect(matches(["src/**", "!src/**.md"], "src/app.ts")).toBe(true);
    expect(matches(["src/**", "!src/**.md"], "src/README.md")).toBe(false);
  });

  test("a positive pattern after a negation puts it back in", () => {
    const patterns = ["src/**", "!src/generated/**", "src/generated/keep.ts"];
    expect(matches(patterns, "src/generated/other.ts")).toBe(false);
    expect(matches(patterns, "src/generated/keep.ts")).toBe(true);
  });

  test("a list of negations alone matches nothing", () => {
    expect(matches(["!docs/**"], "src/app.ts")).toBe(false);
  });
});
