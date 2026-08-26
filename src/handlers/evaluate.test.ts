import { describe, expect, test } from "vite-plus/test";
import {
  createFakeGitHub,
  createTestContext,
  type FakeGitHubState,
  pullRequest,
  repo,
  run,
} from "../../test/fake-github.ts";
import { evaluatePullRequest } from "./evaluate.ts";

const CI = ".github/workflows/ci.yml";
const DOCS_FILTERED = `name: CI
on:
  pull_request:
    paths:
      - "src/**"
`;

async function evaluate(initial: Partial<FakeGitHubState>): Promise<FakeGitHubState> {
  const { api, state } = createFakeGitHub({
    pullRequests: new Map([[7, pullRequest()]]),
    workflowFiles: new Map([[CI, DOCS_FILTERED]]),
    ...initial,
  });
  const { context } = createTestContext(api);
  await evaluatePullRequest(context, api, repo, 7);
  return state;
}

function lastCheck(state: FakeGitHubState) {
  const check = state.checkRuns.at(-1);
  if (check === undefined) {
    throw new Error("no check run was written");
  }
  return check;
}

describe("evaluatePullRequest", () => {
  test("a pull request that touches nothing filtered passes with nothing to run", async () => {
    // The whole reason the app exists: a docs-only change gets a green required
    // check rather than a run that never reports.
    const state = await evaluate({ changedFiles: { files: ["docs/a.md"], truncated: false } });
    const check = lastCheck(state);
    expect(check.status).toBe("completed");
    expect(check.conclusion).toBe("success");
    expect(check.title).toBe("Nothing had to run");
  });

  test("a matching change waits for the run and then passes", async () => {
    const changedFiles = { files: ["src/app.ts"], truncated: false };
    const waiting = await evaluate({
      changedFiles,
      runs: { runs: [run({ status: "in_progress", conclusion: null })], truncated: false },
    });
    expect(lastCheck(waiting).status).toBe("in_progress");

    const done = await evaluate({ changedFiles, runs: { runs: [run()], truncated: false } });
    expect(lastCheck(done).conclusion).toBe("success");
  });

  test("a failing run fails the check", async () => {
    const state = await evaluate({
      changedFiles: { files: ["src/app.ts"], truncated: false },
      runs: { runs: [run({ conclusion: "failure" })], truncated: false },
    });
    expect(lastCheck(state).conclusion).toBe("failure");
  });

  test("a run that never starts is waited for before it is reported missing", async () => {
    const { api, state } = createFakeGitHub({
      pullRequests: new Map([[7, pullRequest()]]),
      workflowFiles: new Map([[CI, DOCS_FILTERED]]),
      changedFiles: { files: ["src/app.ts"], truncated: false },
    });
    const { context, slept } = createTestContext(api);
    await evaluatePullRequest(context, api, repo, 7);

    expect(slept).toEqual([5000, 10_000, 15_000]);
    expect(lastCheck(state).conclusion).toBe("action_required");
    expect(lastCheck(state).title).toBe("1 run never started");
  });

  test("a run that turns up during the wait clears the report", async () => {
    const { api, state } = createFakeGitHub({
      pullRequests: new Map([[7, pullRequest()]]),
      workflowFiles: new Map([[CI, DOCS_FILTERED]]),
      changedFiles: { files: ["src/app.ts"], truncated: false },
      nextRuns: [
        { runs: [], truncated: false },
        { runs: [run()], truncated: false },
      ],
      runs: { runs: [run()], truncated: false },
    });
    const { context, slept } = createTestContext(api);
    await evaluatePullRequest(context, api, repo, 7);

    expect(slept).toEqual([5000]);
    expect(lastCheck(state).conclusion).toBe("success");
    expect(state.checkRuns).toHaveLength(1);
  });

  test("a head that moves while okfarm waits reports nothing", async () => {
    const { api, state } = createFakeGitHub({
      pullRequests: new Map([[7, pullRequest()]]),
      workflowFiles: new Map([[CI, DOCS_FILTERED]]),
      changedFiles: { files: ["src/app.ts"], truncated: false },
      nextStates: [pullRequest(), pullRequest({ headSha: "beef" })],
    });
    const { context } = createTestContext(api);
    await evaluatePullRequest(context, api, repo, 7);

    // The push that moved it brings its own event.
    expect(state.checkRuns).toEqual([]);
  });

  test("a closed pull request is left alone", async () => {
    const state = await evaluate({
      pullRequests: new Map([[7, pullRequest({ state: "closed" })]]),
    });
    expect(state.checkRuns).toEqual([]);
  });

  test("an unreadable configuration fails the check under the default name", async () => {
    const state = await evaluate({ configSource: "version: 2\n" });
    expect(lastCheck(state).name).toBe("okfarm");
    expect(lastCheck(state).conclusion).toBe("failure");
    expect(lastCheck(state).title).toBe("Invalid .github/okfarm.yml");
  });

  test("the configured check name is used", async () => {
    const state = await evaluate({ configSource: "version: 1\ncheck:\n  name: required\n" });
    expect(lastCheck(state).name).toBe("required");
  });

  test("an unreadable workflow file fails the check rather than passing on the rest", async () => {
    const state = await evaluate({
      workflowFiles: new Map([
        [CI, DOCS_FILTERED],
        [".github/workflows/broken.yml", "on: [\n"],
      ]),
    });
    expect(lastCheck(state).conclusion).toBe("failure");
    expect(lastCheck(state).title).toBe("Cannot read a workflow file");
  });

  test("workflow definitions are read from the merge ref, as GitHub runs them", async () => {
    const state = await evaluate({});
    expect(state.listedRefs).toEqual(["pull/7/merge"]);
  });

  test("`pull_request_target` also reads the base branch", async () => {
    const state = await evaluate({
      configSource: "version: 1\nevents: [pull_request, pull_request_target]\n",
    });
    expect(state.listedRefs).toEqual(["pull/7/merge", "main"]);
  });

  test("the check run is written against the head that was evaluated", async () => {
    const state = await evaluate({ changedFiles: { files: ["docs/a.md"], truncated: false } });
    expect(lastCheck(state).headSha).toBe("c0ffee");
  });
});
