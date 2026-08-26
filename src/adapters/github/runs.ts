import type { RunObservation } from "../../policy/types.ts";

/**
 * Turning the runs endpoint's answer into observations.
 *
 * Kept apart from the client so the narrowing that the REST types cannot do —
 * `status` is `string | null` on the wire — is a function with tests rather
 * than a cast in the middle of a request.
 */

const STATUSES: ReadonlySet<string> = new Set([
  "queued",
  "in_progress",
  "completed",
  "waiting",
  "pending",
  "requested",
]);

/** What the runs endpoint returns per run, as much of it as okfarm reads. */
export interface WorkflowRunPayload {
  readonly id: number;
  readonly name?: string | null;
  readonly path: string;
  readonly event: string;
  readonly status?: string | null;
  readonly conclusion?: string | null;
  readonly run_number: number;
  readonly run_attempt?: number;
  readonly html_url: string;
}

export function toObservation(run: WorkflowRunPayload): RunObservation {
  const status = run.status ?? "";
  return {
    id: run.id,
    path: run.path,
    // GitHub falls back to the path when a workflow has no `name:`, and so does
    // the parser; a run with neither is named after its file all the same.
    name: run.name ?? run.path,
    event: run.event,
    // An unknown status is not a finished one: treating it as still running
    // waits for the next event rather than concluding from a word we do not
    // know.
    status: STATUSES.has(status) ? (status as RunObservation["status"]) : "in_progress",
    conclusion: run.conclusion ?? null,
    runNumber: run.run_number,
    // `run_attempt` arrived after the endpoint did, and is absent on old runs.
    attempt: run.run_attempt ?? 1,
    url: run.html_url,
  };
}
