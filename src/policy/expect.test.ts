import { describe, expect, test } from "vite-plus/test";
import { defaultConfig } from "../config/parse.ts";
import type { Config } from "../config/schema.ts";
import { parseWorkflow } from "../workflow/parse.ts";
import type { WorkflowDefinition } from "../workflow/types.ts";
import { assess, assessAll, governs } from "./expect.ts";
import type { Assessment, Diff, PullRequestRefs } from "./types.ts";

function workflow(source: string, path = ".github/workflows/ci.yml"): WorkflowDefinition {
  const result = parseWorkflow(path, source);
  if (!result.ok) {
    throw new Error(result.errors.join(", "));
  }
  return result.workflow;
}

function config(overrides: Partial<Config> = {}): Config {
  return { ...defaultConfig(), ...overrides };
}

const refs: PullRequestRefs = { base: "main", head: "feature/login", isFork: false };

function diff(...files: readonly string[]): Diff {
  return { files, truncated: false };
}

function verdictOf(assessment: Assessment) {
  return assessment.verdict.expected
    ? { expected: true, event: assessment.verdict.event, because: assessment.verdict.because.kind }
    : { expected: false, because: assessment.verdict.because.kind };
}

describe("assess", () => {
  test("a workflow with no path filter is expected whatever changed", () => {
    const assessment = assess(
      config(),
      { head: workflow("on: pull_request\n") },
      refs,
      diff("README.md"),
    );
    expect(verdictOf(assessment)).toEqual({
      expected: true,
      event: "pull_request",
      because: "unfiltered",
    });
  });

  test("`paths` is met by one changed file, and names it", () => {
    const assessment = assess(
      config(),
      { head: workflow("on:\n  pull_request:\n    paths: ['src/**']\n") },
      refs,
      diff("README.md", "src/app.ts"),
    );
    expect(assessment.verdict).toEqual({
      expected: true,
      event: "pull_request",
      because: { kind: "path-matched", file: "src/app.ts", pattern: "src/**" },
    });
  });

  test("`paths` that nothing changed matches is not expected", () => {
    const assessment = assess(
      config(),
      { head: workflow("on:\n  pull_request:\n    paths: ['src/**']\n") },
      refs,
      diff("README.md"),
    );
    expect(verdictOf(assessment)).toEqual({ expected: false, because: "paths" });
  });

  test("`paths-ignore` is escaped by one changed file outside it", () => {
    const assessment = assess(
      config(),
      { head: workflow("on:\n  pull_request:\n    paths-ignore: ['docs/**']\n") },
      refs,
      diff("docs/a.md", "src/app.ts"),
    );
    expect(assessment.verdict).toEqual({
      expected: true,
      event: "pull_request",
      because: { kind: "path-not-ignored", file: "src/app.ts" },
    });
  });

  test("`paths-ignore` covering every changed file is not expected", () => {
    const assessment = assess(
      config(),
      { head: workflow("on:\n  pull_request:\n    paths-ignore: ['docs/**']\n") },
      refs,
      diff("docs/a.md", "docs/b.md"),
    );
    expect(verdictOf(assessment)).toEqual({ expected: false, because: "paths-ignore" });
  });

  test("a diff okfarm could not read to the end expects the run anyway", () => {
    // GitHub stops filtering a diff past a certain size and runs the workflow.
    const assessment = assess(
      config(),
      { head: workflow("on:\n  pull_request:\n    paths: ['nothing/**']\n") },
      refs,
      { files: ["src/app.ts"], truncated: true },
    );
    expect(verdictOf(assessment)).toEqual({
      expected: true,
      event: "pull_request",
      because: "diff-unreadable",
    });
  });

  test("a branch filter is matched against the base branch", () => {
    const source = "on:\n  pull_request:\n    branches: ['release/**']\n";
    expect(verdictOf(assess(config(), { head: workflow(source) }, refs, diff("a")))).toEqual({
      expected: false,
      because: "branches",
    });
    expect(
      verdictOf(
        assess(config(), { head: workflow(source) }, { ...refs, base: "release/1" }, diff("a")),
      ),
    ).toEqual({ expected: true, event: "pull_request", because: "unfiltered" });
  });

  test("`branches-ignore` is the same filter the other way round", () => {
    const source = "on:\n  pull_request:\n    branches-ignore: ['main']\n";
    expect(verdictOf(assess(config(), { head: workflow(source) }, refs, diff("a")))).toEqual({
      expected: false,
      because: "branches",
    });
  });

  test("`push` filters branches by the head, since that is the branch pushed", () => {
    const source = "on:\n  push:\n    branches: ['feature/**']\n";
    const withPush = config({ events: ["push"] });
    expect(verdictOf(assess(withPush, { head: workflow(source) }, refs, diff("a")))).toEqual({
      expected: true,
      event: "push",
      because: "unfiltered",
    });
  });

  test("`push` is never expected of a fork head: the push lands on the fork", () => {
    const source = "on: push\n";
    const withPush = config({ events: ["push"] });
    expect(
      verdictOf(assess(withPush, { head: workflow(source) }, { ...refs, isFork: true }, diff("a"))),
    ).toEqual({ expected: false, because: "fork" });
  });

  test("types without `synchronize` are observed rather than insisted on", () => {
    // Nothing guarantees such a run exists at the commit being looked at.
    const assessment = assess(
      config(),
      { head: workflow("on:\n  pull_request:\n    types: [labeled]\n") },
      refs,
      diff("a"),
    );
    expect(verdictOf(assessment)).toEqual({ expected: false, because: "types" });
  });

  test("the default types include `synchronize`", () => {
    expect(
      verdictOf(assess(config(), { head: workflow("on: pull_request\n") }, refs, diff("a"))),
    ).toMatchObject({ expected: true });
  });

  test("a workflow listening for no configured event is not expected", () => {
    const assessment = assess(config(), { head: workflow("on: push\n") }, refs, diff("a"));
    expect(verdictOf(assessment)).toEqual({ expected: false, because: "no-trigger" });
  });

  test("an excluded workflow is not expected however it is written", () => {
    const excluded = config({ workflows: { include: ["**"], exclude: ["deploy.yml"] } });
    const assessment = assess(
      excluded,
      { head: workflow("on: pull_request\n", ".github/workflows/deploy.yml") },
      refs,
      diff("a"),
    );
    expect(verdictOf(assessment)).toEqual({ expected: false, because: "excluded" });
  });

  test("the configured events are tried in the order they are written", () => {
    const both = config({ events: ["push", "pull_request"] });
    const source = "on:\n  push:\n    paths: ['nothing/**']\n  pull_request:\n";
    expect(verdictOf(assess(both, { head: workflow(source) }, refs, diff("a")))).toEqual({
      expected: true,
      event: "pull_request",
      because: "unfiltered",
    });
  });

  test("a skip reports the first configured event the workflow listens for", () => {
    const both = config({ events: ["push", "pull_request"] });
    const source =
      "on:\n  push:\n    paths: ['nothing/**']\n  pull_request:\n    paths: ['none/**']\n";
    expect(verdictOf(assess(both, { head: workflow(source) }, refs, diff("a")))).toEqual({
      expected: false,
      because: "paths",
    });
  });

  test("`pull_request_target` reads the base branch's copy, never the pull request's", () => {
    // The whole point of the event: a pull request cannot introduce one.
    const target = config({ events: ["pull_request_target"] });
    const introduced = workflow("on: pull_request_target\n", ".github/workflows/new.yml");
    expect(verdictOf(assess(target, { head: introduced }, refs, diff("a")))).toEqual({
      expected: false,
      because: "no-trigger",
    });
    expect(
      verdictOf(assess(target, { head: introduced, base: introduced }, refs, diff("a"))),
    ).toEqual({ expected: true, event: "pull_request_target", because: "unfiltered" });
  });
});

describe("assessAll", () => {
  test("a workflow in either copy is assessed once", () => {
    const head = workflow("on: pull_request\n", ".github/workflows/ci.yml");
    const base = workflow("on: pull_request\n", ".github/workflows/old.yml");
    const assessments = assessAll(config(), { head: [head], base: [base] }, refs, diff("a"));
    expect(assessments.map((assessment) => assessment.workflow.file).sort()).toEqual([
      "ci.yml",
      "old.yml",
    ]);
  });
});

describe("governs", () => {
  test("include and exclude are filter patterns over the file name", () => {
    const only = config({ workflows: { include: ["ci*.yml"], exclude: ["ci-nightly.yml"] } });
    expect(governs(only, "ci.yml")).toBe(true);
    expect(governs(only, "ci-nightly.yml")).toBe(false);
    expect(governs(only, "deploy.yml")).toBe(false);
  });
});
