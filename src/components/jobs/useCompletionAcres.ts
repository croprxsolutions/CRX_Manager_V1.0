import { useCallback, useMemo, useRef, useState } from 'react';
import { Sentry } from '../../lib/sentry';
import { sanitizeError } from '../../lib/db';
import { isDefinitiveRpcRejection } from '../../lib/idempotency';
import { toSentryError } from '../../lib/sentryError';
import {
  CompletionAcresUnreadableError, acresNotes, checkAcres, readCompletionReview, suggestAcres,
  type CheckedAcres, type CompletionReview, type TypedAcres,
} from './completionAcres';

/** The job changed after the form read it: the new figures are on screen, nothing more was sent. */
export class CompletionReviewChangedError extends Error {}

export interface CompletionAttempt {
  startedHere: boolean;
  foundCompleted: boolean;
  /** The job version the acres were checked against; null for an applicator. */
  updatedAt: string | null;
}

const REVIEW_CHANGED_MESSAGE =
  'This job or its logged acres changed while the form was open. The new figures are shown. Check the acres, then complete it.';

/**
 * What the Complete Job form shows and confirms (#3269). The caller renders `review` with CompletionAcresFields and calls
 * `prepare` right before complete_job, so the acres sent are the ones reviewed against the job as it is now.
 */
export function useCompletionAcres(jobId: string | undefined, canReadJob: boolean) {
  const [review, setReview] = useState<CompletionReview | null>(null);
  const [typed, setTyped] = useState<TypedAcres>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  // One number per read: a late answer from an earlier opening is dropped.
  const readRef = useRef(0);
  const reviewRef = useRef<CompletionReview | null>(null);
  // This form's own Start / Complete went out: a job found in progress is then ours, and an applicator whose access
  // ended with the job can still ask for the saved result of a completion whose reply was lost.
  const startSentRef = useRef(false);
  const startedRef = useRef(false);
  const completeSentRef = useRef(false);

  const install = useCallback((next: CompletionReview, keepTyped: boolean) => {
    const kept = keepTyped && reviewRef.current?.signature === next.signature;
    reviewRef.current = next;
    setReview(next);
    if (!kept) {
      setTyped(suggestAcres(next));
      setShowErrors(false);
    }
  }, []);

  /** Opening the form, or Try again. Typed acres stay while the job still matches what they were typed against. */
  const load = useCallback(async () => {
    if (!jobId) return;
    const read = ++readRef.current;
    setFailure(null);
    setReview(null);
    try {
      const next = await readCompletionReview(jobId, canReadJob);
      if (readRef.current === read) install(next, true);
    } catch (err) {
      if (readRef.current !== read) return;
      Sentry.captureException(toSentryError(err), { extra: { context: 'completion_acres' } });
      setFailure(err instanceof CompletionAcresUnreadableError ? err.message : `The acres could not be loaded. ${sanitizeError(err)}`);
    }
  }, [jobId, canReadJob, install]);

  /** The job now. Throws when it no longer matches what is on screen, unless it is already completed (a retry). */
  const recheck = useCallback(async (): Promise<CompletionReview> => {
    const read = ++readRef.current;
    const next = await readCompletionReview(jobId!, canReadJob);
    if (next.status === 'completed') return next;
    const shown = reviewRef.current;
    const ownStart = startSentRef.current && next.status === 'in_progress';
    if (next.signature !== shown?.signature || (next.status !== shown.status && !ownStart)) {
      if (readRef.current === read) install(next, false);
      throw new CompletionReviewChangedError(REVIEW_CHANGED_MESSAGE);
    }
    return next;
  }, [jobId, canReadJob, install]);

  /** An applicator's own completion went out and the job can no longer be read: only its saved result is asked for. */
  const recheckOrResend = async (): Promise<CompletionReview | null> => {
    try {
      return await recheck();
    } catch (err) {
      if (!canReadJob && completeSentRef.current && err instanceof CompletionAcresUnreadableError) return null;
      throw err;
    }
  };

  /**
   * Everything between the confirm and complete_job: compare the job with the form, start it when it is still scheduled,
   * compare again. Fills `attempt` as it goes, so a failure can say what already happened. False: the operator left.
   */
  const prepare = async (
    attempt: CompletionAttempt, screenStatus: string, start: () => Promise<void>, stillHere: () => boolean,
  ): Promise<boolean> => {
    let now = await recheckOrResend();
    if (!stillHere()) return false;
    attempt.foundCompleted = now?.status === 'completed';
    // An applicator cannot read the jobs row: fall back to the screen's status, unless this form already started the job.
    const statusNow = now?.status ?? (startedRef.current ? 'in_progress' : screenStatus);
    if (now && statusNow === 'scheduled') {
      startSentRef.current = true;
      try {
        await start();
      } catch (err) {
        if (isDefinitiveRpcRejection(err)) startSentRef.current = false;
        throw err;
      }
      startedRef.current = true;
      attempt.startedHere = true;
      now = await recheck();
      if (!stillHere()) return false;
    }
    attempt.updatedAt = now?.updatedAt ?? null;
    completeSentRef.current = true;
    return true;
  };

  const checked = useMemo<CheckedAcres | null>(() => (review ? checkAcres(review, typed) : null), [review, typed]);
  const suggested = useMemo(() => (review ? suggestAcres(review) : null), [review]);

  return {
    review, typed, checked, failure, load, prepare,
    notes: review ? acresNotes(review, typed) : {},
    errors: showErrors && checked ? checked.errors : {},
    ready: review !== null,
    /** Typed something other than the suggestion. */
    edited: suggested !== null && Object.keys(suggested).some((k) => (typed[k] ?? '') !== suggested[k]),
    setAcres: (fieldId: string, value: string) => setTyped((prev) => ({ ...prev, [fieldId]: value })),
    /** True when every box can be sent; otherwise the messages show beside the boxes. */
    validate: () => {
      setShowErrors(true);
      return checked !== null && Object.keys(checked.errors).length === 0;
    },
    clear: () => { if (suggested) setTyped(suggested); setShowErrors(false); },
  };
}

export type CompletionAcresState = ReturnType<typeof useCompletionAcres>;
