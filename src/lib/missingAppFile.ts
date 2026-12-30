/**
 * A deploy removes the previous version's files, so a tab opened before it can ask for a part of the app that is
 * gone. Each browser words that failure differently: Chrome and Edge, Firefox, Safari (two), and Vite for a stylesheet.
 * An error thrown by the code inside a file that did load must not match: that is a real crash.
 */
const MISSING_APP_FILE =
  /^(Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|'text\/html' is not a valid JavaScript MIME type|Unable to preload CSS)/i;

export function isMissingAppFile(error: unknown): boolean {
  return error instanceof Error && MISSING_APP_FILE.test(error.message);
}
