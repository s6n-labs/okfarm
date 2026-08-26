import { CONFIG_PATH, WORKFLOWS_DIRECTORY } from "../config/schema.ts";
import type { Assessment, Report, Requirement, RequirementState } from "../policy/types.ts";

/** What GitHub is told the check run concluded with. `null` while it is still running. */
export type CheckConclusion = "success" | "failure" | "action_required";

/**
 * A button rendered under the check run in the Checks tab. GitHub caps a label
 * at 20 characters, a description at 40 and an identifier at 20, and accepts at
 * most three of them per check run.
 */
export interface CheckAction {
  readonly label: string;
  readonly description: string;
  readonly identifier: string;
}

/** The only button okfarm offers: look at the commit again. */
export const RECHECK_ACTION_IDENTIFIER = "recheck";

const RECHECK_ACTION: CheckAction = {
  label: "Re-check",
  description: "Look at this commit's runs again",
  identifier: RECHECK_ACTION_IDENTIFIER,
};

export interface CheckOutput {
  /**
   * A check run that is waiting stays `in_progress`, so a required check shows
   * as pending rather than as a red cross that will clear itself. Every other
   * state is an answer and completes the run.
   */
  readonly status: "in_progress" | "completed";
  readonly conclusion: CheckConclusion | null;
  readonly title: string;
  readonly summary: string;
  readonly actions: readonly CheckAction[];
}

/** Everything the check run has to be able to say. */
export type CheckState =
  | { readonly kind: "report"; readonly report: Report }
  | { readonly kind: "invalid-config"; readonly errors: readonly string[] }
  | {
      readonly kind: "invalid-workflows";
      readonly failures: readonly { readonly path: string; readonly errors: readonly string[] }[];
    };

const ICON: Record<RequirementState, string> = {
  passed: "✅",
  failed: "❌",
  running: "🟡",
  absent: "⚠️",
};

const STATE_LABEL: Record<RequirementState, string> = {
  passed: "passed",
  failed: "failed",
  running: "running",
  absent: "never started",
};

function code(text: string): string {
  return `\`${text}\``;
}

/** Why a run is required, as one cell of the table. */
function because(requirement: Requirement): string {
  const reason = requirement.because;
  switch (reason.kind) {
    case "unfiltered":
      return "no path filter";
    case "path-matched":
      return `${code(reason.pattern)} matched ${code(reason.file)}`;
    case "path-not-ignored":
      return `${code(reason.file)} is outside ${code("paths-ignore")}`;
    case "diff-unreadable":
      return "the diff was too long to filter";
    case "observed":
      return "started by GitHub";
  }
}

/** Why a workflow is not required, as one line of the collapsed list. */
function skippedBecause(assessment: Assessment): string {
  if (assessment.verdict.expected) {
    return "";
  }
  const reason = assessment.verdict.because;
  switch (reason.kind) {
    case "no-trigger":
      return "does not listen for a configured event";
    case "fork":
      return "the head branch is on a fork, so no `push` event reaches this repository";
    case "excluded":
      return `excluded by ${code("workflows.exclude")}`;
    case "types":
      return `${code("types")} does not include ${code("synchronize")}`;
    case "branches":
      return `the branch filter does not match ${code(reason.ref)}`;
    case "paths":
      return `no changed file matched ${code("paths")}`;
    case "paths-ignore":
      return `every changed file is covered by ${code("paths-ignore")}`;
  }
}

function runCell(requirement: Requirement): string {
  const run = requirement.run;
  if (run === null) {
    return "—";
  }
  const label = `#${run.runNumber}${run.attempt > 1 ? ` (attempt ${run.attempt})` : ""}`;
  return `[${label}](${run.url})`;
}

function table(requirements: readonly Requirement[]): readonly string[] {
  return [
    "| | Workflow | Event | Why | Run |",
    "| --- | --- | --- | --- | --- |",
    ...requirements.map((requirement) =>
      [
        "",
        `${ICON[requirement.state]} ${STATE_LABEL[requirement.state]}`,
        `${requirement.workflow.name} (${code(requirement.workflow.file)})`,
        code(requirement.event),
        because(requirement),
        runCell(requirement),
        "",
      ].join(" | "),
    ),
  ];
}

function skippedList(skipped: readonly Assessment[]): readonly string[] {
  if (skipped.length === 0) {
    return [];
  }
  return [
    "",
    "<details>",
    `<summary>${skipped.length} workflow${skipped.length === 1 ? "" : "s"} did not have to run</summary>`,
    "",
    ...skipped.map(
      (assessment) =>
        `- ${assessment.workflow.name} (${code(assessment.workflow.file)}): ${skippedBecause(assessment)}`,
    ),
    "",
    "</details>",
  ];
}

function countBy(report: Report, state: RequirementState): number {
  return report.requirements.filter((requirement) => requirement.state === state).length;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

interface Headline {
  readonly status: "in_progress" | "completed";
  readonly conclusion: CheckConclusion | null;
  readonly title: string;
  readonly lead: string;
  readonly recheck: boolean;
}

function headline(report: Report): Headline {
  const total = report.requirements.length;

  switch (report.conclusion) {
    case "passing":
      return total === 0
        ? {
            status: "completed",
            conclusion: "success",
            title: "Nothing had to run",
            lead: "No workflow was triggered by the files this pull request changes.",
            recheck: false,
          }
        : {
            status: "completed",
            conclusion: "success",
            title: `${plural(total, "run")} passed`,
            lead: "Every run this pull request should have started has passed.",
            recheck: false,
          };

    case "failing":
      return {
        status: "completed",
        conclusion: "failure",
        title: `${plural(countBy(report, "failed"), "run")} failed`,
        lead: "A run this pull request should have started did not pass.",
        recheck: true,
      };

    case "pending":
      return {
        status: "in_progress",
        conclusion: null,
        title: `Waiting for ${plural(countBy(report, "running"), "run")}`,
        lead: "okfarm reports again as each run finishes.",
        recheck: false,
      };

    case "missing":
      return {
        status: "completed",
        conclusion: "action_required",
        title: `${plural(countBy(report, "absent"), "run")} never started`,
        lead: [
          "okfarm read the workflow files and expected these runs for the files this pull request",
          "changes, but GitHub never started them. Either a filter reads differently than okfarm",
          `reads it, or the run was cancelled before it began. Exclude the workflow in \`${CONFIG_PATH}\``,
          "if it is not meant to gate this pull request.",
        ].join(" "),
        recheck: true,
      };

    case "unreadable":
      return {
        status: "completed",
        conclusion: "action_required",
        title: "Cannot read every run on this commit",
        lead: [
          "This commit has more workflow runs than okfarm reads, so it cannot tell whether they all",
          "passed. An unread run is not a passing one.",
        ].join(" "),
        recheck: true,
      };
  }
}

function reportOutput(report: Report): CheckOutput {
  const head = headline(report);
  const body = [
    head.lead,
    ...(report.diffTruncated
      ? [
          "",
          "> [!NOTE]",
          "> This pull request changes more files than okfarm reads, so path filters could not be " +
            "applied and every governed workflow is required.",
        ]
      : []),
    ...(report.requirements.length > 0 ? ["", ...table(report.requirements)] : []),
    ...skippedList(report.skipped),
  ];

  return {
    status: head.status,
    conclusion: head.conclusion,
    title: head.title,
    summary: body.join("\n"),
    actions: head.recheck ? [RECHECK_ACTION] : [],
  };
}

export function renderCheck(state: CheckState): CheckOutput {
  switch (state.kind) {
    case "report":
      return reportOutput(state.report);

    case "invalid-config":
      return {
        status: "completed",
        conclusion: "failure",
        title: `Invalid ${CONFIG_PATH}`,
        summary: [
          `okfarm could not read \`${CONFIG_PATH}\` from the default branch, so it cannot tell which`,
          "runs this pull request should have started:",
          "",
          ...state.errors.map((error) => `- ${error}`),
        ].join("\n"),
        actions: [],
      };

    case "invalid-workflows":
      return {
        status: "completed",
        conclusion: "failure",
        title: "Cannot read a workflow file",
        summary: [
          `okfarm could not read one of the files in \`${WORKFLOWS_DIRECTORY}\`, so it cannot tell`,
          "which runs this pull request should have started:",
          "",
          ...state.failures.flatMap((failure) => [
            `- \`${failure.path}\``,
            ...failure.errors.map((error) => `  - ${error}`),
          ]),
        ].join("\n"),
        actions: [RECHECK_ACTION],
      };
  }
}
