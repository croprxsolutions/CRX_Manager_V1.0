import { useEffect, useState } from 'react';
import { readPickedFields } from '../../lib/jobFieldPayers';
import { Sentry } from '../../lib/sentry';
import { toSentryError } from '../../lib/sentryError';

const NOTHING_PICKED: ReadonlySet<string> = new Set();

/** The fields of a completed ordinary job whose farm the office picked there. Unread, a pick is shown like any saved payer. */
export function usePickedFields(jobId: string | undefined, loadedAt: unknown): ReadonlySet<string> {
  const [picked, setPicked] = useState<{ jobId: string; fields: ReadonlySet<string> } | null>(null);
  useEffect(() => {
    if (!jobId) return;
    let current = true;
    readPickedFields(jobId).then((fields) => { if (current) setPicked({ jobId, fields: new Set(fields) }); })
      .catch((error: unknown) => { Sentry.captureException(toSentryError(error), { tags: { source: 'fetch', page: 'job-detail', context: 'picked_payers' } }); });
    return () => { current = false; };
  }, [jobId, loadedAt]);
  return picked !== null && picked.jobId === jobId ? picked.fields : NOTHING_PICKED;
}
