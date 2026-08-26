import { type CheckState, renderCheck } from "../check/render.ts";
import { FALLBACK_CHECK_NAME } from "../config/schema.ts";
import { decide } from "../policy/decide.ts";
import { assessAll } from "../policy/expect.ts";
import type { Observations, Report } from "../policy/types.ts";
import type { AppContext, GitHubApi, PullRequestState, RepoRef } from "../ports.ts";
import { loadConfig } from "./config.ts";
import { loadWorkflows, locationsFor, sourceKinds } from "./workflows.ts";

/**
 * GitHub queues a workflow run a moment after the event that starts it, so the
 * first look at a fresh commit often finds a run that is expected and not yet
 * there. That is indistinguishable from a run GitHub decided to skip, which is
 * the one thing okfarm must not get wrong, so it waits before saying so.
 *
 * Bounded, because the alternative is holding the delivery open forever: a run
 * that turns up later brings okfarm back with its own event, and the report
 * corrects itself.
 */
const MISSING_BACKOFF_MS = [5000, 10000, 15000] as const;

async function report(
  api: GitHubApi,
  repo: RepoRef,
  name: string,
  headSha: string,
  state: CheckState,
): Promise<void> {
  const output = renderCheck(state);
  await api.upsertCheckRun(repo, {
    name,
    headSha,
    status: output.status,
    conclusion: output.conclusion,
    title: output.title,
    summary: output.summary,
    actions: output.actions,
  });
}

/**
 * Re-read the runs while GitHub is still starting them. Returns the last report
 * seen — still missing something if the backoff runs out — or `null` when the
 * head moved and this evaluation is about a commit nobody is looking at.
 */
async function settle(
  context: AppContext,
  api: GitHubApi,
  repo: RepoRef,
  pullRequest: PullRequestState,
  first: Report,
  reportFor: (observations: Observations) => Report,
): Promise<Report | null> {
  let current = first;
  for (const delay of MISSING_BACKOFF_MS) {
    if (current.conclusion !== "missing") {
      return current;
    }
    await context.sleep(delay);
    const refreshed = await api.getPullRequestState(repo, pullRequest.number);
    if (refreshed !== null && refreshed.headSha !== pullRequest.headSha) {
      return null;
    }
    current = reportFor(await api.listWorkflowRuns(repo, pullRequest.headSha));
  }
  return current;
}

/**
 * Work out which runs this pull request should have started, compare that with
 * what GitHub actually reports for the head commit, and say so in the check run.
 */
export async function evaluatePullRequest(
  context: AppContext,
  api: GitHubApi,
  repo: RepoRef,
  pullNumber: number,
): Promise<void> {
  const result = await loadConfig(context, api, repo);

  // With a broken configuration the configured check name is unknown, so fail
  // closed under the default name — the one a ruleset is normally pointed at.
  const checkName = result.ok ? result.config.check.name : FALLBACK_CHECK_NAME;

  const pullRequest = await api.getPullRequestState(repo, pullNumber);
  if (pullRequest === null || pullRequest.state !== "open") {
    return;
  }

  if (!result.ok) {
    await report(api, repo, checkName, pullRequest.headSha, {
      kind: "invalid-config",
      errors: result.errors,
    });
    return;
  }

  const config = result.config;
  const loaded = await loadWorkflows(
    context,
    api,
    repo,
    sourceKinds(config),
    locationsFor(pullRequest.number, pullRequest.headSha, pullRequest.base),
  );
  if (!loaded.ok) {
    await report(api, repo, checkName, pullRequest.headSha, {
      kind: "invalid-workflows",
      failures: loaded.failures,
    });
    return;
  }

  const changed = await api.listChangedFiles(repo, pullNumber);
  const assessments = assessAll(
    config,
    loaded.sources,
    { base: pullRequest.base, head: pullRequest.head, isFork: pullRequest.isFork },
    { files: changed.files, truncated: changed.truncated },
  );

  const reportFor = (observations: Observations): Report =>
    decide(config, assessments, observations, changed.truncated);

  const first = reportFor(await api.listWorkflowRuns(repo, pullRequest.headSha));
  const settled = await settle(context, api, repo, pullRequest, first, reportFor);
  if (settled === null) {
    // The head moved while waiting; the push's own event re-evaluates it.
    return;
  }

  context.logger.info("evaluated", {
    pull: pullNumber,
    conclusion: settled.conclusion,
    required: settled.requirements.length,
  });
  await report(api, repo, checkName, pullRequest.headSha, { kind: "report", report: settled });
}
