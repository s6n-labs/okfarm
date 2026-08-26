import { describe, expect, test } from "vite-plus/test";
import { toObservation, type WorkflowRunPayload } from "./runs.ts";

function payload(overrides: Partial<WorkflowRunPayload> = {}): WorkflowRunPayload {
  return {
    id: 19_384_756_102,
    name: "CI",
    path: ".github/workflows/ci.yml",
    event: "pull_request",
    status: "completed",
    conclusion: "success",
    run_number: 42,
    run_attempt: 1,
    html_url: "https://github.com/siketyan/okfarm/actions/runs/19384756102",
    ...overrides,
  };
}

describe("toObservation", () => {
  test("reads a run as GitHub reports it", () => {
    expect(toObservation(payload())).toEqual({
      id: 19_384_756_102,
      path: ".github/workflows/ci.yml",
      name: "CI",
      event: "pull_request",
      status: "completed",
      conclusion: "success",
      runNumber: 42,
      attempt: 1,
      url: "https://github.com/siketyan/okfarm/actions/runs/19384756102",
    });
  });

  test("a run with no name is named after its file, as GitHub displays it", () => {
    expect(toObservation(payload({ name: null })).name).toBe(".github/workflows/ci.yml");
  });

  test("a run with no attempt recorded is the first one", () => {
    expect(toObservation(payload({ run_attempt: undefined })).attempt).toBe(1);
  });

  test("a status okfarm does not know is not a finished one", () => {
    // Waiting for the next event beats concluding from a word we do not know.
    expect(toObservation(payload({ status: "something_new" })).status).toBe("in_progress");
    expect(toObservation(payload({ status: null })).status).toBe("in_progress");
  });

  test("the statuses GitHub does use are kept", () => {
    for (const status of [
      "queued",
      "in_progress",
      "completed",
      "waiting",
      "pending",
      "requested",
    ]) {
      expect(toObservation(payload({ status })).status).toBe(status);
    }
  });
});
