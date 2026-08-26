import type { Config } from "../config/schema.ts";
import { compileList, matchList, matches } from "../workflow/pattern.ts";
import { sourceFor, type WorkflowSources } from "../workflow/source.ts";
import type { EventFilter, TriggerEvent, WorkflowDefinition } from "../workflow/types.ts";
import {
  type Assessment,
  type Diff,
  type Expected,
  type PullRequestRefs,
  refOf,
  type Skipped,
  type Verdict,
} from "./types.ts";

/**
 * Whether a run should exist, read out of the workflow file the way GitHub
 * reads it. Pure: the diff and the refs are resolved before this is called.
 */

/** What `on: pull_request` means when no `types:` is written. */
const DEFAULT_PULL_REQUEST_TYPES: readonly string[] = ["opened", "synchronize", "reopened"];

/**
 * The one activity type that is guaranteed to have fired at the commit being
 * evaluated: a pull request reaches its current head either by being opened or
 * by being pushed to, and only `synchronize` covers the second. A workflow
 * without it may well have run — it is just not one okfarm can *insist* on, so
 * it is required only if a run actually turned up.
 */
const REQUIRED_TYPE = "synchronize";

/** Which ref an event's branch filter is matched against. */
function filteredRef(event: TriggerEvent, refs: PullRequestRefs): string {
  // `push` names the branch that was pushed; the rest name the branch being
  // merged into.
  return event === "push" ? refs.head : refs.base;
}

function typesAccepted(event: TriggerEvent, filter: EventFilter): boolean {
  if (event === "push") {
    // `push` has no activity types.
    return true;
  }
  return (filter.types ?? DEFAULT_PULL_REQUEST_TYPES).includes(REQUIRED_TYPE);
}

function branchAccepted(event: TriggerEvent, filter: EventFilter, refs: PullRequestRefs): boolean {
  const ref = filteredRef(event, refs);
  if (filter.branches !== undefined) {
    return matches(filter.branches, ref);
  }
  if (filter.branchesIgnore !== undefined) {
    return !matches(filter.branchesIgnore, ref);
  }
  return true;
}

/**
 * `paths` starts the workflow when at least one changed file matches, and
 * `paths-ignore` when at least one changed file does not. The file that decided
 * it travels out with the answer, so the check output can name it.
 */
function pathsAccepted(filter: EventFilter, diff: Diff): Expected | Skipped {
  if (filter.paths === undefined && filter.pathsIgnore === undefined) {
    return { kind: "unfiltered" };
  }
  // A filter cannot be applied to files that were never read: the one unseen
  // path may be the one that matches. A diff okfarm did not read to the end
  // expects the run rather than concluding from the half of it that it saw.
  if (diff.truncated) {
    return { kind: "diff-unreadable" };
  }

  if (filter.paths !== undefined) {
    const patterns = compileList(filter.paths);
    for (const file of diff.files) {
      const match = matchList(patterns, file);
      if (match.matched && match.by !== null) {
        return { kind: "path-matched", file, pattern: match.by.source };
      }
    }
    return { kind: "paths" };
  }

  const patterns = compileList(filter.pathsIgnore ?? []);
  for (const file of diff.files) {
    if (!matchList(patterns, file).matched) {
      return { kind: "path-not-ignored", file };
    }
  }
  return { kind: "paths-ignore" };
}

function isExpected(result: Expected | Skipped): result is Expected {
  switch (result.kind) {
    case "unfiltered":
    case "path-matched":
    case "path-not-ignored":
    case "diff-unreadable":
      return true;
    default:
      return false;
  }
}

/** One event of one workflow: expected, or the reason it is not. */
function assessEvent(
  event: TriggerEvent,
  filter: EventFilter,
  refs: PullRequestRefs,
  diff: Diff,
): Verdict {
  // A pull request from a fork pushes to the fork, so no `push` event ever
  // reaches this repository and no run can exist to wait for.
  if (event === "push" && refs.isFork) {
    return { expected: false, because: { kind: "fork" } };
  }
  if (!typesAccepted(event, filter)) {
    return { expected: false, because: { kind: "types" } };
  }
  if (!branchAccepted(event, filter, refs)) {
    return { expected: false, because: { kind: "branches", ref: filteredRef(event, refs) } };
  }
  const paths = pathsAccepted(filter, diff);
  return isExpected(paths)
    ? { expected: true, event, because: paths }
    : { expected: false, because: paths };
}

/** Whether okfarm governs a workflow at all, by its name under `.github/workflows`. */
export function governs(config: Config, file: string): boolean {
  return matches(config.workflows.include, file) && !matches(config.workflows.exclude, file);
}

/** The same workflow file as each configured event's own copy of it sees it. */
export type WorkflowEntry = WorkflowSources<WorkflowDefinition>;

/**
 * The verdict for one workflow. The configured events are tried in the order
 * they are written and the first one that expects a run wins; when none does,
 * the reason reported is the one from the first configured event the workflow
 * listens for, because that is the filter a reader has come to look at.
 */
export function assess(
  config: Config,
  entry: WorkflowEntry,
  refs: PullRequestRefs,
  diff: Diff,
): Assessment {
  const named = entry.head ?? entry.base;
  if (named === undefined) {
    throw new Error("a workflow entry holds no definition");
  }
  const ref = refOf(named);

  if (!governs(config, named.file)) {
    return { workflow: ref, verdict: { expected: false, because: { kind: "excluded" } } };
  }

  let skipped: Verdict | null = null;
  for (const event of config.events) {
    // Each event reads its own copy of the file, so a `pull_request_target`
    // workflow that exists only in the pull request is not a workflow at all.
    const workflow = entry[sourceFor(event)];
    if (workflow === undefined) {
      continue;
    }
    const filter = workflow.triggers[event];
    if (filter === undefined) {
      continue;
    }
    const verdict = assessEvent(event, filter, refs, diff);
    if (verdict.expected) {
      return { workflow: refOf(workflow), verdict };
    }
    skipped ??= verdict;
  }

  return {
    workflow: ref,
    verdict: skipped ?? { expected: false, because: { kind: "no-trigger" } },
  };
}

/**
 * Every workflow file either copy holds, assessed once. A file present in only
 * one of them is still assessed: which events can see it is `assess`'s call.
 */
export function assessAll(
  config: Config,
  sources: WorkflowSources<readonly WorkflowDefinition[]>,
  refs: PullRequestRefs,
  diff: Diff,
): readonly Assessment[] {
  const entries = new Map<string, { head?: WorkflowDefinition; base?: WorkflowDefinition }>();

  for (const kind of ["head", "base"] as const) {
    for (const workflow of sources[kind] ?? []) {
      const entry = entries.get(workflow.path) ?? {};
      entry[kind] = workflow;
      entries.set(workflow.path, entry);
    }
  }

  return [...entries.values()].map((entry) => assess(config, entry, refs, diff));
}
