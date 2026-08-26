/**
 * Webhook payloads are external input, so only the handful of fields the app
 * actually reads are described here, and they are validated before use.
 */

import * as v from "valibot";

const repository = v.object({
  name: v.string(),
  owner: v.object({ login: v.string() }),
});

const installation = v.object({ id: v.number() });

const pullRequestRefs = v.optional(v.array(v.object({ number: v.number() })), []);

export const pullRequestEventSchema = v.object({
  action: v.string(),
  installation,
  repository,
  pull_request: v.object({ number: v.number() }),
});

/** The event okfarm is really built around: a run starting, finishing or being re-run. */
export const workflowRunEventSchema = v.object({
  action: v.string(),
  installation,
  repository,
  workflow_run: v.object({
    head_sha: v.string(),
    pull_requests: pullRequestRefs,
  }),
});

export const checkRunEventSchema = v.object({
  action: v.string(),
  installation,
  repository,
  check_run: v.object({
    head_sha: v.string(),
    app: v.object({ id: v.number() }),
    pull_requests: pullRequestRefs,
  }),
  /** Only on `requested_action`: which button was pressed. */
  requested_action: v.optional(v.object({ identifier: v.string() })),
});

export const pushEventSchema = v.object({
  installation,
  repository: v.object({
    name: v.string(),
    owner: v.object({ login: v.string() }),
    default_branch: v.string(),
  }),
  ref: v.string(),
});

export type RepositoryPayload = v.InferOutput<typeof repository>;
