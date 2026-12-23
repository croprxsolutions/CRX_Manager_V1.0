import { useCallback, useMemo, useRef, useState } from 'react';
import { Sentry } from '../../lib/sentry';
import { sanitizeError } from '../../lib/db';
import { toSentryError } from '../../lib/sentryError';
import {
  CompletionAcresUnreadableError, acresNotes, checkAcres, readCompletionReview, suggestAcres,
  type CheckedAcres, type CompletionReview, type TypedAcres,
} from './completionAcres';

/** The job changed after the form read it: the new figures are on screen, nothing more was sent. */
export class CompletionReviewChangedError extends Error {}

export const REVIEW_CHANGED_MESSAGE =
  'This job or its logged acres changed while the form was open. The new figures are shown. Check the acres, then complete it.';

/**
 * What the Complete Job form shows and confirms (#3269). The caller renders `review` with CompletionAcresFields and calls
 * `recheck` right before each write, so the acres sent are the ones reviewed against the job as it is now.
 */
export function useCompletionAcres(jobId: string | undefined, canReadJob: boolean) {
  const [review, setReview] = useState<CompletionReview | null>(null);
  const [typed, setTyped] = useState<TypedAcres>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  // One number per read: a late answer from an earlier opening is dropped.
  const readRef = useRef(0);
  const reviewRef = useRef<CompletionReview | null>(null);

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

  /**
   * The job now. Throws when it no longer matches what is on screen, unless it is already completed (a retry).
   * `startSent`: this form already sent its own Start, so a job that moved to in progress is expected.
   */
  const recheck = useCallback(async (startSent: boolean): Promise<CompletionReview> => {
    const read = ++readRef.current;
    const next = await readCompletionReview(jobId!, canReadJob);
    if (next.status === 'completed') return next;
    const shown = reviewRef.current;
    if (next.signature !== shown?.signature || (next.status !== shown.status && !(startSent && next.status === 'in_progress'))) {
      if (readRef.current === read) install(next, false);
      throw new CompletionReviewChangedError(REVIEW_CHANGED_MESSAGE);
    }
    return next;
  }, [jobId, canReadJob, install]);

  const checked = useMemo<CheckedAcres | null>(() => (review ? checkAcres(review, typed) : null), [review, typed]);
  const suggested = useMemo(() => (review ? suggestAcres(review) : null), [review]);

  return {
    review, typed, checked, failure, load, recheck,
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
