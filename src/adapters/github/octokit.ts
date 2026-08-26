import { createAppAuth } from "@octokit/auth-app";
import { Octokit } from "@octokit/core";
import { restEndpointMethods } from "@octokit/plugin-rest-endpoint-methods";
import { retry } from "@octokit/plugin-retry";
import { throttling } from "@octokit/plugin-throttling";
import { WORKFLOWS_DIRECTORY } from "../../config/schema.ts";
import type { Observations, RunObservation } from "../../policy/types.ts";
import type {
  ChangedFiles,
  CheckRunInput,
  Env,
  GitHubApi,
  GitHubApiFactory,
  Logger,
  PullRequestState,
  RepoRef,
  WorkflowFileRef,
  WorkflowSource,
} from "../../ports.ts";
import { decodeBlob, decodeContent } from "./content.ts";
import { toObservation } from "./runs.ts";

const AppOctokit = Octokit.plugin(restEndpointMethods, retry, throttling);

type AppOctokitInstance = InstanceType<typeof AppOctokit>;

/**
 * Three thousand changed files is GitHub's own ceiling for the endpoint. A
 * diff longer than that is reported as truncated rather than filtered.
 */
const CHANGED_FILE_PAGES = 30;

/**
 * A commit with three hundred workflow runs is a repository problem rather than
 * something to page through forever. Stopping short is reported as such: an
 * unread run is not a passing one.
 */
const RUN_PAGES = 3;

const PAGE_SIZE = 100;

function statusOf(error: unknown): number | null {
  if (typeof error !== "object" || error === null || !("status" in error)) {
    return null;
  }
  const status = (error as { status: unknown }).status;
  return typeof status === "number" ? status : null;
}

/** The refs a workflow source resolves to, in the order they are worth trying. */
function refsOf(source: WorkflowSource): readonly string[] {
  return source.kind === "ref"
    ? [source.ref]
    : // GitHub runs `pull_request` workflows from the merge ref. A pull request
      // that does not merge cleanly has none, and the head is the closest thing
      // to what GitHub would have used.
      [`refs/pull/${source.pullNumber}/merge`, source.fallback];
}

class OctokitGitHubApi implements GitHubApi {
  readonly #octokit: AppOctokitInstance;
  readonly #appId: number;

  constructor(octokit: AppOctokitInstance, appId: number) {
    this.#octokit = octokit;
    this.#appId = appId;
  }

  async readDefaultBranchFile(repo: RepoRef, path: string): Promise<string | null> {
    try {
      // No `ref`, so GitHub serves the default branch. The raw media type asks
      // for the file itself rather than a base64 envelope.
      const { data } = await this.#octokit.rest.repos.getContent({
        owner: repo.owner,
        repo: repo.repo,
        path,
        mediaType: { format: "raw" },
      });
      return decodeContent(path, data);
    } catch (error) {
      if (statusOf(error) === 404) {
        return null;
      }
      throw error;
    }
  }

  async #listDirectory(repo: RepoRef, ref: string): Promise<readonly WorkflowFileRef[] | null> {
    try {
      const { data } = await this.#octokit.rest.repos.getContent({
        owner: repo.owner,
        repo: repo.repo,
        path: WORKFLOWS_DIRECTORY,
        ref,
      });
      if (!Array.isArray(data)) {
        // A file where a directory was expected. Nothing to list, and nothing
        // to claim about what GitHub would run.
        return [];
      }
      // GitHub does not descend into subdirectories of `.github/workflows`.
      return data
        .filter((entry) => entry.type === "file")
        .map((entry) => ({ path: entry.path, sha: entry.sha }));
    } catch (error) {
      if (statusOf(error) === 404) {
        return null;
      }
      throw error;
    }
  }

  async listWorkflowFiles(
    repo: RepoRef,
    source: WorkflowSource,
  ): Promise<readonly WorkflowFileRef[] | null> {
    for (const ref of refsOf(source)) {
      const listing = await this.#listDirectory(repo, ref);
      if (listing !== null) {
        return listing;
      }
    }
    return null;
  }

  async readBlob(repo: RepoRef, sha: string): Promise<string> {
    const { data } = await this.#octokit.rest.git.getBlob({
      owner: repo.owner,
      repo: repo.repo,
      file_sha: sha,
    });
    return decodeBlob(sha, data.content, data.encoding);
  }

  async getPullRequestState(repo: RepoRef, pullNumber: number): Promise<PullRequestState | null> {
    try {
      const { data } = await this.#octokit.rest.pulls.get({
        owner: repo.owner,
        repo: repo.repo,
        pull_number: pullNumber,
      });
      return {
        number: data.number,
        state: data.merged ? "merged" : data.state === "open" ? "open" : "closed",
        base: data.base.ref,
        head: data.head.ref,
        headSha: data.head.sha,
        isFork: data.head.repo?.full_name !== data.base.repo.full_name,
      };
    } catch (error) {
      if (statusOf(error) === 404) {
        return null;
      }
      throw error;
    }
  }

  async listChangedFiles(repo: RepoRef, pullNumber: number): Promise<ChangedFiles> {
    const files: string[] = [];
    for (let page = 1; page <= CHANGED_FILE_PAGES; page += 1) {
      const { data } = await this.#octokit.rest.pulls.listFiles({
        owner: repo.owner,
        repo: repo.repo,
        pull_number: pullNumber,
        per_page: PAGE_SIZE,
        page,
      });
      // A rename changes two paths, and a filter may well be written against
      // the one the file left behind.
      for (const file of data) {
        files.push(file.filename);
        if (file.previous_filename !== undefined) {
          files.push(file.previous_filename);
        }
      }
      if (data.length < PAGE_SIZE) {
        return { files, truncated: false };
      }
    }
    return { files, truncated: true };
  }

  async listWorkflowRuns(repo: RepoRef, headSha: string): Promise<Observations> {
    const runs: RunObservation[] = [];
    for (let page = 1; page <= RUN_PAGES; page += 1) {
      const { data } = await this.#octokit.rest.actions.listWorkflowRunsForRepo({
        owner: repo.owner,
        repo: repo.repo,
        head_sha: headSha,
        per_page: PAGE_SIZE,
        page,
      });
      runs.push(...data.workflow_runs.map(toObservation));
      if (data.workflow_runs.length < PAGE_SIZE) {
        return { runs, truncated: false };
      }
    }
    return { runs, truncated: true };
  }

  async upsertCheckRun(repo: RepoRef, input: CheckRunInput): Promise<void> {
    // Invariant: one check run per (name, head sha). Look first, then update.
    const { data } = await this.#octokit.rest.checks.listForRef({
      owner: repo.owner,
      repo: repo.repo,
      ref: input.headSha,
      check_name: input.name,
      app_id: this.#appId,
    });

    const output = { title: input.title, summary: input.summary };
    // Always sent: `actions` replaces the list, so this clears a button that the
    // new state no longer offers.
    const actions = input.actions.map((action) => ({ ...action }));
    // A conclusion is what completes a check run, so it is sent only when the
    // run is finished. Sending one alongside `in_progress` completes it anyway.
    const progress =
      input.status === "completed" && input.conclusion !== null
        ? ({ status: "completed", conclusion: input.conclusion } as const)
        : ({ status: "in_progress" } as const);
    const existing = data.check_runs[0];

    if (existing !== undefined) {
      await this.#octokit.rest.checks.update({
        owner: repo.owner,
        repo: repo.repo,
        check_run_id: Number(existing.id),
        ...progress,
        output,
        actions,
      });
      return;
    }

    await this.#octokit.rest.checks.create({
      owner: repo.owner,
      repo: repo.repo,
      name: input.name,
      head_sha: input.headSha,
      ...progress,
      output,
      actions,
    });
  }

  async findPullRequestsForSha(repo: RepoRef, sha: string): Promise<readonly number[]> {
    const { data } = await this.#octokit.rest.repos.listPullRequestsAssociatedWithCommit({
      owner: repo.owner,
      repo: repo.repo,
      commit_sha: sha,
    });
    return data.filter((pull) => pull.state === "open").map((pull) => pull.number);
  }
}

export function createGitHubApiFactory(env: Env, logger: Logger): GitHubApiFactory {
  const appId = Number(env.appId);

  return {
    forInstallation(installationId: number): GitHubApi {
      const octokit = new AppOctokit({
        authStrategy: createAppAuth,
        auth: { appId: env.appId, privateKey: env.privateKey, installationId },
        throttle: {
          onRateLimit: (retryAfter: number, options: { method: string; url: string }): boolean => {
            logger.warn("rate limited", { retryAfter, url: options.url, method: options.method });
            return true;
          },
          onSecondaryRateLimit: (
            retryAfter: number,
            options: { method: string; url: string },
          ): boolean => {
            logger.warn("secondary rate limited", { retryAfter, url: options.url });
            return true;
          },
        },
      });
      return new OctokitGitHubApi(octokit, appId);
    },
  };
}
