import { describe, expect, test } from "vite-plus/test";
import checkRunCompleted from "../../test/fixtures/check_run.completed.json" with { type: "json" };
import checkRunRequestedAction from "../../test/fixtures/check_run.requested_action.json" with { type: "json" };
import checkRunRerequested from "../../test/fixtures/check_run.rerequested.json" with { type: "json" };
import pullRequestOpened from "../../test/fixtures/pull_request.opened.json" with { type: "json" };
import pushToMain from "../../test/fixtures/push.json" with { type: "json" };
import workflowRunCompleted from "../../test/fixtures/workflow_run.completed.json" with { type: "json" };
import workflowRunRequested from "../../test/fixtures/workflow_run.requested.json" with { type: "json" };
import {
  createFakeGitHub,
  createTestContext,
  type FakeGitHubState,
  pullRequest,
} from "../../test/fake-github.ts";
import type { AppContext, Cache } from "../ports.ts";
import { handleDelivery } from "./index.ts";

const CI = ".github/workflows/ci.yml";
const HEAD_SHA = "c0ffee0000000000000000000000000000000000";

function setup(overrides: Partial<FakeGitHubState> = {}): {
  context: AppContext;
  state: FakeGitHubState;
} {
  const { api, state } = createFakeGitHub({
    pullRequests: new Map([[7, pullRequest({ headSha: HEAD_SHA })]]),
    workflowFiles: new Map([[CI, "name: CI\non: pull_request\n"]]),
    runs: {
      runs: [
        {
          id: 1,
          path: CI,
          name: "CI",
          event: "pull_request",
          status: "completed",
          conclusion: "success",
          runNumber: 1,
          attempt: 1,
          url: "https://github.com/siketyan/okfarm/actions/runs/1",
        },
      ],
      truncated: false,
    },
    ...overrides,
  });
  return { context: createTestContext(api).context, state };
}

function withPayload(payload: unknown, action: string): unknown {
  return { ...(payload as Record<string, unknown>), action };
}

describe("handleDelivery", () => {
  test("a pull request being opened is evaluated", async () => {
    const { context, state } = setup();
    await handleDelivery(context, "pull_request", pullRequestOpened);
    expect(state.checkRuns).toHaveLength(1);
  });

  test("an action that cannot change the answer is ignored", async () => {
    const { context, state } = setup();
    await handleDelivery(context, "pull_request", withPayload(pullRequestOpened, "labeled"));
    expect(state.checkRuns).toEqual([]);
  });

  test("a workflow run finishing is evaluated", async () => {
    const { context, state } = setup();
    await handleDelivery(context, "workflow_run", workflowRunCompleted);
    expect(state.checkRuns).toHaveLength(1);
  });

  test("a workflow run being queued is evaluated too", async () => {
    // Otherwise a pull request whose only run is still starting sits at
    // "never started" until something else happens to it.
    const { context, state } = setup();
    await handleDelivery(context, "workflow_run", workflowRunRequested);
    expect(state.checkRuns).toHaveLength(1);
  });

  test("a workflow run with no pull requests falls back to looking them up", async () => {
    // `pull_requests` is empty for a run on a fork's head.
    const { context, state } = setup();
    await handleDelivery(context, "workflow_run", workflowRunRequested);
    expect(state.checkRuns[0]?.headSha).toBe(HEAD_SHA);
  });

  test("our own check run completing is ignored, or the app loops", async () => {
    const { context, state } = setup();
    await handleDelivery(context, "check_run", checkRunCompleted);
    expect(state.checkRuns).toEqual([]);
  });

  test("Re-run on our own check run is honoured", async () => {
    const { context, state } = setup();
    await handleDelivery(context, "check_run", checkRunRerequested);
    expect(state.checkRuns).toHaveLength(1);
  });

  test("the Re-check button is honoured", async () => {
    const { context, state } = setup();
    await handleDelivery(context, "check_run", checkRunRequestedAction);
    expect(state.checkRuns).toHaveLength(1);
  });

  test("a button that is not ours is ignored", async () => {
    const { context, state } = setup();
    await handleDelivery(context, "check_run", {
      ...checkRunRequestedAction,
      requested_action: { identifier: "something-else" },
    });
    expect(state.checkRuns).toEqual([]);
  });

  test("a check run from another app is ignored", async () => {
    const { context, state } = setup();
    await handleDelivery(context, "check_run", {
      ...checkRunRerequested,
      check_run: { ...checkRunRerequested.check_run, app: { id: 99 } },
    });
    expect(state.checkRuns).toEqual([]);
  });

  test("a push to the default branch drops the cached configuration", async () => {
    const deleted: string[] = [];
    const cache: Cache = {
      get: async () => null,
      put: async () => {},
      delete: async (key) => {
        deleted.push(key);
      },
    };
    const { api } = createFakeGitHub();
    const { context } = createTestContext(api, { cache });
    await handleDelivery(context, "push", pushToMain);
    expect(deleted).toEqual(["config:siketyan/okfarm"]);
  });

  test("a push to another branch changes nothing", async () => {
    const deleted: string[] = [];
    const cache: Cache = {
      get: async () => null,
      put: async () => {},
      delete: async (key) => {
        deleted.push(key);
      },
    };
    const { api } = createFakeGitHub();
    const { context } = createTestContext(api, { cache });
    await handleDelivery(context, "push", { ...pushToMain, ref: "refs/heads/feature/login" });
    expect(deleted).toEqual([]);
  });

  test("an event okfarm does not subscribe to is ignored", async () => {
    const { context, state } = setup();
    await handleDelivery(context, "issue_comment", {});
    expect(state.checkRuns).toEqual([]);
  });

  test("a payload that does not parse is ignored rather than thrown on", async () => {
    const { context, state } = setup();
    await handleDelivery(context, "pull_request", { action: "opened" });
    expect(state.checkRuns).toEqual([]);
  });
});
