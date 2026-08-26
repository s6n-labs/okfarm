/**
 * GitHub Actions filter patterns, as used by `paths`, `paths-ignore`,
 * `branches` and `branches-ignore`.
 *
 * These are not globs, whatever they look like: `?` and `+` are quantifiers
 * over what precedes them, exactly as in a regular expression, which is why a
 * pattern is compiled into one rather than walked segment by segment.
 *
 * | Token | Meaning                                 |
 * | ----- | --------------------------------------- |
 * | `*`   | zero or more characters, never `/`      |
 * | `**`  | zero or more characters, including `/`  |
 * | `?`   | zero or one of what precedes it         |
 * | `+`   | one or more of what precedes it         |
 * | `[…]` | one character from the set or the range |
 * | `\x`  | the literal `x`                         |
 *
 * A pattern matches the whole path or the whole ref name, never a prefix.
 */

const REGEXP_METACHARACTERS = /[.+^${}()|[\]\\?*]/g;

function escapeLiteral(text: string): string {
  return text.replaceAll(REGEXP_METACHARACTERS, "\\$&");
}

export class PatternError extends Error {}

/**
 * A quantifier binds to the whole of what precedes it, so the atom is grouped
 * before it is applied: without that, `**?` would come out as the lazy `.*?`
 * rather than as an optional `.*`.
 */
function quantify(atoms: string[], quantifier: "?" | "+"): void {
  const previous = atoms.pop();
  if (previous === undefined) {
    // Nothing precedes it, so it is a stray character rather than a quantifier.
    atoms.push(escapeLiteral(quantifier));
    return;
  }
  atoms.push(`(?:${previous})${quantifier}`);
}

/** Reads the `[…]` starting at `index`, or `null` when it is never closed. */
function readClass(pattern: string, index: number): { source: string; next: number } | null {
  const end = pattern.indexOf("]", index + 1);
  if (end === -1 || end === index + 1) {
    return null;
  }
  return { source: `[${pattern.slice(index + 1, end)}]`, next: end + 1 };
}

/**
 * Compiles one pattern without its leading `!`: negation is a property of the
 * list a pattern sits in, not of the pattern itself.
 */
export function compilePattern(pattern: string): RegExp {
  const atoms: string[] = [];

  for (let index = 0; index < pattern.length;) {
    const character = pattern[index];

    if (character === "\\") {
      const escaped = pattern[index + 1];
      if (escaped === undefined) {
        throw new PatternError("a trailing backslash escapes nothing");
      }
      atoms.push(escapeLiteral(escaped));
      index += 2;
      continue;
    }

    if (character === "*") {
      // `**/` is the one place a run of stars takes the separator with it, so
      // that `**/README.md` reaches the one in the root directory as well.
      if (pattern.startsWith("**/", index)) {
        atoms.push("(?:.*/)?");
        index += 3;
        continue;
      }
      if (pattern.startsWith("**", index)) {
        let end = index;
        while (pattern[end] === "*") {
          end += 1;
        }
        atoms.push(".*");
        index = end;
        continue;
      }
      atoms.push("[^/]*");
      index += 1;
      continue;
    }

    if (character === "?" || character === "+") {
      quantify(atoms, character);
      index += 1;
      continue;
    }

    if (character === "[") {
      const read = readClass(pattern, index);
      if (read === null) {
        throw new PatternError("a character class is never closed");
      }
      atoms.push(read.source);
      index = read.next;
      continue;
    }

    atoms.push(escapeLiteral(character));
    index += 1;
  }

  const source = `^${atoms.join("")}$`;
  try {
    return new RegExp(source);
  } catch {
    // A character class can hold anything, so this is where a malformed one
    // surfaces as a message about the pattern rather than as a raw SyntaxError.
    throw new PatternError("the pattern does not compile");
  }
}

/** One entry of a filter list: `!docs/**` is `docs/**`, negated. */
export interface Pattern {
  readonly negated: boolean;
  /** The entry as it is written in the workflow file, for the check output. */
  readonly source: string;
  readonly regexp: RegExp;
}

export function compileList(patterns: readonly string[]): readonly Pattern[] {
  return patterns.map((source) => {
    const negated = source.startsWith("!");
    const body = negated ? source.slice(1) : source;
    if (body === "") {
      throw new PatternError("a pattern must not be empty");
    }
    return { negated, source, regexp: compilePattern(body) };
  });
}

/**
 * The last pattern that matches decides, so a `!` after a positive pattern
 * takes the path back out and a positive one after that puts it back in.
 * Nothing matching at all is not a match.
 */
export function matchList(
  patterns: readonly Pattern[],
  value: string,
): { readonly matched: boolean; readonly by: Pattern | null } {
  let decided: Pattern | null = null;
  for (const pattern of patterns) {
    if (pattern.regexp.test(value)) {
      decided = pattern;
    }
  }
  return { matched: decided !== null && !decided.negated, by: decided };
}

export function matches(patterns: readonly string[], value: string): boolean {
  return matchList(compileList(patterns), value).matched;
}
