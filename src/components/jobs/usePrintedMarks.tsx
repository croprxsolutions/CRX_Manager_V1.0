import { useCallback, useRef, useState } from 'react';
import { stampJobPrinted } from '../../lib/printStamp';
import { generateIdempotencyKey } from '../../lib/idempotency';
import { Sentry } from '../../lib/sentry';
import { toSentryError } from '../../lib/sentryError';
import { useLatestRef } from '../../hooks/useLatestRef';
import PrintedStampRetryNotice, { type UnstampedReport } from './PrintedStampRetryNotice';

interface PrintedJob {
  id: string;
  job_number: string;
}

/**
 * Marks jobs Printed after a paper downloaded, and keeps a notice with a retry for every job whose
 * mark failed (#3483, #4329). A failed mark never undoes the download.
 */
export function usePrintedMarks(userId: string | undefined, onMarked: () => void) {
  const [missed, setMissed] = useState<UnstampedReport[]>([]);
  const onMarkedRef = useLatestRef(onMarked);
  const marksSaved = useRef(new Map<string, number>());

  const dismiss = useCallback((jobId: string) => setMissed((prev) => prev.filter((r) => r.jobId !== jobId)), []);

  // Any later print that marks the job also settles its missing update.
  const mark = useCallback(async (jobId: string, idempotencyKey: string) => {
    await stampJobPrinted(jobId, idempotencyKey);
    marksSaved.current.set(jobId, (marksSaved.current.get(jobId) ?? 0) + 1);
    dismiss(jobId);
  }, [dismiss]);

  /** Marks each job and returns the numbers of the jobs that were missed. `paper` names what was printed. */
  const markPrinted = useCallback(async (jobs: PrintedJob[], paper: string): Promise<string[]> => {
    const results = await Promise.all(jobs.map(async ({ id: jobId, job_number: jobNumber }) => {
      const idempotencyKey = generateIdempotencyKey('stamp_job_printed', userId ?? 'unknown');
      const savedBefore = marksSaved.current.get(jobId);
      try {
        await mark(jobId, idempotencyKey);
        return null;
      } catch (err) {
        Sentry.captureException(toSentryError(err), { extra: { context: 'mark_job_printed', paper } });
        // Another print may have marked the job while this attempt was failing.
        if (marksSaved.current.get(jobId) !== savedBefore) return null;
        setMissed((prev) => [...prev.filter((r) => r.jobId !== jobId), { jobId, jobNumber, paper, idempotencyKey }]);
        return jobNumber;
      }
    }));
    const missedNumbers = results.filter((n): n is string => n !== null);
    if (missedNumbers.length < jobs.length) onMarkedRef.current();
    return missedNumbers;
  }, [mark, onMarkedRef, userId]);

  const notice = (
    <PrintedStampRetryNotice
      reports={missed}
      markPrinted={async (jobId, idempotencyKey) => { await mark(jobId, idempotencyKey); onMarkedRef.current(); }}
      onDismiss={dismiss}
    />
  );

  return { markPrinted, notice };
}

/** The warning after a download whose Printed mark failed for these jobs. */
export function missedMarksMessage(jobNumbers: string[]): string {
  const jobs = `${jobNumbers.length === 1 ? 'job' : 'jobs'} ${jobNumbers.join(', ')}`;
  return `Downloaded, but ${jobs} could not be marked Printed. Use Mark as Printed at the top of the page.`;
}
