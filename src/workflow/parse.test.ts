import { describe, expect, test } from "vite-plus/test";
import { parseWorkflow } from "./parse.ts";

function ok(source: string) {
  const result = parseWorkflow(".github/workflows/ci.yml", source);
  if (!result.ok) {
    throw new Error(`expected a workflow, got: ${result.errors.join(", ")}`);
  }
  return result.workflow;
}

function errors(source: string): readonly string[] {
  const result = parseWorkflow(".github/workflows/ci.yml", source);
  return result.ok ? [] : result.errors;
}

describe("parseWorkflow", () => {
  test("reads the filters under an event", () => {
    const workflow = ok(`
name: CI
on:
  pull_request:
    branches: [main]
    paths:
      - "src/**"
      - "!src/**.md"
jobs:
  build:
    runs-on: ubuntu-24.04
`);

    expect(workflow.name).toBe("CI");
    expect(workflow.file).toBe("ci.yml");
    expect(workflow.triggers.pull_request).toEqual({
      branches: ["main"],
      paths: ["src/**", "!src/**.md"],
    });
  });

  test("a scalar filter is a list of one", () => {
    expect(ok("on:\n  push:\n    paths: src/**\n").triggers.push).toEqual({ paths: ["src/**"] });
  });

  test("an event with nothing under it has no filters", () => {
    expect(ok("on:\n  pull_request:\n").triggers.pull_request).toEqual({});
  });

  test("reads the list and the scalar forms of `on`", () => {
    expect(Object.keys(ok("on: [push, pull_request]\n").triggers).sort()).toEqual([
      "pull_request",
      "push",
    ]);
    expect(Object.keys(ok("on: pull_request\n").triggers)).toEqual(["pull_request"]);
  });

  test("events okfarm does not model are dropped rather than rejected", () => {
    const workflow = ok("on:\n  schedule:\n    - cron: '0 0 * * *'\n  pull_request:\n");
    expect(Object.keys(workflow.triggers)).toEqual(["pull_request"]);
  });

  test("a workflow with only `workflow_call` triggers nothing", () => {
    expect(ok("on:\n  workflow_call:\n").triggers).toEqual({});
  });

  test("the name falls back to the path, as GitHub's own display does", () => {
    expect(ok("on: pull_request\n").name).toBe(".github/workflows/ci.yml");
  });

  test("`on` read as a YAML 1.1 boolean is still found", () => {
    // Nothing in this repository parses that way, but a file written for a
    // 1.1 parser round-trips through one, and a workflow that silently looks
    // like it has no triggers is the worst possible failure here.
    expect(Object.keys(parseWorkflowFromBooleanKey().triggers)).toEqual(["pull_request"]);
  });

  test("a file that is not YAML is an error, not an empty workflow", () => {
    expect(errors("on: [\n")[0]).toMatch(/not valid YAML/);
  });

  test("a workflow with no `on:` is an error", () => {
    expect(errors("name: CI\njobs: {}\n")).toEqual(["the workflow has no `on:` key"]);
  });

  test("paths and paths-ignore together are rejected, as GitHub rejects them", () => {
    expect(errors("on:\n  pull_request:\n    paths: ['a']\n    paths-ignore: ['b']\n")).toEqual([
      "on.pull_request: paths and paths-ignore cannot both be set for one event",
    ]);
  });

  test("branches and branches-ignore together are rejected", () => {
    expect(
      errors("on:\n  pull_request:\n    branches: ['a']\n    branches-ignore: ['b']\n"),
    ).toEqual(["on.pull_request: branches and branches-ignore cannot both be set for one event"]);
  });

  test("a pattern that does not compile is named with its key", () => {
    expect(errors("on:\n  pull_request:\n    paths: ['v[0-9']\n")[0]).toBe(
      "on.pull_request.paths: a character class is never closed",
    );
  });

  test("a filter that is not a list of strings is rejected", () => {
    expect(errors("on:\n  pull_request:\n    paths: 12\n")[0]).toBe(
      "on.pull_request.paths: expected a string or a list of strings",
    );
  });
});

/** `{ true: { pull_request: null } }`, which is what a YAML 1.1 parser hands back. */
function parseWorkflowFromBooleanKey() {
  const result = parseWorkflow(
    ".github/workflows/ci.yml",
    // `yaml` follows YAML 1.2, so the quotes are what forces the key here.
    'name: CI\n"true":\n  pull_request:\n',
  );
  if (!result.ok) {
    throw new Error(result.errors.join(", "));
  }
  return result.workflow;
}
