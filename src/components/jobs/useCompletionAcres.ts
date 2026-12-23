import { useCallback, useMemo, useRef, useState } from 'react';
import { Sentry } from '../../lib/sentry';
import { sanitizeError } from '../../lib/db';
import { isDefinitiveRpcRejection } from '../../lib/idempotency';
import { toSentryError } from '../../lib/sentryError';
import {
  CompletionAcresUnreadableError, CompletionJobGoneError, acresNotes, checkAcres, readCompletionReview, suggestAcres,
  type CheckedAcres, type CompletionReview, type TypedAcres,
} from './completionAcres';

/** The job is not the one the form showed: nothing more was sent. `closed`: it is finished or cancelled, so the form is over. */
export class CompletionReviewChangedError extends Error {
  constructor(message: string, readonly closed = false) { super(message); }
}

export interface CompletionAttempt {
  /** 'maybe': Start went out and no answer came back. */
  startedHere: boolean | 'maybe';
  /** The job was already finished when this try began: it asks for the result of an earlier try. */
  foundFinished: boolean;
}

const REVIEW_CHANGED_MESSAGE =
  'This job or its logged acres changed while the form was open. The new figures are shown. Check the acres, then complete it.';

/**
 * What the Complete Job form shows and confirms (#3269). The caller renders `review` with CompletionAcresFields and calls
 * `prepare` right before complete_job, so the acres sent are the ones reviewed against the job as it is now.
 */
export function useCompletionAcres(jobId: string | undefined, office: boolean) {
  const [review, setReview] = useState<CompletionReview | null>(null);
  const [typed, setTyped] = useState<TypedAcres>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  // One number per read: a late answer from an earlier opening is dropped.
  const readRef = useRef(0);
  const reviewRef = useRef<CompletionReview | null>(null);
  // This form's own Start / Complete went out, so a job found in progress / finished may be its own doing.
  const startSentRef = useRef(false);
  const completeSentRef = useRef(false);
  const touchedRef = useRef(false);
  /** On reopening: the acres typed before are still here, or the job changed and they were replaced. */
  const [draft, setDraft] = useState<'kept' | 'replaced' | null>(null);

  /** Typed acres stay while the job still matches what they were typed against. */
  const install = useCallback((next: CompletionReview) => {
    const kept = reviewRef.current?.signature === next.signature;
    reviewRef.current = next;
    setReview(next);
    if (!kept) {
      setTyped(suggestAcres(next));
      setShowErrors(false);
      touchedRef.current = false;
    }
    return kept;
  }, []);

  /** Opening the form, or Try again. */
  const load = useCallback(async () => {
    if (!jobId) return;
    const read = ++readRef.current;
    setFailure(null);
    setReview(null);
    setDraft(null);
    try {
      const next = await readCompletionReview(jobId, office);
      if (readRef.current !== read) return;
      const touched = touchedRef.current;
      const kept = install(next);
      setDraft(touched ? (kept ? 'kept' : 'replaced') : null);
    } catch (err) {
      if (readRef.current !== read) return;
      Sentry.captureException(toSentryError(err), { extra: { context: 'completion_acres' } });
      setFailure(err instanceof CompletionAcresUnreadableError ? err.message : `The acres could not be loaded. ${sanitizeError(err)}`);
    }
  }, [jobId, office, install]);

  /** The job now. Throws when it is not the job on screen; a finished one passes only after this form sent a completion. */
  const recheck = async (): Promise<CompletionReview> => {
    const read = ++readRef.current;
    let next: CompletionReview;
    try {
      next = await readCompletionReview(jobId!, office);
    } catch (err) {
      if (err instanceof CompletionJobGoneError) throw new CompletionReviewChangedError(err.message, true);
      throw err;
    }
    if (next.status !== 'scheduled' && next.status !== 'in_progress') {
      if (completeSentRef.current && next.status !== 'cancelled') return next;
      throw new CompletionReviewChangedError(`This job is already ${next.status}. Nothing was completed here.`, true);
    }
    const shown = reviewRef.current;
    // This form's own Start moves the status and the version; from then on both must hold still again.
    const ownStart = startSentRef.current && shown?.status === 'scheduled' && next.status === 'in_progress';
    const same = next.signature === shown?.signature && (ownStart || (next.status === shown.status && next.updatedAt === shown.updatedAt));
    if (readRef.current === read) install(next);
    if (!same) throw new CompletionReviewChangedError(REVIEW_CHANGED_MESSAGE);
    return next;
  };

  /**
   * Everything between the confirm and complete_job: compare the job with the form, start it when it is still scheduled,
   * compare again. Returns the job version the acres were checked against. Fills `attempt` as it goes, so a failure can
   * say what already happened. Leaving the page does not stop it: the person confirmed, and half done is worse.
   */
  const prepare = async (attempt: CompletionAttempt, start: () => Promise<{ alreadyStarted: boolean }>): Promise<string> => {
    let now = await recheck();
    attempt.foundFinished = now.status !== 'scheduled' && now.status !== 'in_progress';
    if (now.status === 'scheduled') {
      startSentRef.current = true;
      try {
        const { alreadyStarted } = await start();
        // Someone else started it since the read: the compare below then asks for another look.
        startSentRef.current = !alreadyStarted;
        attempt.startedHere = startSentRef.current;
      } catch (err) {
        if (isDefinitiveRpcRejection(err)) startSentRef.current = false;
        else attempt.startedHere = 'maybe';
        throw err;
      }
      now = await recheck();
    }
    completeSentRef.current = true;
    return now.updatedAt;
  };

  const checked = useMemo<CheckedAcres | null>(() => (review ? checkAcres(review, typed) : null), [review, typed]);

  return {
    review, typed, checked, failure, draft, load, prepare,
    notes: review ? acresNotes(review, typed) : {},
    errors: showErrors && checked ? checked.errors : {},
    ready: review !== null,
    /** The form was closed: a read still on its way no longer counts. */
    close: () => { readRef.current++; },
    setAcres: (fieldId: string, value: string) => {
      touchedRef.current = true;
      setTyped((prev) => ({ ...prev, [fieldId]: value }));
    },
    /** True when every box can be sent; otherwise the messages show beside the boxes. */
    validate: () => {
      setShowErrors(true);
      return checked !== null && Object.keys(checked.errors).length === 0;
    },
    clear: () => {
      if (review) setTyped(suggestAcres(review));
      // Still loading: forget what the typed acres belonged to, so the read brings its own suggestions.
      else reviewRef.current = null;
      setShowErrors(false);
      setDraft(null);
      touchedRef.current = false;
    },
  };
}

export type CompletionAcresState = ReturnType<typeof useCompletionAcres>;
