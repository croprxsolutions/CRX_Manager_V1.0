import { assertRpcResult, supabase } from './db';
import { sanitizeError } from './errorSanitizer';

const PAGE_QUESTION_MS = 5_000;

/**
 * What to tell a person whose page was switched off while they had it open (20270506200000); null for any other error, so a
 * screen keeps its own message for those.
 */
export function pageRefusal(error: unknown): string | null {
  const message = error && typeof error === 'object' && 'message' in error ? String(error.message) : '';
  return /^PAGE_ACCESS_DENIED\b/.test(message) ? sanitizeError(error) : null;
}

/** True only when the database says so; an error or an empty answer is not a yes. */
async function jobSchedulePageIsOff(): Promise<boolean> {
  const answer = await supabase.rpc('my_page_is_on', { p_pages: ['jobs'] });
  return !answer.error && answer.data !== null && !assertRpcResult<boolean>(answer.data, 'my_page_is_on');
}

/**
 * The same for an attached file. File storage says only that its rules refused the file, not which one, so ask whether the
 * Job Schedule page is the reason. It never throws and never waits long: it only explains an error the screen is already
 * handling, and the rest of an upload batch waits for it.
 */
export async function attachmentRefusal(error: unknown): Promise<string | null> {
  const known = pageRefusal(error);
  if (known) return known;
  const message = error && typeof error === 'object' && 'message' in error ? String(error.message) : '';
  if (!/row-level security/i.test(message)) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // A race, not only an abort signal: a stalled sign-in refresh before the request would not notice the signal.
    const gaveUp = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), PAGE_QUESTION_MS); });
    if (await Promise.race([jobSchedulePageIsOff(), gaveUp])) return pageRefusal({ message: 'PAGE_ACCESS_DENIED: jobs' });
  } catch {
    // No answer (offline, signed out, or a database without this change).
  } finally {
    clearTimeout(timer);
  }
  // The page is on, or there was no answer: the screen's own message stands.
  return null;
}
