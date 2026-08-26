import { describe, expect, test } from "vite-plus/test";
import { defaultConfig } from "../config/parse.ts";
import type { Config } from "../config/schema.ts";
import { decide } from "./decide.ts";
import type { Assessment, Observations, RunObservation } from "./types.ts";

function config(overrides: Partial<Config> = {}): Config {
  return { ...defaultConfig(), ...overrides };
}

function expected(file: string, event = "pull_request"): Assessment {
  return {
    workflow: { path: `.github/workflows/${file}`, file, name: file },
    verdict: {
      expected: true,
      event: event as "pull_request",
      because: { kind: "unfiltered" },
    },
  };
}

function skipped(file: string): Assessment {
  return {
    workflow: { path: `.github/workflows/${file}`, file, name: file },
    verdict: { expected: false, because: { kind: "paths" } },
  };
}

function run(file: string, overrides: Partial<RunObservation> = {}): RunObservation {
  return {
    id: 1,
    path: `.github/workflows/${file}`,
    name: file,
    event: "pull_request",
    status: "completed",
    conclusion: "success",
    runNumber: 1,
    attempt: 1,
    url: `https://github.com/siketyan/okfarm/actions/runs/1`,
    ...overrides,
  };
}

function observations(...runs: readonly RunObservation[]): Observations {
  return { runs, truncated: false };
}

describe("decide", () => {
  test("nothing expected and nothing observed passes", () => {
    const report = decide(config(), [skipped("ci.yml")], observations(), false);
    expect(report.conclusion).toBe("passing");
    expect(report.requirements).toEqual([]);
    expect(report.skipped).toHaveLength(1);
  });

  test("every expected run passing passes", () => {
    const report = decide(config(), [expected("ci.yml")], observations(run("ci.yml")), false);
    expect(report.conclusion).toBe("passing");
    expect(report.requirements[0]?.state).toBe("passed");
  });

  test("a failed run fails, whatever else is still going", () => {
    const report = decide(
      config(),
      [expected("ci.yml"), expected("lint.yml")],
      observations(run("ci.yml", { conclusion: "failure" }), run("lint.yml", { status: "queued" })),
      false,
    );
    expect(report.conclusion).toBe("failing");
    // What is in the way comes first.
    expect(report.requirements.map((requirement) => requirement.state)).toEqual([
      "failed",
      "running",
    ]);
  });

  test("a run still going is pending", () => {
    const report = decide(
      config(),
      [expected("ci.yml")],
      observations(run("ci.yml", { status: "in_progress", conclusion: null })),
      false,
    );
    expect(report.conclusion).toBe("pending");
  });

  test("a completed run GitHub has not concluded yet is still running", () => {
    const report = decide(
      config(),
      [expected("ci.yml")],
      observations(run("ci.yml", { conclusion: null })),
      false,
    );
    expect(report.conclusion).toBe("pending");
  });

  test("an expected run that never started is missing", () => {
    const report = decide(config(), [expected("ci.yml")], observations(), false);
    expect(report.conclusion).toBe("missing");
    expect(report.requirements[0]?.state).toBe("absent");
  });

  test("a run still going outranks one that never started", () => {
    // Something is still moving, so another event is coming and the absent run
    // may yet be queued behind a concurrency group.
    const report = decide(
      config(),
      [expected("ci.yml"), expected("lint.yml")],
      observations(run("ci.yml", { status: "queued", conclusion: null })),
      false,
    );
    expect(report.conclusion).toBe("pending");
  });

  test("`missingRuns: ignore` takes GitHub's word for it", () => {
    const report = decide(
      config({ missingRuns: "ignore" }),
      [expected("ci.yml")],
      observations(),
      false,
    );
    expect(report.conclusion).toBe("passing");
  });

  test("a run okfarm did not expect is required all the same", () => {
    // A filter okfarm reads more narrowly than GitHub does must never be the
    // reason a red run goes unnoticed.
    const report = decide(
      config(),
      [skipped("ci.yml")],
      observations(run("ci.yml", { conclusion: "failure" })),
      false,
    );
    expect(report.conclusion).toBe("failing");
    expect(report.requirements[0]?.because).toEqual({ kind: "observed" });
  });

  test("`unexpectedRuns: ignore` leaves it out", () => {
    const report = decide(
      config({ unexpectedRuns: "ignore" }),
      [skipped("ci.yml")],
      observations(run("ci.yml", { conclusion: "failure" })),
      false,
    );
    expect(report.conclusion).toBe("passing");
    expect(report.requirements).toEqual([]);
  });

  test("a run from an event okfarm does not follow is ignored", () => {
    const report = decide(
      config(),
      [],
      observations(run("nightly.yml", { event: "schedule", conclusion: "failure" })),
      false,
    );
    expect(report.conclusion).toBe("passing");
  });

  test("an unexpected run of a workflow okfarm does not govern is ignored", () => {
    const report = decide(
      config({ workflows: { include: ["**"], exclude: ["deploy.yml"] } }),
      [],
      observations(run("deploy.yml", { conclusion: "failure" })),
      false,
    );
    expect(report.conclusion).toBe("passing");
  });

  test("the newest attempt of a re-run is the one that counts", () => {
    const report = decide(
      config(),
      [expected("ci.yml")],
      observations(
        run("ci.yml", { conclusion: "failure", attempt: 1 }),
        run("ci.yml", { conclusion: "success", attempt: 2 }),
      ),
      false,
    );
    expect(report.conclusion).toBe("passing");
    expect(report.requirements[0]?.run?.attempt).toBe(2);
  });

  test("a newer run number wins over an older one", () => {
    const report = decide(
      config(),
      [expected("ci.yml")],
      observations(
        run("ci.yml", { conclusion: "success", runNumber: 9, attempt: 3 }),
        run("ci.yml", { conclusion: "failure", runNumber: 10, attempt: 1 }),
      ),
      false,
    );
    expect(report.conclusion).toBe("failing");
  });

  test("one workflow started by two events is two requirements", () => {
    const report = decide(
      config({ events: ["pull_request", "push"] }),
      [expected("ci.yml"), expected("ci.yml", "push")],
      observations(run("ci.yml"), run("ci.yml", { event: "push", conclusion: "failure" })),
      false,
    );
    expect(report.conclusion).toBe("failing");
    expect(report.requirements).toHaveLength(2);
  });

  test("`skipped` and `neutral` pass by default; `cancelled` does not", () => {
    for (const conclusion of ["skipped", "neutral"]) {
      const report = decide(
        config(),
        [expected("ci.yml")],
        observations(run("ci.yml", { conclusion })),
        false,
      );
      expect(report.conclusion).toBe("passing");
    }
    const cancelled = decide(
      config(),
      [expected("ci.yml")],
      observations(run("ci.yml", { conclusion: "cancelled" })),
      false,
    );
    expect(cancelled.conclusion).toBe("failing");
  });

  test("`pass` decides which conclusions count", () => {
    const report = decide(
      config({ pass: ["success", "cancelled"] }),
      [expected("ci.yml")],
      observations(run("ci.yml", { conclusion: "cancelled" })),
      false,
    );
    expect(report.conclusion).toBe("passing");
  });

  test("a list of runs okfarm could not read to the end concludes nothing", () => {
    const report = decide(
      config(),
      [expected("ci.yml")],
      { runs: [run("ci.yml")], truncated: true },
      false,
    );
    expect(report.conclusion).toBe("unreadable");
  });
});
