import type { Config } from "../config/schema.ts";
import type { AppContext, GitHubApi, RepoRef, WorkflowSource } from "../ports.ts";
import { parseWorkflow } from "../workflow/parse.ts";
import { type SourceKind, sourceFor, type WorkflowSources } from "../workflow/source.ts";
import type { WorkflowDefinition } from "../workflow/types.ts";

/**
 * Loading the workflow files a pull request has to be judged against.
 *
 * The definitions are read from the ref each event would run them from, which
 * is `source.ts`'s call; this only fetches what those refs hold and turns it
 * into definitions.
 */

/** The extensions GitHub reads out of `.github/workflows`. Nothing else is a workflow. */
const WORKFLOW_EXTENSIONS = [".yml", ".yaml"] as const;

function isWorkflowFile(path: string): boolean {
  return WORKFLOW_EXTENSIONS.some((extension) => path.endsWith(extension));
}

export interface WorkflowFailure {
  readonly path: string;
  readonly errors: readonly string[];
}

export type WorkflowLoad =
  | { readonly ok: true; readonly sources: WorkflowSources<readonly WorkflowDefinition[]> }
  | { readonly ok: false; readonly failures: readonly WorkflowFailure[] };

/**
 * A blob's SHA is its content, so an entry under this key can never go stale
 * and needs no invalidation: the ttl only bounds how long it is kept.
 */
function blobKey(repo: RepoRef, sha: string): string {
  return `blob:${repo.owner}/${repo.repo}/${sha}`;
}

async function readWorkflowFile(
  context: AppContext,
  api: GitHubApi,
  repo: RepoRef,
  sha: string,
): Promise<string> {
  const key = blobKey(repo, sha);
  const cached = await context.cache?.get(key);
  if (cached !== null && cached !== undefined) {
    return cached;
  }
  const source = await api.readBlob(repo, sha);
  await context.cache?.put(key, source, context.env.workflowCacheTtl);
  return source;
}

/** Which copies of `.github/workflows` the configured events between them need. */
export function sourceKinds(config: Config): ReadonlySet<SourceKind> {
  return new Set(config.events.map(sourceFor));
}

/**
 * Where each copy is read from. `pull_request` runs the workflow file from the
 * merge ref rather than from the head commit, so that is what is read; the
 * fallback covers a pull request GitHub cannot merge, which has no merge ref.
 */
export function locationsFor(
  pullNumber: number,
  headSha: string,
  base: string,
): Record<SourceKind, WorkflowSource> {
  return {
    head: { kind: "pull-request-merge", pullNumber, fallback: headSha },
    base: { kind: "ref", ref: base },
  };
}

async function loadOne(
  context: AppContext,
  api: GitHubApi,
  repo: RepoRef,
  location: WorkflowSource,
): Promise<{ workflows: WorkflowDefinition[]; failures: WorkflowFailure[] }> {
  const workflows: WorkflowDefinition[] = [];
  const failures: WorkflowFailure[] = [];

  const listing = await api.listWorkflowFiles(repo, location);
  // A repository with no `.github/workflows` has no runs to wait for, which is
  // a perfectly good answer rather than an error.
  for (const file of (listing ?? []).filter((entry) => isWorkflowFile(entry.path))) {
    const source = await readWorkflowFile(context, api, repo, file.sha);
    const parsed = parseWorkflow(file.path, source);
    if (parsed.ok) {
      workflows.push(parsed.workflow);
      continue;
    }
    failures.push({ path: parsed.path, errors: parsed.errors });
  }

  return { workflows, failures };
}

/**
 * Fail closed: a workflow file okfarm cannot read is a run it cannot reason
 * about, so the check reports the parse errors rather than passing on the files
 * it did understand.
 */
export async function loadWorkflows(
  context: AppContext,
  api: GitHubApi,
  repo: RepoRef,
  kinds: ReadonlySet<SourceKind>,
  locations: Record<SourceKind, WorkflowSource>,
): Promise<WorkflowLoad> {
  const sources: { head?: readonly WorkflowDefinition[]; base?: readonly WorkflowDefinition[] } =
    {};
  const failures: WorkflowFailure[] = [];

  for (const kind of ["head", "base"] as const) {
    if (!kinds.has(kind)) {
      continue;
    }
    const loaded = await loadOne(context, api, repo, locations[kind]);
    sources[kind] = loaded.workflows;
    failures.push(...loaded.failures);
  }

  return failures.length > 0 ? { ok: false, failures } : { ok: true, sources };
}
