/**
 * Reading a file out of the GitHub APIs.
 *
 * With `mediaType: { format: "raw" }` GitHub sends the file itself and Octokit
 * hands back a string. The endpoint types still describe the JSON envelope, so
 * the response is narrowed here rather than cast.
 */

/**
 * Anything that is not the file's text is an error, so that an unreadable
 * configuration fails the check run instead of looking like a repository
 * without one. A missing file is a 404 and never reaches this.
 */
export function decodeContent(path: string, data: unknown): string {
  if (typeof data === "string") {
    return data;
  }
  throw new Error(
    `could not read ${path} from the contents API: expected the raw file, got ${typeof data}`,
  );
}

/**
 * The blobs API answers in base64 whatever the media type, and wraps the lines
 * at 60 characters. `atob` gives back bytes as a string, which is not the same
 * thing as text: a workflow file may hold anything UTF-8 can.
 */
export function decodeBlob(sha: string, content: string, encoding: string): string {
  if (encoding === "utf-8") {
    return content;
  }
  if (encoding !== "base64") {
    // "none" is what GitHub answers for a blob too large to inline.
    throw new Error(`could not read blob ${sha}: unsupported encoding ${encoding}`);
  }
  const binary = atob(content.replaceAll("\n", ""));
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}
