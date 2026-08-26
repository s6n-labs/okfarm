import type { Observations, RunObservation } from "../src/policy/types.ts";
import type {
  AppContext,
  ChangedFiles,
  CheckRunInput,
  Env,
  GitHubApi,
  Logger,
  PullRequestState,
  RepoRef,
  WorkflowFileRef,
  WorkflowSource,
} from "../src/ports.ts";

export interface FakeGitHubState {
  configSource: string | null;
  pullRequests: Map<number, PullRequestState>;
  /** Workflow file contents, keyed by path. The blob SHA is derived from the path. */
  workflowFiles: Map<string, string>;
  /** Files present only on the base branch, for `pull_request_target`. */
  baseWorkflowFiles: Map<string, string> | null;
  changedFiles: ChangedFiles;
  /** Consumed one per read, starting with the first, for tests that need the runs to change. */
  nextRuns: Observations[];
  runs: Observations;
  checkRuns: CheckRunInput[];
  /** Consumed one per read, for tests that move the head while okfarm waits. */
  nextStates: PullRequestState[];
  blobReads: string[];
  listedRefs: string[];
}

export function pullRequest(overrides: Partial<PullRequestState> = {}): PullRequestState {
  return {
    number: 7,
    state: "open",
    base: "main",
    head: "feature/login",
    headSha: "c0ffee",
    isFork: false,
    ...overrides,
  };
}

export function run(overrides: Partial<RunObservation> = {}): RunObservation {
  return {
    id: 1,
    path: ".github/workflows/ci.yml",
    name: "CI",
    event: "pull_request",
    status: "completed",
    conclusion: "success",
    runNumber: 1,
    attempt: 1,
    url: "https://github.com/siketyan/okfarm/actions/runs/1",
    ...overrides,
  };
}

/** The fake serves blobs by a SHA it invents from the path, so a rename is a new blob. */
function blobSha(path: string, source: string): string {
  return `${path}@${source.length}`;
}

/** An in-memory GitHub. No network, and every call is recorded. */
export function createFakeGitHub(initial: Partial<FakeGitHubState> = {}): {
  api: GitHubApi;
  state: FakeGitHubState;
} {
  const state: FakeGitHubState = {
    configSource: null,
    pullRequests: new Map(),
    workflowFiles: new Map(),
    baseWorkflowFiles: null,
    changedFiles: { files: [], truncated: false },
    nextRuns: [],
    runs: { runs: [], truncated: false },
    checkRuns: [],
    nextStates: [],
    blobReads: [],
    listedRefs: [],
    ...initial,
  };

  const filesFor = (source: WorkflowSource): Map<string, string> =>
    source.kind === "ref" && state.baseWorkflowFiles !== null
      ? state.baseWorkflowFiles
      : state.workflowFiles;

  const api: GitHubApi = {
    readDefaultBranchFile: async () => state.configSource,
    listWorkflowFiles: async (_repo: RepoRef, source): Promise<readonly WorkflowFileRef[]> => {
      state.listedRefs.push(source.kind === "ref" ? source.ref : `pull/${source.pullNumber}/merge`);
      return [...filesFor(source)].map(([path, content]) => ({
        path,
        sha: blobSha(path, content),
      }));
    },
    readBlob: async (_repo, sha) => {
      state.blobReads.push(sha);
      for (const files of [state.workflowFiles, state.baseWorkflowFiles ?? new Map()]) {
        for (const [path, content] of files) {
          if (blobSha(path, content) === sha) {
            return content;
          }
        }
      }
      throw new Error(`no such blob: ${sha}`);
    },
    getPullRequestState: async (_repo, pullNumber) =>
      state.nextStates.shift() ?? state.pullRequests.get(pullNumber) ?? null,
    listChangedFiles: async () => state.changedFiles,
    listWorkflowRuns: async () => state.nextRuns.shift() ?? state.runs,
    upsertCheckRun: async (_repo, input) => {
      state.checkRuns.push(input);
    },
    findPullRequestsForSha: async () => [...state.pullRequests.keys()],
  };

  return { api, state };
}

export const silentLogger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  with: () => silentLogger,
};

export const testEnv: Env = {
  appId: "1234",
  privateKey: "unused",
  webhookSecret: "secret",
  logLevel: "error",
  configCacheTtl: 60,
  workflowCacheTtl: 86_400,
};

/** A context whose deferred work starts immediately and can be awaited. */
export function createTestContext(
  api: GitHubApi,
  overrides: Partial<AppContext> = {},
): { context: AppContext; flush: () => Promise<void>; slept: number[] } {
  const deferred: Promise<void>[] = [];
  const slept: number[] = [];
  const context: AppContext = {
    github: { forInstallation: () => api },
    logger: silentLogger,
    deferrer: {
      defer: (work) => {
        deferred.push(work());
      },
    },
    sleep: async (milliseconds) => {
      // Record the backoff instead of living through it.
      slept.push(milliseconds);
    },
    env: testEnv,
    ...overrides,
  };

  return {
    context,
    slept,
    flush: async () => {
      await Promise.all(deferred);
    },
  };
}

export const repo: RepoRef = { owner: "siketyan", repo: "okfarm" };
