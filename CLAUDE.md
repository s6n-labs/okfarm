# CLAUDE.md

Guidance for Claude Code when working in this repository.

## What this project is

**okfarm** is a GitHub App that reads a repository's workflow files, works out which runs a pull
request's changed files should have started, and reports in one check run whether all of them
passed. It exists because a workflow skipped by a `paths` filter reports nothing at all, and a
required status check that never reports blocks the pull request forever.

The full user-facing specification lives in **[README.md](./README.md)**. **Whenever behaviour
changes, update the README as well.** The README is the specification; the implementation follows it.

## Stack

- **Language**: TypeScript (strict, ESM only)
- **Toolchain**: [Vite+](https://viteplus.dev) (`vp`) — Vite, Vitest, Oxlint, Oxfmt and tsdown behind one CLI
- **Package manager**: pnpm, pinned through `devEngines`. Vite+ itself comes from the `pnpm-workspace.yaml`
  catalog
- **Runtime**: Cloudflare Workers (`wrangler`). There is deliberately no second runtime adapter yet
- **Validation**: valibot (small enough to ship in a Worker)
- **GitHub API**: Octokit — `@octokit/core` with `restEndpointMethods`, `retry` and `throttling`, plus
  `@octokit/auth-app` in a WebCrypto-compatible setup. REST only: nothing okfarm reads is easier
  through GraphQL

### Commands

```console
$ vp install          # Install dependencies (pnpm underneath)
$ vp check            # Format + lint + typecheck (always run before committing)
$ vp check --fix      # Auto-fix
$ vp test             # Vitest (single run)
$ vp fmt              # Oxfmt only
$ vp lint             # Oxlint only
$ vp run schema       # Regenerate the JSON Schema after editing the config schema
$ wrangler dev        # Run the Worker locally
$ wrangler deploy     # Deploy
```

- **Bundling is wrangler's job.** Point wrangler at the Worker entry point directly; do not use `vp build`.
  Vite+ is used for check, test and task running.

## Layout and direction of dependencies

Everything under `src/` except `adapters/` is the core: runtime-agnostic, web standard APIs only.

```
src/
  config/                  # Parsing and validation of .github/okfarm.yml
  workflow/pattern.ts      # GitHub Actions filter patterns. Not globs — see below
  workflow/parse.ts        # A workflow file -> the `on:` triggers, and nothing else
  workflow/source.ts       # Which ref each event runs its workflow file from
  policy/expect.ts         # (workflows, refs, diff) -> which runs should exist. Pure
  policy/decide.ts         # expectations + observed runs -> one Report. Pure
  check/                   # Building check run output (status / title / summary)
  handlers/                # Per-event webhook handling, talking to GitHub through ports
  ports.ts                 # GitHubApi, Env, Cache, Logger, Deferrer interfaces
  webhook.ts               # Signature verification and dispatch. (Request) => Promise<Response>
  adapters/                # The only place a runtime or a vendor SDK may be named
    github/                # GitHubApi implementation over Octokit (REST)
    cloudflare/            # Workers entry: env bindings, ctx.waitUntil, KV
    shared/                # Adapter-side helpers (logger, env)
schema/                    # JSON Schema for the config file, generated. Never edit by hand
scripts/                   # Generators run through `vp run`
test/
  fixtures/                # Real webhook payload samples
  fake-github.ts           # In-memory GitHubApi and test context
  architecture.test.ts     # Checks the layering rules below rather than trusting them
```

Unit tests live next to the code they cover as `*.test.ts`. `test/` holds fixtures and anything shared
between test files.

The entry point is a plain `(request: Request) => Promise<Response>` plus four ports, which is all another
runtime has to provide:

| Port       | Responsibility                            | Cloudflare implementation |
| ---------- | ----------------------------------------- | ------------------------- |
| `Env`      | Secrets and settings                      | Worker `env` bindings     |
| `Deferrer` | Work that continues after the response    | `ctx.waitUntil`           |
| `Cache`    | Config and workflow file cache (optional) | Workers KV                |
| `Logger`   | Structured logging                        | `console` (JSON)          |

`schema/` is also the Workers assets directory, with `not_found_handling: "none"` so that everything which
is not an asset still reaches the Worker. A request that matches one never reaches the script, which is why
serving the JSON Schema costs no invocations.

**Dependencies always point `adapters -> core`.**

- Never import from `adapters` inside core.
- Never import `node:*` inside core, and never touch `process.env` (everything goes through the `Env` port).
- Core may only use web standard APIs (`fetch`, `crypto.subtle`, `atob`, `TextDecoder`, …).
- Adding a new runtime must only require changes under `adapters/`.
- The first two rules are enforced by `no-restricted-imports` in `vite.config.ts`, which sets them for all
  of `src/` and takes them off `src/adapters/`, so `vp check` catches them;
  `test/architecture.test.ts` covers what a lint rule cannot see.

## Invariants

These map directly onto promises the README makes to users. Do not break them.

1. **okfarm's own configuration is read from the default branch only**, never from the pull request head,
   so the rules cannot be tampered with from a pull request. **Workflow definitions are the opposite**:
   each is read from the ref GitHub would run it from — the merge ref for `pull_request`, the base branch
   for `pull_request_target` — because the question is what GitHub will do, not what the default branch
   says. `workflow/source.ts` owns that mapping.
2. **Fail closed.** When a decision cannot be made (invalid config, unreadable workflow file, a diff or a
   run list that could not be read to the end), fail the check. An unread run is not a passing one.
3. **Required is expectations _plus_ observations.** Every run GitHub actually started for a governed
   workflow is required too, whether or not okfarm expected it. okfarm reading a filter more narrowly
   than GitHub does must never be the reason a red run goes unnoticed.
4. **When a filter is in doubt, expect the run.** Requiring one run too many is a check a human can
   clear; requiring one too few is a green tick on a pull request nothing tested.
5. **Upsert check runs.** Never create a duplicate check run for the same `(name, head_sha)`: look up the
   existing one and update it, create only if absent.
6. **Ignore our own results.** Return early from a `check_run` **completion** produced by this app, to
   avoid infinite loops. `rerequested` and `requested_action` are the opposite: GitHub sends them only to
   the app owning the check run, so handle them precisely when the app _is_ ours.
7. **Never process a request that fails signature verification.** Compare in constant time.
8. **Respond 202 immediately and continue the work through the `Deferrer` port**, to stay inside GitHub's
   10-second webhook timeout.
9. **Waiting is `in_progress`, never a conclusion.** A pull request whose runs have not finished leaves
   the check run incomplete, so a required check reads as pending rather than as a red cross that is
   going to clear itself.
10. **Own no state.** Caches must be safe to lose at any time. The workflow cache is keyed by blob SHA,
    so it is content-addressed and can never go stale.

## Testing policy

- **`policy/` and `workflow/pattern.ts` come first.** Table-driven tests: `(config, workflows, diff)` ->
  expectations, and `(expectations, runs)` -> `Report`. Every example in the README becomes a test case.
- The pattern table in the README is GitHub's own filter pattern cheat sheet. Keep
  `pattern.test.ts` in step with it, including the cases where these patterns are not globs.
- Test `config/` and `workflow/parse.ts` for both valid input and failures: unknown keys, version
  mismatch, malformed patterns, `paths` and `paths-ignore` together.
- Test `handlers/` against an in-memory fake `GitHubApi`. No network.
- Test signature verification with fixed vectors.
- Keep real webhook payloads under `test/fixtures/` and use them typed.
- Core tests run in a plain Node environment; anything needing workerd would stay in
  `adapters/cloudflare`.

## Conventions

- TypeScript strict. No `any`, no non-null assertions (`!`). Validate all external input.
- Pin every dependency to an exact version. No `^`, no `~`.
- No barrel files: import from the module that defines the thing.
- Model domain types (`Verdict`, `Requirement`, `Report`, `Expected`, `Skipped`) as discriminated unions
  and branch with `switch` so exhaustiveness checking applies.
- Keep the config schema and its validation in one place, deriving the types from the schema.
- Every reason a run is or is not required is a value, not a string built at the call site: the check
  output is rendered from it in `check/render.ts` and nowhere else.
- Structured JSON logs. Include `X-GitHub-Delivery` as the request id on every log line.
- Documentation and user-visible strings (check run title / summary) are in English.
- Conventional Commits for commit messages.

## GitHub API notes

- **Filter patterns are not globs.** `?` and `+` quantify what precedes them, exactly as in a regular
  expression, which is why `pattern.ts` compiles rather than walks segments. `**/` also stands for no
  directory at all, so `**/README.md` reaches the one in the root.
- Within one list, the **last** pattern that matches decides: a `!` after a positive pattern takes the
  path back out, and a positive one after that puts it back in.
- `paths` starts the workflow when **at least one** changed file matches; `paths-ignore` when at least
  one changed file does **not**. They are not each other's negation over the whole diff.
- A workflow run's conclusion already aggregates its jobs, which is why okfarm reasons about runs rather
  than trying to predict job names through a matrix.
- `pull_requests` is empty in `workflow_run` and `check_run` payloads for pull requests from forks. Fall
  back to `GET /repos/{owner}/{repo}/commits/{sha}/pulls`.
- `GET /repos/{owner}/{repo}/actions/runs?head_sha=` pages at 100. Bound the walk, and report a list that
  could not be read to the end as truncated.
- A re-run keeps the run number and raises `run_attempt`; a second trigger at the same commit raises the
  run number. Order by `(run_number, run_attempt)` and keep only the newest per `(path, event)`.
- `.github/workflows` is not read recursively by GitHub, and only `.yml` and `.yaml` are workflows.
- `GET /repos/{owner}/{repo}/git/blobs/{sha}` answers in base64 whatever the media type, wrapped at 60
  characters. Decode through `TextDecoder`, not `atob` alone: a workflow name may be any UTF-8.
- Check run `actions` are capped at three per run, with a 20 character label, a 40 character description
  and a 20 character identifier. Send the list on every upsert: it replaces, so omitting it leaves a
  stale button.
- Sending a `conclusion` completes a check run whatever `status` says, so send one only when finishing.
- REST goes through the typed wrappers (`octokit.rest.checks.create`, …), never raw `octokit.request`.
- The JSON Schema users point their editor at is generated from the valibot schema by `vp run schema`.
  It is committed, excluded from the formatter, and checked for drift in CI.
- Install retry and throttling plugins for rate limits and secondary rate limits.

## Do not

- Leak Cloudflare-specific types (`ExecutionContext`, `KVNamespace`, …) into core.
- Inline expectation logic into webhook handlers; it belongs in the pure functions under `policy/`.
- Bolt runtime-dependent arguments onto core functions for testing. Add a port instead.
- Read okfarm's own configuration from anywhere but the default branch.
- Read a workflow definition from anywhere but the ref its event would run it from.
- Log secrets (app private key, webhook secret, tokens).
- Swallow a failure and report the check as success.
