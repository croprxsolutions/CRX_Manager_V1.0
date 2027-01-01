import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Sentry } from '../../lib/sentry';
import { sanitizeError } from '../../lib/db';
import { isDefinitiveRpcRejection } from '../../lib/idempotency';
import { toSentryError } from '../../lib/sentryError';
import {
  CompletionAcresUnreadableError, CompletionJobGoneError, acresNotes, checkAcres, dateSprayedError, dateSprayedNote, loggedAcres, readCompletionReview, suggestAcres,
  type CheckedAcres, type CompletionReview, type TypedAcres,
} from './completionAcres';

/** The job is not the one the form showed: nothing more was sent. `closed`: it is finished or cancelled, so the form is over. */
export class CompletionReviewChangedError extends Error {
  constructor(message: string, readonly closed = false) { super(message); }
}

export interface CompletionAttempt {
  /** 'maybe': Start went out and no answer came back. */
  startedHere: boolean | 'maybe';
}

const REVIEW_CHANGED_MESSAGE =
  'This job or its logged acres changed while the form was open. The new figures are shown. Check the acres, then complete it.';

const readFailure = (err: unknown) =>
  err instanceof CompletionAcresUnreadableError ? err.message : `The acres could not be loaded. ${sanitizeError(err)}`;

const startedSince = (shown: CompletionReview | null, next: CompletionReview, ownStart: boolean) =>
  ownStart && shown?.status === 'scheduled' && next.status === 'in_progress';

/** The start itself writes who pays (20270507030000), so after this form's own Start only the rest has to be the same. */
const isSameJob = (shown: CompletionReview | null, next: CompletionReview, ownStart: boolean) =>
  shown?.signature === next.signature && (shown.payers === next.payers || startedSince(shown, next, ownStart));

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
  // Start went out and no answer came back: only asking again with the same key tells whose start it was.
  const startUnansweredRef = useRef(false);
  const touchedRef = useRef(false);
  // The date picked by hand; undefined until then, so the box follows what the job says on every read.
  const [pickedDate, setPickedDate] = useState<string | null | undefined>(undefined);
  const [dateIncomplete, setDateIncomplete] = useState(false);
  // The date box keeps a blank part when its date does not change, so Clear entries gives it a new key.
  const [dateBoxKey, setDateBoxKey] = useState(0);
  // Once this form's own confirmed Start went out the job says "started today", so the confirmed date is held.
  const heldDateRef = useRef<string | undefined>(undefined);
  // The last whole date chosen: closing the form with part of the date blank goes back to it. A date counts as chosen when the
  // person leaves that part of the box, because typing or erasing 19 also passes through the 1st.
  const wholeDateRef = useRef<string | undefined>(undefined);
  const typedDateRef = useRef<string | null>(null);
  const goBackTo = (day: string | undefined) => {
    wholeDateRef.current = day;
    typedDateRef.current = null;
  };
  const keepDate = () => goBackTo(typedDateRef.current ?? wholeDateRef.current);
  // Clear entries goes back to this: the first day the open form suggested. Kept from when it is shown until the form is closed;
  // only `load` sets it, so a Start here or by someone else does not move it.
  const [firstSuggestion, setFirstSuggestion] = useState<string | undefined>(undefined);
  const sprayedOn = pickedDate === undefined ? review?.suggestedDate ?? null : pickedDate;
  /** On reopening: the acres typed before are still here, or the job changed and they were replaced. */
  const [draft, setDraft] = useState<'kept' | 'replaced' | null>(null);

  // The route remounts the page for another job (JobDetailRoute). Should it ever stay mounted, nothing of the last job is kept,
  // and a read or completion still running for it touches no box here. A new number each time, so A to B to A counts too.
  const visitRef = useRef(0);
  const shownJobRef = useRef(jobId);
  useLayoutEffect(() => {
    if (shownJobRef.current === jobId) return;
    shownJobRef.current = jobId;
    visitRef.current++;
    readRef.current++;
    reviewRef.current = null;
    startUnansweredRef.current = false;
    touchedRef.current = false;
    heldDateRef.current = undefined;
    wholeDateRef.current = undefined;
    typedDateRef.current = null;
    setFirstSuggestion(undefined);
    setReview(null);
    setTyped({});
    setFailure(null);
    setShowErrors(false);
    setPickedDate(undefined);
    setDateIncomplete(false);
    setDateBoxKey((n) => n + 1);
    setDraft(null);
  }, [jobId]);

  /** Typed acres stay while the job still matches what they were typed against. */
  const install = useCallback((next: CompletionReview, ownStart: boolean) => {
    const kept = isSameJob(reviewRef.current, next, ownStart);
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
      const kept = install(next, startUnansweredRef.current);
      setFirstSuggestion((first) => first ?? next.suggestedDate);
      setDraft(touched ? (kept ? 'kept' : 'replaced') : null);
    } catch (err) {
      if (readRef.current !== read) return;
      Sentry.captureException(toSentryError(err), { extra: { context: 'completion_acres' } });
      setFailure(readFailure(err));
    }
  }, [jobId, office, install]);

  const readNow = async (here: () => boolean): Promise<CompletionReview> => {
    try {
      return await readCompletionReview(jobId!, office);
    } catch (err) {
      if (err instanceof CompletionJobGoneError) throw new CompletionReviewChangedError(err.message, true);
      // Complete stays off until Try again has read the job; the typed acres are kept.
      if (here()) {
        setReview(null);
        setFailure(readFailure(err));
      }
      throw err;
    }
  };

  /**
   * The job now. Throws when it is not the job as `shown`. `ownStart`: only this form's own Start may have moved it.
   * A pass whose own date changes after this read is not seen: that save does not move the job's version. The day filed is
   * still the one the person confirmed (#4681 item 10).
   */
  const recheck = async (shown: CompletionReview | null, ownStart: boolean, here: () => boolean): Promise<CompletionReview> => {
    const read = here() ? ++readRef.current : -1;
    const next = await readNow(here);
    if (next.status !== 'scheduled' && next.status !== 'in_progress') {
      throw new CompletionReviewChangedError(`This job is already ${next.status}. Nothing was completed here.`, true);
    }
    const same = isSameJob(shown, next, ownStart)
      && (startedSince(shown, next, ownStart) || (next.status === shown?.status && next.updatedAt === shown.updatedAt));
    if (here() && readRef.current === read) install(next, ownStart);
    if (!same) throw new CompletionReviewChangedError(REVIEW_CHANGED_MESSAGE);
    return next;
  };

  /**
   * Everything between the confirm and complete_job: compare the job with the form, start it when it is still scheduled,
   * compare again. Returns the job the acres were checked against. Fills `attempt` as it goes, so a failure can
   * say what already happened. Leaving the page does not stop it: the person confirmed, and half done is worse.
   */
  const prepare = async (attempt: CompletionAttempt, confirmedDate: string, start: () => Promise<{ alreadyStarted: boolean }>): Promise<CompletionReview> => {
    const visit = visitRef.current;
    const here = () => visitRef.current === visit;
    const asked = startUnansweredRef.current;
    const now = await recheck(reviewRef.current, asked, here);
    if (now.status !== 'scheduled' && !asked) return now;
    const markUnanswered = (unanswered: boolean) => { if (here()) startUnansweredRef.current = unanswered; };
    markUnanswered(true);
    const before = [heldDateRef.current, pickedDate] as const;
    const holdDate = (held: string | undefined, picked: string | null | undefined) => {
      if (!here()) return;
      heldDateRef.current = held;
      goBackTo(picked ?? undefined);
      setPickedDate(picked);
    };
    holdDate(confirmedDate, confirmedDate);
    let alreadyStarted: boolean;
    try {
      ({ alreadyStarted } = await start());
    } catch (err) {
      if (isDefinitiveRpcRejection(err)) {
        markUnanswered(false);
        holdDate(...before);
        // Refused because someone finished, cancelled or changed it: say that and show the job as it is now.
        await recheck(now, false, here).catch((changed: unknown) => { if (changed instanceof CompletionReviewChangedError) throw changed; });
      } else attempt.startedHere = 'maybe';
      throw err;
    }
    markUnanswered(false);
    if (alreadyStarted) {
      holdDate(undefined, before[0] === undefined ? before[1] : undefined);
      // Someone else started it: this read shows the job as they left it, and stops here if they also finished it.
      await recheck(now, false, here);
      throw new CompletionReviewChangedError(REVIEW_CHANGED_MESSAGE);
    }
    attempt.startedHere = true;
    return recheck(now, true, here);
  };

  const offered = review ? loggedAcres(review) : {};
  const dateError = dateIncomplete ? 'Enter the whole date sprayed.' : dateSprayedError(review, sprayedOn);
  const checked = useMemo<CheckedAcres | null>(() => (review ? checkAcres(review, typed) : null), [review, typed]);

  return {
    review, typed, checked, failure, draft, load, prepare,
    notes: review ? acresNotes(review, typed) : {},
    errors: showErrors && checked ? checked.errors : {},
    ready: review !== null,
    /** The date or acres are not what Clear entries would put there. */
    edited: review !== null && (dateIncomplete || sprayedOn !== firstSuggestion
      || Object.entries(suggestAcres(review)).some(([fieldId, acres]) => typed[fieldId] !== acres)),
    /** The form was closed: a read still on its way no longer counts. */
    close: () => {
      readRef.current++;
      keepDate();
      // A half-typed date is not a choice.
      if (dateIncomplete) setPickedDate(wholeDateRef.current);
      setDateIncomplete(false);
      setFirstSuggestion(undefined);
    },
    sprayedOn, dateBoxKey,
    dateError: showErrors ? dateError : '',
    dateNote: review ? dateSprayedNote(review, sprayedOn) : '',
    setSprayedOn: (day: string | null) => {
      touchedRef.current = true;
      typedDateRef.current = day;
      setPickedDate(day);
    },
    setDateIncomplete: (incomplete: boolean) => {
      if (incomplete) typedDateRef.current = null;
      setDateIncomplete(incomplete);
    },
    keepDate,
    setAcres: (fieldId: string, value: string) => {
      touchedRef.current = true;
      setTyped((prev) => ({ ...prev, [fieldId]: value }));
    },
    /** Some box does not hold its logged acres yet. */
    canUseLogged: Object.keys(offered).some((k) => typed[k] !== offered[k]),
    useLogged: () => {
      touchedRef.current = true;
      setTyped((prev) => ({ ...prev, ...offered }));
    },
    /** True when every box can be sent; otherwise the messages show beside the boxes. */
    validate: () => {
      setShowErrors(true);
      return checked !== null && Object.keys(checked.errors).length === 0 && !dateError;
    },
    clear: () => {
      heldDateRef.current = undefined;
      // Unpicked while the job still suggests that day, so the box keeps following the job.
      goBackTo(firstSuggestion === review?.suggestedDate ? undefined : firstSuggestion);
      setPickedDate(wholeDateRef.current);
      setDateIncomplete(false);
      setDateBoxKey((n) => n + 1);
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
