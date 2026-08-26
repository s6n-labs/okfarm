import type { TriggerEvent } from "./types.ts";

/**
 * Which copy of a workflow file GitHub runs.
 *
 * A run always uses the workflow file as it exists on the ref that triggered
 * it, and that ref is not the same for every event. `pull_request` runs the
 * pull request's own copy; `pull_request_target` deliberately runs the base
 * branch's, which is the whole point of the event and the reason a pull request
 * cannot introduce one. okfarm reads each definition from the same place, so
 * that a workflow file added by a pull request is expected exactly when GitHub
 * would run it.
 */
export type SourceKind = "head" | "base";

export function sourceFor(event: TriggerEvent): SourceKind {
  switch (event) {
    case "pull_request":
    case "push":
      return "head";
    case "pull_request_target":
      return "base";
  }
}

export type WorkflowSources<T> = Readonly<Partial<Record<SourceKind, T>>>;
