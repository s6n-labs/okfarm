# okfarm

A GitHub App that reads your workflow files and answers, in **one check run**, whether every run this
pull request should have started has passed.

- A workflow skipped by a `paths` filter reports **nothing at all** — not a pass, not a skip.
- A required status check that never reports **blocks the pull request forever**.

okfarm reads `.github/workflows`, works out which runs the pull request's changed files should have
started, compares that with the runs GitHub actually reports for the head commit, and rolls the answer
into a single check. Require **that** check instead, and a docs-only pull request goes green because
nothing had to run — not because everyone agreed to look away.

---

## Table of contents

- [The problem](#the-problem)
- [How it works](#how-it-works)
- [Setup](#setup)
- [Configuration](#configuration)
- [Filter patterns](#filter-patterns)
- [Day-to-day usage](#day-to-day-usage)
- [Check states](#check-states)
- [Permissions and security](#permissions-and-security)
- [Self-hosting](#self-hosting)
- [Limitations](#limitations)
- [Roadmap](#roadmap)

---

## The problem

You have a monorepo, and CI that only runs where it needs to:

```yaml
# .github/workflows/api.yml
name: API
on:
  pull_request:
    paths:
      - "services/api/**"
      - "packages/shared/**"
```

You also have a ruleset that requires the `build` check to pass before anything merges. Both are
reasonable. Together they deadlock.

A pull request that only touches `docs/` does not match `paths`, so GitHub **never queues the run**.
No run means no check run, and a required check that was never reported is not a failure GitHub can
show you — it is a check that is still expected. The pull request sits at "Expected — waiting for
status to be reported" until someone with admin rights merges past it.

### The usual workarounds, and what they cost

| Workaround                                                              | What it costs                                                                               |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Duplicate every workflow with a "always succeeds" twin of the same name | Two files per workflow to keep in step, and a green tick that means nothing                 |
| Drop the `paths` filter and run everything, every time                  | Minutes of runner time per pull request, on work nobody asked for                           |
| Move the filter into the job with `if:` and a change-detection action   | The filter now lives somewhere GitHub's own docs do not describe, and every job pays for it |
| Stop requiring the check                                                | Nothing is required any more                                                                |

Each one works. Each one asks you to give something up, and the twin-workflow trick asks you to keep
two files in step forever — which is exactly the sort of thing that quietly stops being true.

### What okfarm does instead

okfarm is a fifth option: **something that can read the filter**. It parses the same `on:` block GitHub
does, applies the same pattern rules to the pull request's changed files, and reports one check that
means what a required check should mean:

> Every run that should have started, started, and passed.

For a docs-only pull request that sentence is vacuously true, so the check is green and the merge
button works. For a pull request touching `services/api`, it is only true once the API workflow is
green.

You require `okfarm` in the ruleset, and nothing else.

---

## How it works

```mermaid
flowchart TD
    A["Pull request or workflow_run event"] --> B["Read .github/workflows<br/>from the ref GitHub would run"]
    B --> C["Read the pull request's changed files"]
    C --> D{"For each workflow:<br/>types, branches, paths"}
    D -->|"a filter matches"| E["Expected"]
    D -->|"no filter matches"| F["Not expected"]
    E --> G["Compare with the runs<br/>GitHub reports for the head SHA"]
    F -.->|"but a run exists anyway"| G
    G --> H{"All required runs passed?"}
    H -->|"yes"| I["Check: success"]
    H -->|"still running"| J["Check: in progress"]
    H -->|"a run failed"| K["Check: failure"]
    H -->|"a run never started"| L["Check: action_required"]
```

Three ideas carry the whole design.

1. **The expectation comes from the workflow file, not from a list you maintain.** okfarm implements
   GitHub's filter pattern rules — including the parts where they are not globs — and applies them to
   the pull request's diff. Nothing has to be repeated in a second place, so nothing can drift.

2. **Required is expectations _plus_ observations.** Every run GitHub actually started for a workflow
   okfarm governs is required as well, whether or not okfarm expected it. If okfarm ever reads a pattern
   more narrowly than GitHub does, the worst that happens is an unexpected run showing up in the table —
   never a failing run going unnoticed.

3. **Waiting is not a conclusion.** While runs are still going, okfarm's check run stays `in_progress`,
   so the required check reads as pending. A red cross that is going to clear itself teaches people to
   ignore red crosses.

### What counts as "should have started"

For each workflow file, for each event in [`events`](#reference):

| Filter                         | okfarm expects a run when                             |
| ------------------------------ | ----------------------------------------------------- |
| `types`                        | the list includes `synchronize` (see below)           |
| `branches` / `branches-ignore` | the base branch matches (the head branch, for `push`) |
| `paths`                        | at least one changed file matches                     |
| `paths-ignore`                 | at least one changed file does **not** match          |
| none of the above              | always                                                |

`types` deserves a word. A pull request arrives at its current head commit either by being opened or by
being pushed to, and only `synchronize` covers the second. So a workflow whose `types` omits
`synchronize` — `types: [labeled]`, say — is one okfarm cannot _insist_ has a run at this commit. It is
not expected. If a run turns up anyway, it is required like any other.

### Where each workflow file is read from

A run always uses the workflow file as it exists on the ref that triggered it, and okfarm reads each
definition from the same place:

| Event                 | Workflow file read from                     |
| --------------------- | ------------------------------------------- |
| `pull_request`        | the merge ref (the pull request's own copy) |
| `push`                | the pull request head                       |
| `pull_request_target` | the **base branch**                         |

This is not a detail. `pull_request_target` deliberately runs the base branch's copy, which is the whole
reason a pull request cannot introduce one — and okfarm agrees with GitHub about that rather than
expecting a run for a `pull_request_target` workflow the pull request just added.

okfarm's **own** configuration is the other way round: always the default branch, never the head, so a
pull request cannot rewrite the rules that govern it.

### Coming back

okfarm re-evaluates on `pull_request` (opened, reopened, synchronize, edited, ready_for_review) and on
every `workflow_run` — requested, in progress and completed. A run starting moves the check to pending;
a run finishing updates the table. Nothing has to be polled.

---

## Setup

### 1. Install the app

Install it on the repositories you want it to watch. It needs read access to contents, pull requests
and actions, and write access to checks — see [Permissions](#permissions-and-security).

### 2. Create a ruleset

**Rulesets** → **New branch ruleset**, targeting the branches you protect.

- Enable **Require status checks to pass**.
- Add **`okfarm`** as a required check.
- Remove the individual workflow checks you were requiring before. That is the point: okfarm speaks for
  them, and requiring both means the deadlock is still there.

> [!TIP]
> Keep one non-okfarm check required if it is a workflow with no `paths` filter at all — it costs
> nothing and gives you a second opinion while you get used to the app.

### 3. Add the configuration file

Optional. Without one, okfarm behaves as the [defaults](#reference) describe: every workflow under
`.github/workflows`, `pull_request` only, and a run that never started blocks.

```yaml
# .github/okfarm.yml
# yaml-language-server: $schema=https://okfarm.s6n.workers.dev/okfarm.schema.json
version: 1
```

---

## Configuration

`.github/okfarm.yml`, read from the **default branch**.

```yaml
# yaml-language-server: $schema=https://okfarm.s6n.workers.dev/okfarm.schema.json
version: 1

check:
  name: okfarm

workflows:
  include: ["**"]
  exclude:
    - "deploy.yml"
    - "nightly-*.yml"

events: [pull_request]

unexpectedRuns: require
missingRuns: block

pass: [success, skipped, neutral]
```

### Example: a monorepo

Nothing to configure. The workflows already say everything okfarm needs:

```yaml
# .github/workflows/api.yml
on:
  pull_request:
    paths: ["services/api/**", "packages/shared/**"]
```

```yaml
# .github/workflows/web.yml
on:
  pull_request:
    paths: ["apps/web/**", "packages/shared/**"]
```

```yaml
# .github/workflows/lint.yml
on: pull_request # no filter: always required
```

A pull request touching `packages/shared` requires all three. One touching `apps/web` requires web and
lint. One touching only `README.md` requires lint alone.

### Example: a workflow that must not gate

A nightly build, or a deploy that runs on merge and has no business blocking a pull request:

```yaml
workflows:
  exclude: ["deploy.yml", "nightly-*.yml"]
```

An excluded workflow is never expected, and its runs are never required however they finish.

### Example: also covering `pull_request_target`

```yaml
events: [pull_request, pull_request_target]
```

A workflow that listens for both is reported under the first of these it declares, so the order here is
an order of preference. Each is still read from its own ref.

> [!NOTE]
> `push` is worth adding only for repositories that do not take pull requests from forks. A fork's head
> branch is pushed to the fork, so no `push` event reaches your repository and no run could exist —
> okfarm knows this and does not expect one, but neither does it gate on one.

### Reference

| Key                 | Type                   | Default                       | Meaning                                                                                |
| ------------------- | ---------------------- | ----------------------------- | -------------------------------------------------------------------------------------- |
| `version`           | `1`                    | —                             | Required. The schema version                                                           |
| `check.name`        | string                 | `okfarm`                      | The check run's name, and what you require in the ruleset                              |
| `workflows.include` | filter patterns        | `["**"]`                      | Which files under `.github/workflows` okfarm governs, by file name                     |
| `workflows.exclude` | filter patterns        | `[]`                          | Taken back out of `include`                                                            |
| `events`            | list of trigger events | `[pull_request]`              | `pull_request`, `pull_request_target` or `push`. Runs from any other event are ignored |
| `unexpectedRuns`    | `require` \| `ignore`  | `require`                     | What to do with a run okfarm did not expect but GitHub started anyway                  |
| `missingRuns`       | `block` \| `ignore`    | `block`                       | What to do with a run okfarm expected that GitHub never started                        |
| `pass`              | list of conclusions    | `[success, skipped, neutral]` | Which conclusions count as a pass. `failure` is not offered                            |

`pass` accepts `success`, `skipped`, `neutral`, `cancelled`, `action_required` and `stale`. `failure` is
deliberately missing: a configuration file is not the place to decide that a failing run is fine.

Unknown keys are rejected rather than ignored, and a pattern that does not compile is rejected when the
file is read rather than at match time. An unreadable configuration fails the check under the name
`okfarm`, which is the one a ruleset is normally pointed at.

---

## Filter patterns

okfarm implements GitHub Actions filter patterns, and they are **not globs**:

| Token | Matches                                    |
| ----- | ------------------------------------------ |
| `*`   | zero or more characters, never `/`         |
| `**`  | zero or more characters, including `/`     |
| `?`   | zero or one of **what precedes it**        |
| `+`   | one or more of **what precedes it**        |
| `[…]` | one character from the set or the range    |
| `\x`  | the literal `x`                            |
| `!…`  | negates a pattern earlier in the same list |

A pattern matches the **whole** path or ref name, never a prefix of one, so `src` does not match
`src/app.ts` — `src/**` does. `**/` also stands for no directory at all, so `**/README.md` reaches the
one in the root directory.

Within one list the **last** pattern that matches decides:

```yaml
paths:
  - "src/**" # everything under src …
  - "!src/**.md" # … except the markdown …
  - "src/README.md" # … except this one
```

Two rules are worth stating plainly, because they are easy to get backwards:

- **`paths` starts the workflow when at least one changed file matches.** One matching file is enough,
  however many do not.
- **`paths-ignore` starts it when at least one changed file does _not_ match.** It is not the negation of
  `paths` over the whole diff — a pull request is skipped only when _every_ changed file is ignored.

The same patterns are used for `workflows.include` and `workflows.exclude`, where they are matched
against the file name under `.github/workflows` — `ci.yml`, not the whole path.

---

## Day-to-day usage

### A docs-only pull request

> ✅ **Nothing had to run**
>
> No workflow was triggered by the files this pull request changes.
>
> <details><summary>3 workflows did not have to run</summary>
>
> - API (`api.yml`): no changed file matched `paths`
> - Web (`web.yml`): no changed file matched `paths`
> - Deploy (`deploy.yml`): excluded by `workflows.exclude`
>
> </details>

Green, merge button live, and the collapsed list is there when someone asks why.

### A pull request that touches `services/api`

While the run is going, okfarm's check is pending:

> 🟡 **Waiting for 1 run**

and when it finishes:

> ✅ **2 runs passed**
>
> |           | Workflow          | Event          | Why                                                  | Run       |
> | --------- | ----------------- | -------------- | ---------------------------------------------------- | --------- |
> | ✅ passed | API (`api.yml`)   | `pull_request` | `services/api/**` matched `services/api/src/main.ts` | [#118](#) |
> | ✅ passed | Lint (`lint.yml`) | `pull_request` | no path filter                                       | [#642](#) |

### A pull request whose CI failed

> ❌ **1 run failed**
>
> |           | Workflow          | Event          | Why                                                  | Run       |
> | --------- | ----------------- | -------------- | ---------------------------------------------------- | --------- |
> | ❌ failed | API (`api.yml`)   | `pull_request` | `services/api/**` matched `services/api/src/main.ts` | [#119](#) |
> | ✅ passed | Lint (`lint.yml`) | `pull_request` | no path filter                                       | [#643](#) |

Re-run the API workflow and okfarm updates itself; a re-run's newer attempt is the one that counts, so a
failure that has since gone green stops blocking.

---

## Check states

| State                  | Check run                     | When                                                         |
| ---------------------- | ----------------------------- | ------------------------------------------------------------ |
| Nothing had to run     | `success`                     | No run was required, and none turned up                      |
| _N_ runs passed        | `success`                     | Every required run finished with a conclusion in `pass`      |
| Waiting for _N_ runs   | `in_progress` (no conclusion) | Something is still queued or running                         |
| _N_ runs failed        | `failure`                     | A required run finished outside `pass`                       |
| _N_ runs never started | `action_required`             | Nothing is running, and a run okfarm expected does not exist |
| Cannot read every run  | `action_required`             | More runs on the commit than okfarm reads                    |
| Invalid `okfarm.yml`   | `failure`                     | The configuration file does not parse or does not validate   |
| Cannot read a workflow | `failure`                     | A file in `.github/workflows` does not parse                 |

Every state except a pass and a wait carries a **Re-check** button in the Checks tab, which looks at the
commit again. **Re-run** on the check run itself does the same thing.

### "N runs never started"

This is the one state that says okfarm and GitHub disagree, and it is worth understanding rather than
silencing.

GitHub queues a run a moment after the event that starts it, so okfarm waits — re-reading the runs over
about thirty seconds — before reporting anything as missing. `workflow_run` events keep correcting the
report afterwards, so a run that turns up late clears the state by itself.

If it persists, one of these is true:

- **A filter reads differently than okfarm reads it.** Please [open an issue](https://github.com/siketyan/okfarm/issues)
  with the pattern and the path — that is a bug in okfarm.
- **The run was skipped deliberately** — `[skip ci]` in the commit message, or a `concurrency` group that
  cancelled it before it began. okfarm does not treat a deliberately skipped run as a passing one; see
  [Limitations](#limitations).
- **The workflow is not meant to gate pull requests.** Add it to `workflows.exclude`.

`missingRuns: ignore` turns the whole state off and takes GitHub's word for which runs should exist.
That is a real option, and it costs you the guarantee in the app's name.

---

## Permissions and security

### Repository permissions

| Permission    | Level | Why                                                   |
| ------------- | ----- | ----------------------------------------------------- |
| Contents      | Read  | `.github/okfarm.yml` and the workflow files           |
| Pull requests | Read  | The base and head refs, and the list of changed files |
| Actions       | Read  | The workflow runs on the head commit                  |
| Checks        | Write | Its own check run                                     |

okfarm never writes to a repository beyond its own check run. It cannot merge, cannot push, cannot
label, and asks for no permission that would let it.

### Webhook events

`pull_request`, `workflow_run`, `check_run`, `push`.

`push` is only used to drop the cached configuration when the default branch changes. Workflow files are
cached by their blob SHA, which is their content, so they need no invalidation at all.

### Guarantees by design

- **The configuration cannot be changed from a pull request.** It is read from the default branch.
- **A workflow definition is read from the ref GitHub would run it from**, so a `pull_request_target`
  workflow added by a pull request is not one okfarm expects — the same answer GitHub gives.
- **Unsigned deliveries are never processed.** The HMAC is verified through WebCrypto, which compares in
  constant time.
- **An unread run is not a passing one.** A list of runs or a diff that okfarm could not read to the end
  fails the check rather than concluding from the part it saw.
- **okfarm owns no state.** Everything it caches is safe to lose at any moment.
- **Secrets are never logged.** Logs are structured JSON carrying the delivery id, and nothing else.

---

## Self-hosting

okfarm is one Cloudflare Worker with no database.

### 1. Create the GitHub App

Under **Settings** → **Developer settings** → **GitHub Apps** → **New GitHub App**:

- **Webhook URL**: `https://<your-worker>/webhooks/github`
- **Webhook secret**: any long random string; you will need it again
- **Permissions and events**: as [above](#permissions-and-security)

Generate a private key. GitHub issues a PKCS#1 PEM, and WebCrypto only signs with PKCS#8:

```console
$ openssl pkcs8 -topk8 -inform PEM -outform PEM -nocrypt -in key.pem -out key.pkcs8.pem
```

okfarm says so explicitly if you skip this step, rather than failing somewhere inside the JWT signing.

### 2. Deploy

```console
$ vp install
$ wrangler secret put GITHUB_APP_ID          # the numeric id, not the slug
$ wrangler secret put GITHUB_APP_PRIVATE_KEY # the PKCS#8 PEM
$ wrangler secret put GITHUB_WEBHOOK_SECRET
$ wrangler deploy
```

`GET /health` answers `{"status":"ok"}` once it is up.

### 3. Optional: a KV cache

okfarm owns no state, so the binding may be left out entirely — without it the configuration and every
workflow file are fetched on each delivery. With it:

```jsonc
"kv_namespaces": [{ "binding": "CACHE", "id": "<your-kv-namespace-id>" }]
```

| Variable             | Default | Meaning                                                        |
| -------------------- | ------- | -------------------------------------------------------------- |
| `LOG_LEVEL`          | `info`  | `debug`, `info`, `warn` or `error`                             |
| `CONFIG_CACHE_TTL`   | `60`    | Seconds to cache `.github/okfarm.yml` for                      |
| `WORKFLOW_CACHE_TTL` | `86400` | Seconds to keep a workflow file, which is keyed by its content |

---

## Limitations

- **Workflow-level, not job-level.** okfarm reasons about runs, not about the jobs inside them. That is
  usually what you want — a run's conclusion already aggregates its jobs, so a failing job fails the run
  — but okfarm cannot express "require the `build` job of `ci.yml` and not the `e2e` one".
- **`[skip ci]` is not honoured.** A run you deliberately skipped is not a run that passed, so okfarm
  reports it as never started. Use `workflows.exclude` or `missingRuns: ignore` if you disagree.
- **Very large diffs cannot be filtered.** okfarm reads up to 3,000 changed files. Past that it stops
  filtering and requires every workflow it governs, because a filter cannot be applied to files that
  were never read.
- **Runs from events okfarm does not model are invisible.** `schedule`, `workflow_dispatch`,
  `repository_dispatch`, `merge_group` and the rest are neither expected nor required.
- **A commit that heads several pull requests is evaluated once per pull request.** They share a check
  run name and a head SHA but not a diff, so the reports can legitimately differ — and the last one
  written is the one the Checks tab shows.
- **One deployment, one app id.** okfarm recognises its own check runs by the app id, so two deployments
  sharing a GitHub App would each ignore the other's.

---

## Roadmap

- Honour `[skip ci]` and the other skip instructions in the head commit message.
- Merge queues. `merge_group` runs happen on the queue's own temporary branch rather than on the pull
  request head, so covering them means following a second head, not adding a trigger to the list.
- Job-level requirements for workflows that say which jobs matter.
- A second runtime adapter, once the ports have earned it.

---

## License

MIT
