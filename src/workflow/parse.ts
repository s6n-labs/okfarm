import { parse as parseYaml } from "yaml";
import { compileList, PatternError } from "./pattern.ts";
import {
  type EventFilter,
  isTriggerEvent,
  type TriggerEvent,
  type WorkflowDefinition,
  type WorkflowParseResult,
} from "./types.ts";

/**
 * Reading a workflow file. Only `name:` and `on:` are looked at — what a
 * workflow *does* is GitHub's business, and the run it reports is already the
 * aggregate of its jobs.
 */

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** `paths: src/**` is as legal as a list of one, and reads the same way. */
function asStringList(value: unknown): readonly string[] | null {
  if (typeof value === "string") {
    return [value];
  }
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
    return value;
  }
  return null;
}

/**
 * `on` is a YAML 1.1 boolean, and a parser following that edition hands back
 * `true` as the key. This one follows YAML 1.2, where it stays a string, but
 * the other spelling costs one lookup and saves a workflow that silently looks
 * like it has no triggers at all.
 */
function triggersOf(document: Record<string, unknown>): unknown {
  return document.on ?? document["true"];
}

interface Collected {
  readonly filters: Partial<Record<TriggerEvent, EventFilter>>;
  readonly errors: string[];
}

function readFilter(event: TriggerEvent, value: unknown, errors: string[]): EventFilter {
  // `pull_request:` with nothing under it is the event with no filters at all.
  if (value === null || value === undefined) {
    return {};
  }
  const body = asRecord(value);
  if (body === null) {
    errors.push(`on.${event}: expected a mapping of filters`);
    return {};
  }

  const filter: {
    types?: readonly string[];
    branches?: readonly string[];
    branchesIgnore?: readonly string[];
    paths?: readonly string[];
    pathsIgnore?: readonly string[];
  } = {};

  const keys = [
    ["types", "types"],
    ["branches", "branches"],
    ["branches-ignore", "branchesIgnore"],
    ["paths", "paths"],
    ["paths-ignore", "pathsIgnore"],
  ] as const;

  for (const [key, field] of keys) {
    if (!(key in body)) {
      continue;
    }
    const list = asStringList(body[key]);
    if (list === null) {
      errors.push(`on.${event}.${key}: expected a string or a list of strings`);
      continue;
    }
    if (field !== "types") {
      try {
        compileList(list);
      } catch (error) {
        const message = error instanceof PatternError ? error.message : String(error);
        errors.push(`on.${event}.${key}: ${message}`);
        continue;
      }
    }
    filter[field] = list;
  }

  // GitHub rejects the file outright rather than guessing which one wins.
  if (filter.paths !== undefined && filter.pathsIgnore !== undefined) {
    errors.push(`on.${event}: paths and paths-ignore cannot both be set for one event`);
  }
  if (filter.branches !== undefined && filter.branchesIgnore !== undefined) {
    errors.push(`on.${event}: branches and branches-ignore cannot both be set for one event`);
  }

  return filter;
}

/**
 * `on:` takes three shapes: one event name, a list of them, or a mapping of
 * event to filters. Events okfarm does not model are dropped here; they cannot
 * produce a run it is waiting for.
 */
function collectTriggers(value: unknown): Collected {
  const filters: Partial<Record<TriggerEvent, EventFilter>> = {};
  const errors: string[] = [];

  const names = asStringList(value);
  if (names !== null) {
    for (const name of names) {
      if (isTriggerEvent(name)) {
        filters[name] = {};
      }
    }
    return { filters, errors };
  }

  const mapping = asRecord(value);
  if (mapping === null) {
    errors.push("on: expected an event name, a list of them, or a mapping");
    return { filters, errors };
  }

  for (const [name, body] of Object.entries(mapping)) {
    if (isTriggerEvent(name)) {
      filters[name] = readFilter(name, body, errors);
    }
  }
  return { filters, errors };
}

/**
 * Parse one workflow file. Never throws: a file okfarm cannot read is a
 * decision it cannot make, and the caller fails the check run with these
 * messages rather than passing the pull request.
 */
export function parseWorkflow(path: string, source: string): WorkflowParseResult {
  let document: unknown;
  try {
    document = parseYaml(source);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, path, errors: [`the file is not valid YAML: ${message}`] };
  }

  const root = asRecord(document);
  if (root === null) {
    return { ok: false, path, errors: ["the file is not a YAML mapping"] };
  }

  const triggers = triggersOf(root);
  if (triggers === undefined) {
    return { ok: false, path, errors: ["the workflow has no `on:` key"] };
  }

  const collected = collectTriggers(triggers);
  if (collected.errors.length > 0) {
    return { ok: false, path, errors: collected.errors };
  }

  const file = path.slice(path.lastIndexOf("/") + 1);
  const workflow: WorkflowDefinition = {
    path,
    file,
    // GitHub shows the path when a workflow has no name of its own.
    name: typeof root.name === "string" && root.name !== "" ? root.name : path,
    triggers: collected.filters,
  };
  return { ok: true, workflow };
}
