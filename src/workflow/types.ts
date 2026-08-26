/**
 * A workflow file, reduced to the part that decides whether a run should exist
 * for a given pull request.
 */

/** The events okfarm reasons about. Everything else never produces a run it waits for. */
export const TRIGGER_EVENTS = ["pull_request", "pull_request_target", "push"] as const;

export type TriggerEvent = (typeof TRIGGER_EVENTS)[number];

export function isTriggerEvent(value: string): value is TriggerEvent {
  return (TRIGGER_EVENTS as readonly string[]).includes(value);
}

/**
 * The filters written under one event. `undefined` and an empty list are not
 * the same thing: `paths: []` is a filter nothing satisfies, while no `paths`
 * key at all is no filter.
 */
export interface EventFilter {
  /** `undefined` means GitHub's default set for the event. */
  readonly types?: readonly string[];
  readonly branches?: readonly string[];
  readonly branchesIgnore?: readonly string[];
  readonly paths?: readonly string[];
  readonly pathsIgnore?: readonly string[];
}

export interface WorkflowDefinition {
  /** Path from the repository root, e.g. `.github/workflows/ci.yml`. */
  readonly path: string;
  /** The file name on its own, which is what `workflows.exclude` is matched against. */
  readonly file: string;
  /** `name:`, falling back to the path — the same fallback GitHub displays. */
  readonly name: string;
  readonly triggers: Readonly<Partial<Record<TriggerEvent, EventFilter>>>;
}

export type WorkflowParseResult =
  | { readonly ok: true; readonly workflow: WorkflowDefinition }
  | { readonly ok: false; readonly path: string; readonly errors: readonly string[] };
