/**
 * Everything the core needs from the outside world. Adapters implement these;
 * the core never reaches past them.
 */

import type { CheckAction, CheckConclusion } from "./check/render.ts";
import type { Observations } from "./policy/types.ts";

export interface RepoRef {
  readonly owner: string;
  readonly repo: string;
}

export interface Logger {
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
  /** A child logger that repeats `fields` on every line (the delivery id). */
  with(fields: Record<string, unknown>): Logger;
}

/** Work that continues after the 202 response. */
export interface Deferrer {
  defer(work: () => Promise<void>): void;
}

/** Best-effort only: losing everything in here must stay correct. */
export interface Cache {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, ttlSeconds: number): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface Env {
  /** Also how the app recognises its own check run events. */
  readonly appId: string;
  readonly privateKey: string;
  readonly webhookSecret: string;
  readonly logLevel: "debug" | "info" | "warn" | "error";
  /** Seconds to cache the configuration file for. */
  readonly configCacheTtl: number;
  /**
   * Seconds to cache a parsed workflow file for. The key is the blob's SHA, so
   * the entry can never go stale; the ttl only bounds how long it is kept.
   */
  readonly workflowCacheTtl: number;
}

export interface PullRequestState {
  readonly number: number;
  readonly state: "open" | "closed" | "merged";
  readonly base: string;
  readonly head: string;
  readonly headSha: string;
  readonly isFork: boolean;
}

/** One entry of `.github/workflows`, as the contents API lists it. */
export interface WorkflowFileRef {
  /** Path from the repository root. */
  readonly path: string;
  /** The blob SHA, which is what the parsed workflow is cached under. */
  readonly sha: string;
}

export interface ChangedFiles {
  readonly files: readonly string[];
  /** `true` when the list was longer than okfarm read. */
  readonly truncated: boolean;
}

export interface CheckRunInput {
  readonly name: string;
  readonly headSha: string;
  /** `in_progress` leaves the check pending; `completed` needs a conclusion. */
  readonly status: "in_progress" | "completed";
  readonly conclusion: CheckConclusion | null;
  readonly title: string;
  readonly summary: string;
  /** Buttons for the Checks tab. Always sent, so an update clears stale ones. */
  readonly actions: readonly CheckAction[];
}

/**
 * Which ref a set of workflow files is read from. GitHub runs the workflow file
 * as it exists on the ref that triggered it, so okfarm reads it from the same
 * place rather than from wherever is convenient.
 */
export type WorkflowSource =
  | { readonly kind: "pull-request-merge"; readonly pullNumber: number; readonly fallback: string }
  | { readonly kind: "ref"; readonly ref: string };

export interface GitHubApi {
  /** Reads a file from the default branch. Never from the pull request head. */
  readDefaultBranchFile(repo: RepoRef, path: string): Promise<string | null>;
  /** The workflow files on a ref, or `null` when the directory does not exist. */
  listWorkflowFiles(
    repo: RepoRef,
    source: WorkflowSource,
  ): Promise<readonly WorkflowFileRef[] | null>;
  /** A blob by its SHA, which is why the result is safe to cache forever. */
  readBlob(repo: RepoRef, sha: string): Promise<string>;
  getPullRequestState(repo: RepoRef, pullNumber: number): Promise<PullRequestState | null>;
  listChangedFiles(repo: RepoRef, pullNumber: number): Promise<ChangedFiles>;
  /** Every workflow run GitHub reports for the head commit. */
  listWorkflowRuns(repo: RepoRef, headSha: string): Promise<Observations>;
  /** Updates the existing check run for `(name, headSha)`, or creates one. */
  upsertCheckRun(repo: RepoRef, input: CheckRunInput): Promise<void>;
  /** `workflow_run.pull_requests` is empty for forks, so this is the fallback. */
  findPullRequestsForSha(repo: RepoRef, sha: string): Promise<readonly number[]>;
}

export interface GitHubApiFactory {
  forInstallation(installationId: number): GitHubApi;
}

export interface AppContext {
  readonly github: GitHubApiFactory;
  readonly logger: Logger;
  readonly deferrer: Deferrer;
  /** Waiting for a run to appear, in the deferred work after the 202. */
  readonly sleep: (milliseconds: number) => Promise<void>;
  readonly env: Env;
  readonly cache?: Cache;
}
