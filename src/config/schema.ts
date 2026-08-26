import * as v from "valibot";
import { compileList, PatternError } from "../workflow/pattern.ts";
import { TRIGGER_EVENTS } from "../workflow/types.ts";

/** A list of GitHub Actions filter patterns, rejected here rather than at match time. */
const patternList = v.pipe(
  v.array(v.string()),
  v.check((patterns) => {
    try {
      compileList(patterns);
      return true;
    } catch (error) {
      return !(error instanceof PatternError);
    }
  }, "contains a pattern that does not compile"),
);

/**
 * Conclusions a required run may finish with and still count as a pass.
 * `failure` is deliberately not offered: a configuration file is not the place
 * to decide that a failing run is fine.
 */
const passConclusionSchema = v.picklist([
  "success",
  "skipped",
  "neutral",
  "cancelled",
  "action_required",
  "stale",
]);

export const configSchema = v.strictObject({
  version: v.literal(1),
  check: v.optional(
    v.strictObject({
      name: v.optional(v.pipe(v.string(), v.minLength(1)), "okfarm"),
    }),
    {},
  ),
  /**
   * Which workflow files okfarm governs, by their name under
   * `.github/workflows`. A workflow outside this set is neither expected nor
   * required, however it finishes.
   */
  workflows: v.optional(
    v.strictObject({
      include: v.optional(patternList, ["**"]),
      exclude: v.optional(patternList, []),
    }),
    {},
  ),
  /**
   * The triggers okfarm reasons about, in order of preference: a workflow that
   * listens for several is reported under the first of these it declares. A run
   * started by any other event is ignored entirely.
   */
  events: v.optional(
    v.pipe(v.array(v.picklist(TRIGGER_EVENTS)), v.minLength(1, "must list an event")),
    ["pull_request"],
  ),
  /**
   * What to do with a run okfarm did not expect but GitHub started anyway.
   * `require` is the safe answer: okfarm reading a filter more narrowly than
   * GitHub does must not be the reason a red run goes unnoticed.
   */
  unexpectedRuns: v.optional(v.picklist(["require", "ignore"]), "require"),
  /**
   * What to do with a run okfarm expected that GitHub never started. `block`
   * reports the disagreement; `ignore` takes GitHub's word for it.
   */
  missingRuns: v.optional(v.picklist(["block", "ignore"]), "block"),
  pass: v.optional(
    v.pipe(v.array(passConclusionSchema), v.minLength(1, "must list a conclusion")),
    ["success", "skipped", "neutral"],
  ),
});

export type PassConclusion = v.InferOutput<typeof passConclusionSchema>;
export type Config = v.InferOutput<typeof configSchema>;

/** The check run name used before the configuration could be read. */
export const FALLBACK_CHECK_NAME = "okfarm";

/** Where the configuration is read from, on the default branch. */
export const CONFIG_PATH = ".github/okfarm.yml";

/** The directory GitHub reads workflow files from. Not configurable, by GitHub. */
export const WORKFLOWS_DIRECTORY = ".github/workflows";
