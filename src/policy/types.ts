import type { TriggerEvent, WorkflowDefinition } from "../workflow/types.ts";

/** How a workflow is named in the check output. */
export interface WorkflowRef {
  readonly path: string;
  readonly file: string;
  readonly name: string;
}

export function refOf(workflow: WorkflowDefinition): WorkflowRef {
  return { path: workflow.path, file: workflow.file, name: workflow.name };
}

/** The only pull request facts an expectation depends on. */
export interface PullRequestRefs {
  readonly base: string;
  readonly head: string;
  /** A head branch on a fork never produces a `push` event in this repository. */
  readonly isFork: boolean;
}

export interface Diff {
  readonly files: readonly string[];
  /** `true` when okfarm did not get to the end of the list of changed files. */
  readonly truncated: boolean;
}

/** Why okfarm expects a run to exist. Each one is a sentence in the check output. */
export type Expected =
  | { readonly kind: "unfiltered" }
  | { readonly kind: "path-matched"; readonly file: string; readonly pattern: string }
  | { readonly kind: "path-not-ignored"; readonly file: string }
  /** The diff was longer than okfarm read, so the filters cannot be trusted. */
  | { readonly kind: "diff-unreadable" };

/** Why it does not. */
export type Skipped =
  | { readonly kind: "no-trigger" }
  | { readonly kind: "fork" }
  | { readonly kind: "excluded" }
  | { readonly kind: "types" }
  | { readonly kind: "branches"; readonly ref: string }
  | { readonly kind: "paths" }
  | { readonly kind: "paths-ignore" };

export type Verdict =
  | { readonly expected: true; readonly event: TriggerEvent; readonly because: Expected }
  | { readonly expected: false; readonly because: Skipped };

export interface Assessment {
  readonly workflow: WorkflowRef;
  readonly verdict: Verdict;
}

/** A workflow run as GitHub reported it for the head commit. */
export interface RunObservation {
  readonly id: number;
  /** The workflow file the run came from, from the repository root. */
  readonly path: string;
  readonly name: string;
  readonly event: string;
  readonly status: "queued" | "in_progress" | "completed" | "waiting" | "pending" | "requested";
  readonly conclusion: string | null;
  /** `(number, attempt)` orders re-runs of the same workflow at the same commit. */
  readonly runNumber: number;
  readonly attempt: number;
  readonly url: string;
}

export interface Observations {
  readonly runs: readonly RunObservation[];
  /** `true` when okfarm did not get to the end of the list of runs. */
  readonly truncated: boolean;
}

export type RequirementState = "passed" | "failed" | "running" | "absent";

/** One line of the check output: a run that has to exist and has to pass. */
export interface Requirement {
  readonly workflow: WorkflowRef;
  readonly event: string;
  readonly state: RequirementState;
  /** `null` when okfarm expected the run and GitHub never started it. */
  readonly run: RunObservation | null;
  /**
   * Why it is required. `observed` is a run okfarm did not expect but GitHub
   * started anyway: required all the same, because a disagreement about a
   * filter must never turn a red run green.
   */
  readonly because: Expected | { readonly kind: "observed" };
}

/**
 * What the check run says.
 *
 * - `failing`: a required run finished and did not pass. Final.
 * - `pending`: something is still running, so another event is coming.
 * - `missing`: nothing is running and a run okfarm expected never started —
 *   okfarm and GitHub disagree about a filter.
 * - `unreadable`: okfarm could not read the whole list of runs, so it cannot
 *   say that they all passed.
 */
export type Conclusion = "passing" | "failing" | "pending" | "missing" | "unreadable";

export interface Report {
  readonly conclusion: Conclusion;
  readonly requirements: readonly Requirement[];
  readonly skipped: readonly Assessment[];
  /** `true` when path filters were not applied because the diff was too long. */
  readonly diffTruncated: boolean;
}
