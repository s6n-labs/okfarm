import { describe, expect, test } from "vite-plus/test";
import { defaultConfig, parseConfig } from "./parse.ts";

function errors(source: string): readonly string[] {
  const result = parseConfig(source);
  return result.ok ? [] : result.errors;
}

describe("parseConfig", () => {
  test("a file with only a version is the default configuration", () => {
    const result = parseConfig("version: 1\n");
    expect(result).toEqual({ ok: true, config: defaultConfig() });
  });

  test("the defaults are the ones the README documents", () => {
    expect(defaultConfig()).toEqual({
      version: 1,
      check: { name: "okfarm" },
      workflows: { include: ["**"], exclude: [] },
      events: ["pull_request"],
      unexpectedRuns: "require",
      missingRuns: "block",
      pass: ["success", "skipped", "neutral"],
    });
  });

  test("reads a complete file", () => {
    const result = parseConfig(`
version: 1
check:
  name: required
workflows:
  include: ["ci*.yml"]
  exclude: ["ci-nightly.yml"]
events: [pull_request, pull_request_target]
unexpectedRuns: ignore
missingRuns: ignore
pass: [success]
`);
    expect(result).toEqual({
      ok: true,
      config: {
        version: 1,
        check: { name: "required" },
        workflows: { include: ["ci*.yml"], exclude: ["ci-nightly.yml"] },
        events: ["pull_request", "pull_request_target"],
        unexpectedRuns: "ignore",
        missingRuns: "ignore",
        pass: ["success"],
      },
    });
  });

  test("an unknown key is rejected rather than ignored", () => {
    expect(errors("version: 1\nrules: []\n")[0]).toMatch(/rules/);
  });

  test("a version other than 1 is rejected", () => {
    expect(errors("version: 2\n")[0]).toMatch(/version/);
  });

  test("an unknown event is rejected", () => {
    expect(errors("version: 1\nevents: [issue_comment]\n")[0]).toMatch(/^events\[0\]/);
  });

  test("an empty event list is rejected", () => {
    expect(errors("version: 1\nevents: []\n")).toEqual(["events: must list an event"]);
  });

  test("`failure` is not a conclusion a file may call a pass", () => {
    expect(errors("version: 1\npass: [failure]\n")[0]).toMatch(/^pass\[0\]/);
  });

  test("a pattern that does not compile is rejected here, not at match time", () => {
    expect(errors("version: 1\nworkflows:\n  include: ['v[0-9']\n")).toEqual([
      "workflows.include: contains a pattern that does not compile",
    ]);
  });

  test("a file that is not YAML never throws", () => {
    expect(errors("version: [\n")[0]).toMatch(/not valid YAML/);
  });

  test("the path in a message reads the way the file does", () => {
    expect(errors("version: 1\ncheck:\n  name: ''\n")[0]).toMatch(/^check\.name:/);
  });
});
