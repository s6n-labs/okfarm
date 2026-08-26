import { describe, expect, test } from "vite-plus/test";
import type { Report, Requirement, RunObservation } from "../policy/types.ts";
import { RECHECK_ACTION_IDENTIFIER, renderCheck } from "./render.ts";

function run(overrides: Partial<RunObservation> = {}): RunObservation {
  return {
    id: 1,
    path: ".github/workflows/ci.yml",
    name: "CI",
    event: "pull_request",
    status: "completed",
    conclusion: "success",
    runNumber: 42,
    attempt: 1,
    url: "https://github.com/siketyan/okfarm/actions/runs/1",
    ...overrides,
  };
}

function requirement(overrides: Partial<Requirement> = {}): Requirement {
  return {
    workflow: { path: ".github/workflows/ci.yml", file: "ci.yml", name: "CI" },
    event: "pull_request",
    state: "passed",
    run: run(),
    because: { kind: "unfiltered" },
    ...overrides,
  };
}

function report(overrides: Partial<Report> = {}): Report {
  return {
    conclusion: "passing",
    requirements: [requirement()],
    skipped: [],
    diffTruncated: false,
    ...overrides,
  };
}

describe("renderCheck", () => {
  test("everything passing completes the check run as a success", () => {
    const output = renderCheck({ kind: "report", report: report() });
    expect(output.status).toBe("completed");
    expect(output.conclusion).toBe("success");
    expect(output.title).toBe("1 run passed");
    expect(output.actions).toEqual([]);
  });

  test("nothing to run says so rather than counting to zero", () => {
    const output = renderCheck({ kind: "report", report: report({ requirements: [] }) });
    expect(output.conclusion).toBe("success");
    expect(output.title).toBe("Nothing had to run");
  });

  test("waiting leaves the check run in progress rather than concluding it", () => {
    // A required check that is pending blocks the merge without a red cross
    // that is going to clear itself.
    const output = renderCheck({
      kind: "report",
      report: report({
        conclusion: "pending",
        requirements: [requirement({ state: "running", run: run({ status: "in_progress" }) })],
      }),
    });
    expect(output.status).toBe("in_progress");
    expect(output.conclusion).toBeNull();
    expect(output.title).toBe("Waiting for 1 run");
  });

  test("a failure names the count and offers a re-check", () => {
    const output = renderCheck({
      kind: "report",
      report: report({
        conclusion: "failing",
        requirements: [
          requirement({ state: "failed", run: run({ conclusion: "failure" }) }),
          requirement({ state: "passed" }),
        ],
      }),
    });
    expect(output.conclusion).toBe("failure");
    expect(output.title).toBe("1 run failed");
    expect(output.actions.map((action) => action.identifier)).toEqual([RECHECK_ACTION_IDENTIFIER]);
  });

  test("a run that never started asks a human to look", () => {
    const output = renderCheck({
      kind: "report",
      report: report({
        conclusion: "missing",
        requirements: [requirement({ state: "absent", run: null })],
      }),
    });
    expect(output.status).toBe("completed");
    expect(output.conclusion).toBe("action_required");
    expect(output.title).toBe("1 run never started");
    expect(output.summary).toContain(".github/okfarm.yml");
  });

  test("the table says why each run is required and links the run", () => {
    const output = renderCheck({
      kind: "report",
      report: report({
        requirements: [
          requirement({
            because: { kind: "path-matched", file: "src/app.ts", pattern: "src/**" },
            run: run({ attempt: 3 }),
          }),
        ],
      }),
    });
    expect(output.summary).toContain("`src/**` matched `src/app.ts`");
    expect(output.summary).toContain(
      "[#42 (attempt 3)](https://github.com/siketyan/okfarm/actions/runs/1)",
    );
  });

  test("a run okfarm did not expect is labelled as one", () => {
    const output = renderCheck({
      kind: "report",
      report: report({ requirements: [requirement({ because: { kind: "observed" } })] }),
    });
    expect(output.summary).toContain("started by GitHub");
  });

  test("the workflows that did not have to run are listed, with the reason", () => {
    const output = renderCheck({
      kind: "report",
      report: report({
        skipped: [
          {
            workflow: { path: ".github/workflows/deploy.yml", file: "deploy.yml", name: "Deploy" },
            verdict: { expected: false, because: { kind: "paths" } },
          },
        ],
      }),
    });
    expect(output.summary).toContain("1 workflow did not have to run");
    expect(output.summary).toContain("no changed file matched `paths`");
  });

  test("a diff too long to filter is called out", () => {
    const output = renderCheck({
      kind: "report",
      report: report({ diffTruncated: true }),
    });
    expect(output.summary).toContain("more files than okfarm reads");
  });

  test("a rollup okfarm could not read to the end never reports a pass", () => {
    const output = renderCheck({
      kind: "report",
      report: report({ conclusion: "unreadable", requirements: [] }),
    });
    expect(output.conclusion).toBe("action_required");
  });

  test("an unreadable configuration fails the check with the messages", () => {
    const output = renderCheck({ kind: "invalid-config", errors: ["events: must list an event"] });
    expect(output.conclusion).toBe("failure");
    expect(output.summary).toContain("- events: must list an event");
  });

  test("an unreadable workflow file fails the check and names it", () => {
    const output = renderCheck({
      kind: "invalid-workflows",
      failures: [{ path: ".github/workflows/ci.yml", errors: ["the file is not valid YAML"] }],
    });
    expect(output.conclusion).toBe("failure");
    expect(output.summary).toContain("`.github/workflows/ci.yml`");
    expect(output.summary).toContain("the file is not valid YAML");
  });
});
