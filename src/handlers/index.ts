import * as v from "valibot";
import { RECHECK_ACTION_IDENTIFIER } from "../check/render.ts";
import type { AppContext, GitHubApi, RepoRef } from "../ports.ts";
import { invalidateConfig } from "./config.ts";
import { evaluatePullRequest } from "./evaluate.ts";
import {
  checkRunEventSchema,
  pullRequestEventSchema,
  pushEventSchema,
  type RepositoryPayload,
  workflowRunEventSchema,
} from "./payloads.ts";

/**
 * Actions that can change which runs a pull request should have started: a new
 * head, or a new base to filter branches against.
 */
const PULL_REQUEST_ACTIONS: ReadonlySet<string> = new Set([
  "opened",
  "reopened",
  "synchronize",
  "edited",
  "ready_for_review",
]);

/** `requested` puts a run on the board, `in_progress` and `completed` move it. */
const WORKFLOW_RUN_ACTIONS: ReadonlySet<string> = new Set([
  "requested",
  "in_progress",
  "completed",
]);

function toRepo(repository: RepositoryPayload): RepoRef {
  return { owner: repository.owner.login, repo: repository.name };
}

/**
 * Invariant: never react to a check run of ours *finishing*, or the app loops
 * forever. The Re-run and requested-action deliveries are the other way round —
 * GitHub only sends those to the app that owns the check run, so they are
 * handled precisely when this is true.
 */
function isOwnApp(context: AppContext, appId: number): boolean {
  return String(appId) === context.env.appId;
}

async function evaluateSha(
  context: AppContext,
  api: GitHubApi,
  repo: RepoRef,
  sha: string,
  known: readonly number[],
): Promise<void> {
  // `pull_requests` is empty for pull requests from forks, hence the fallback.
  const numbers = known.length > 0 ? known : await api.findPullRequestsForSha(repo, sha);
  for (const number of numbers) {
    await evaluatePullRequest(context, api, repo, number);
  }
}

export async function handleDelivery(
  context: AppContext,
  event: string,
  payload: unknown,
): Promise<void> {
  switch (event) {
    case "pull_request": {
      const parsed = v.safeParse(pullRequestEventSchema, payload);
      if (!parsed.success || !PULL_REQUEST_ACTIONS.has(parsed.output.action)) {
        return;
      }
      const api = context.github.forInstallation(parsed.output.installation.id);
      await evaluatePullRequest(
        context,
        api,
        toRepo(parsed.output.repository),
        parsed.output.pull_request.number,
      );
      return;
    }

    case "workflow_run": {
      const parsed = v.safeParse(workflowRunEventSchema, payload);
      if (!parsed.success || !WORKFLOW_RUN_ACTIONS.has(parsed.output.action)) {
        return;
      }
      const run = parsed.output.workflow_run;
      const api = context.github.forInstallation(parsed.output.installation.id);
      await evaluateSha(
        context,
        api,
        toRepo(parsed.output.repository),
        run.head_sha,
        run.pull_requests.map((pull) => pull.number),
      );
      return;
    }

    case "check_run": {
      const parsed = v.safeParse(checkRunEventSchema, payload);
      if (!parsed.success) {
        return;
      }
      const { action, check_run: checkRun, repository } = parsed.output;
      // Both deliveries reach only the app that owns the check run, and both
      // mean the same thing: look at this commit again. A `completed` of our
      // own would loop, and everyone else's arrives as `workflow_run` anyway.
      const asked =
        action === "rerequested" ||
        (action === "requested_action" &&
          parsed.output.requested_action?.identifier === RECHECK_ACTION_IDENTIFIER);
      if (!asked || !isOwnApp(context, checkRun.app.id)) {
        return;
      }
      const api = context.github.forInstallation(parsed.output.installation.id);
      await evaluateSha(
        context,
        api,
        toRepo(repository),
        checkRun.head_sha,
        checkRun.pull_requests.map((pull) => pull.number),
      );
      return;
    }

    case "push": {
      const parsed = v.safeParse(pushEventSchema, payload);
      if (!parsed.success) {
        return;
      }
      // The configuration lives on the default branch, so only that branch can
      // have changed it. Workflow files are cached by their blob SHA, so a push
      // that changes one invalidates nothing.
      if (parsed.output.ref !== `refs/heads/${parsed.output.repository.default_branch}`) {
        return;
      }
      await invalidateConfig(context, toRepo(parsed.output.repository));
      return;
    }

    default:
      context.logger.debug("event ignored");
  }
}
