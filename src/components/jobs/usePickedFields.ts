import { useEffect, useState } from 'react';
import { readPickedFields } from '../../lib/jobFieldPayers';
import { Sentry } from '../../lib/sentry';
import { toSentryError } from '../../lib/sentryError';

const NOTHING_PICKED: ReadonlySet<string> = new Set();

/**
 * The fields of a completed ordinary job whose farm the office picked there. Unread, a pick looks like any saved payer, so the page says
 * that it could not be read (`failed`) and offers `retry`.
 */
export function usePickedFields(jobId: string | undefined, loadedAt: unknown) {
  const [answer, setAnswer] = useState<{ jobId: string; fields: ReadonlySet<string> | null } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!jobId) return;
    let current = true;
    readPickedFields(jobId).then((fields) => { if (current) setAnswer({ jobId, fields: new Set(fields) }); })
      .catch((error: unknown) => {
        Sentry.captureException(toSentryError(error), { tags: { source: 'fetch', page: 'job-detail', context: 'picked_payers' } });
        if (current) setAnswer({ jobId, fields: null });
      });
    return () => { current = false; };
  }, [jobId, loadedAt, attempt]);
  const own = jobId !== undefined && answer?.jobId === jobId ? answer : null;
  return { fields: own?.fields ?? NOTHING_PICKED, failed: own !== null && own.fields === null, retry: () => setAttempt((count) => count + 1) };
}
