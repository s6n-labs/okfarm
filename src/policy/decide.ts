import type { Config } from "../config/schema.ts";
import { governs } from "./expect.ts";
import type {
  Assessment,
  Conclusion,
  Observations,
  Report,
  Requirement,
  RequirementState,
  RunObservation,
  WorkflowRef,
} from "./types.ts";

/**
 * Expectations and what GitHub actually reported, folded into the one answer
 * the check run gives.
 */

/** A requirement is a workflow and the event that started it, never a workflow alone. */
function keyOf(path: string, event: string): string {
  return `${path} ${event}`;
}

/**
 * Re-running a workflow keeps the run number and raises the attempt; a second
 * trigger at the same commit raises the run number. The newer of the two is the
 * one that counts, so a failure that has since been re-run green is not a
 * reason to keep blocking.
 */
function newer(a: RunObservation, b: RunObservation): RunObservation {
  if (a.runNumber !== b.runNumber) {
    return a.runNumber > b.runNumber ? a : b;
  }
  return a.attempt >= b.attempt ? a : b;
}

function stateOf(config: Config, run: RunObservation | null): RequirementState {
  if (run === null) {
    return "absent";
  }
  // A completed run without a conclusion is one GitHub has not finished writing
  // down, which is a wait rather than a result.
  if (run.status !== "completed" || run.conclusion === null) {
    return "running";
  }
  return (config.pass as readonly string[]).includes(run.conclusion) ? "passed" : "failed";
}

const STATE_ORDER: Record<RequirementState, number> = {
  failed: 0,
  absent: 1,
  running: 2,
  passed: 3,
};

/** What is in the way comes first, so the check output opens with the answer. */
function compare(a: Requirement, b: Requirement): number {
  const byState = STATE_ORDER[a.state] - STATE_ORDER[b.state];
  if (byState !== 0) {
    return byState;
  }
  const byName = a.workflow.name.localeCompare(b.workflow.name);
  return byName !== 0 ? byName : a.event.localeCompare(b.event);
}

/**
 * `failing` beats everything: a run that finished red is an answer, not a wait.
 * `pending` beats `missing` on purpose. While anything is still in flight
 * another event is coming, and a run that has not started yet may be held by a
 * concurrency group or waiting for a runner. Only once nothing at all is moving
 * is a run that never started evidence that GitHub never meant to start it.
 */
function conclude(states: readonly RequirementState[], missingBlocks: boolean): Conclusion {
  if (states.includes("failed")) {
    return "failing";
  }
  if (states.includes("running")) {
    return "pending";
  }
  if (missingBlocks && states.includes("absent")) {
    return "missing";
  }
  return "passing";
}

function refOfRun(run: RunObservation): WorkflowRef {
  return { path: run.path, file: run.path.slice(run.path.lastIndexOf("/") + 1), name: run.name };
}

/**
 * Every run okfarm has to account for: the ones the workflow files say should
 * exist, plus the ones GitHub started anyway.
 *
 * The second half is what keeps a disagreement about a filter from turning a
 * red run green. okfarm reading a pattern more narrowly than GitHub does must
 * never be the reason a failing run goes unnoticed.
 */
export function decide(
  config: Config,
  assessments: readonly Assessment[],
  observations: Observations,
  diffTruncated: boolean,
): Report {
  const expected = new Map<string, Requirement>();

  for (const assessment of assessments) {
    if (!assessment.verdict.expected) {
      continue;
    }
    const { event, because } = assessment.verdict;
    expected.set(keyOf(assessment.workflow.path, event), {
      workflow: assessment.workflow,
      event,
      state: "absent",
      run: null,
      because,
    });
  }

  const latest = new Map<string, RunObservation>();
  for (const run of observations.runs) {
    if (!(config.events as readonly string[]).includes(run.event)) {
      continue;
    }
    const key = keyOf(run.path, run.event);
    // A run okfarm did not expect still has to belong to a workflow it governs,
    // or it is none of its business.
    if (!expected.has(key) && !governs(config, refOfRun(run).file)) {
      continue;
    }
    const previous = latest.get(key);
    latest.set(key, previous === undefined ? run : newer(previous, run));
  }

  const requirements: Requirement[] = [];

  for (const [key, requirement] of expected) {
    const run = latest.get(key) ?? null;
    requirements.push({ ...requirement, state: stateOf(config, run), run });
  }

  if (config.unexpectedRuns === "require") {
    for (const [key, run] of latest) {
      if (expected.has(key)) {
        continue;
      }
      requirements.push({
        workflow: refOfRun(run),
        event: run.event,
        state: stateOf(config, run),
        run,
        because: { kind: "observed" },
      });
    }
  }

  requirements.sort(compare);

  const conclusion: Conclusion = observations.truncated
    ? // An unread run is not a passing one.
      "unreadable"
    : conclude(
        requirements.map((requirement) => requirement.state),
        config.missingRuns === "block",
      );

  return {
    conclusion,
    requirements,
    skipped: assessments.filter((assessment) => !assessment.verdict.expected),
    diffTruncated,
  };
}
