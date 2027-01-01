import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useToast } from '../components/ui/Toast';
import { useAuth } from '../contexts/AuthContext';
import { logActivity } from '../lib/activityLogger';
import {
  endOfNotice, markSent, noticeRef, NoticeUnread, READ_LIMIT_MS, readNoticeFarms, readNoticeTemplate, sendJobPostNotice, stopOfNotice, takeAlong, within,
  type NoticeEnd, type NoticeGround, type NoticeLogRow, type NoticeOutcome, type Unmarked,
} from '../lib/jobPostNotice';
import { DEFAULT_POST_NOTIFICATION_TEMPLATE, NOTICE_CHANGED, type BilledFarm, type NoticeFarm, type OpenNotice, type PostNotificationTemplate } from '../lib/postNotification';
import { Sentry } from '../lib/sentry';
import { toSentryError } from '../lib/sentryError';
import { useIdempotencyKey } from './useIdempotencyKey';
import type { JobNoticeLog } from './useJobNoticeLog';

/** It cannot be sent from here any more; the page says so. Not called when the person already left. quiet: only shown, no message. */
type Gone = (quiet?: boolean) => void;
interface Options {
  /** Null while this page may not send one. */
  jobId: string | null;
  /** The record on screen. Another one closes the window and leaves a running send to finish by itself. */
  place: string;
  log: JobNoticeLog;
  /** Read again at each press. It throws when it cannot be read. */
  readGround: () => Promise<NoticeGround | Gone>;
  /** Why this page may not send now. */
  refusal?: () => string | null;
  /** The last look before anything is saved. */
  lastCheck?: () => Promise<Gone | null>;
  /** For the activity line: where it was sent from. */
  from?: string;
}
/** A try the next press finishes. */
interface OpenTry extends OpenNotice { since: number; ref: string; unmarked: Unmarked[]; jobNumber: string }
/** What the window shows, and exactly what Send sends. */
interface Seen { stamp: string; jobNumber: string; billed?: BilledFarm; farms: NoticeFarm[]; template: PostNotificationTemplate; rows: NoticeLogRow[]; open: OpenTry | null }

const UNCHECKED = "We couldn't check previous notices. Try again before sending.";
const NOBODY = 'No customer on this job had acres sprayed on its spray record. Nothing was sent.';
/** The server forgets a key after 24 hours, so an older try is not finished with it. */
const TRY_LIFE_MS = 20 * 60 * 60 * 1000;
const stampOf = ({ jobNumber, farms, template, rows, open }: Omit<Seen, 'stamp'>, ground: string) => JSON.stringify(open?.onlyMark ? open.key : [ground, jobNumber, farms, template, open?.key,
  rows.filter((row) => row.notification_type === 'post').map((row) => [row.id, row.status, row.customer?.farm_name])]);

/** What a send leaves for the next press. A list the server saved differently can never be finished: without its ref the next look lets it go. */
function leftOpen(mine: OpenTry, { stopped, unmarked, failed, unconfirmed, untried }: NoticeOutcome): OpenTry {
  const recorded = stopped === 'recorded';
  return { ...mine, ref: recorded ? '' : mine.ref, unmarked, onlyMark: !recorded && failed.length + unconfirmed.length + untried.length === 0 };
}

const isOwed = (open: OpenTry | undefined) => open?.unmarked.some((one) => !one.recorded) === true;

const changedWords = (now: NoticeFarm[], before: NoticeFarm[]) => (JSON.stringify(now) === JSON.stringify(before) ? NOTICE_CHANGED.other : NOTICE_CHANGED.farms);

/**
 * Sending the notice after spraying: look, ask, look again, send. Nothing goes out on what the window no longer shows. The window
 * stays open, and blocks the page, from the press until the send has ended; every wait in it has a limit. The retry key, the running
 * send and an open try belong to the person and the job, so another job on the same page never shares them.
 */
export function useJobPostNotice({ jobId, place, log, readGround, refusal, lastCheck, from = '' }: Options) {
  const { profile } = useAuth();
  const { toast } = useToast();
  const person = profile?.id ?? '';
  const { getKey, resetKey } = useIdempotencyKey('record_job_post_notifications', person, jobId ?? '');
  const attempt = JSON.stringify([person, jobId]);
  // A new object each time another person, job or record comes on screen, also when an earlier one comes back.
  const here = JSON.stringify([attempt, place]);
  const visit = useMemo(() => ({ here }), [here]);
  const onScreen = useRef<{ here: string } | null>(null);
  useLayoutEffect(() => {
    onScreen.current = visit;
    return () => { onScreen.current = null; };
  }, [visit]);

  const [asked, setAsked] = useState<(Seen & { visit: { here: string }; changed: string }) | null>(null);
  const [running, setRunning] = useState<Record<string, { here: string; says: string }>>({});
  const [tries, setTries] = useState<Record<string, OpenTry>>({});
  const held = useRef<Record<string, boolean>>({});
  const asking = asked?.visit === visit ? asked : null;

  /** One press at a time for each person and job; a second one while it runs does nothing. */
  const alone = async (says: string, work: () => Promise<void>) => {
    if (held.current[attempt]) return;
    held.current[attempt] = true;
    setRunning((all) => ({ ...all, [attempt]: { here, says } }));
    try {
      await work();
    } finally {
      held.current[attempt] = false;
      setRunning(({ [attempt]: _done, ...rest }) => rest);
    }
  };
  const keepTry = (open: OpenTry | null) => setTries(({ [attempt]: _was, ...rest }) => (open ? { ...rest, [attempt]: open } : rest));
  const leftBeforeSending = (jobNumber: string) =>
    toast('error', `Job ${jobNumber}: the notice was not sent, because you left the page while it was being checked.`);
  const unread = (error: unknown, quiet = false) => {
    if (onScreen.current === visit && !quiet) toast('error', error instanceof NoticeUnread ? error.message : UNCHECKED);
    const reason = error instanceof NoticeUnread ? error.reason : error;
    if (reason !== undefined) Sentry.captureException(toSentryError(reason), { extra: { context: 'check_post_notification', jobId } });
  };

  /**
   * The try the next send works on; null for a new one. One that is too old, or was for another list or wording, is let go. Its emails
   * that are out but not marked go along with the new one, which marks them and leaves those farms alone unless they need another text.
   */
  const tryFor = (was: OpenTry | null, { farms, template, jobNumber }: Pick<Seen, 'farms' | 'template' | 'jobNumber'>): OpenTry | null => {
    if (!was || was.onlyMark) return was;
    const unmarked = takeAlong(was.unmarked, farms, jobNumber, template);
    if (farms.length === 0 && unmarked.length > 0) return { ...was, unmarked, onlyMark: true };
    const ref = noticeRef(farms, template);
    // Those taken along earlier are judged again: the ref does not hold a farm's name or the job number, and the text does.
    if (was.ref === ref && Date.now() - was.since < TRY_LIFE_MS) return { ...was, unmarked: was.unmarked.map((one, i) => (one.outdated === undefined ? one : unmarked[i])) };
    resetKey();
    const next = unmarked.length > 0 ? { key: getKey(), since: Date.now(), ref, unmarked, onlyMark: false, jobNumber } : null;
    keepTry(next);
    return next;
  };

  /**
   * Reads all the notice rests on.
   * quiet: right after emails went out. Their result is already said, and "Nothing was sent" beside it would not be true.
   */
  const look = async (was: OpenTry | null, quiet = false): Promise<Seen | null> => {
    // Marking alone rests on nothing: its emails are out, and whatever cannot be read now must not keep them unmarked.
    if (was?.onlyMark) {
      const seen = { jobNumber: was.jobNumber, farms: [], template: DEFAULT_POST_NOTIFICATION_TEMPLATE, rows: log.rows, open: was };
      return { ...seen, stamp: stampOf(seen, '') };
    }
    try {
      const ground = await within(READ_LIMIT_MS, readGround());
      if (onScreen.current !== visit) return null;
      if (typeof ground === 'function') {
        ground(quiet);
        return null;
      }
      const [farms, rows, template] = await within(READ_LIMIT_MS, Promise.all([readNoticeFarms(jobId!), log.read(true), readNoticeTemplate()]));
      if (onScreen.current !== visit) return null;
      const { jobNumber } = ground;
      const open = rows && tryFor(was, { farms, template, jobNumber });
      if (!rows || (farms.length === 0 && !open)) {
        if (!quiet) toast('error', rows ? NOBODY : UNCHECKED);
        return null;
      }
      const seen = { jobNumber, billed: ground.billed, farms, template, rows, open };
      return { ...seen, stamp: stampOf(seen, ground.stamp) };
    } catch (error) {
      unread(error, quiet);
      return null;
    }
  };

  /** Emails of an open try that are out are marked also when nothing can be read. The try stays as it is: the next press finishes the rest. */
  const markOut = async (was: OpenTry) => {
    const owed = was.unmarked.filter((one) => !one.recorded);
    const results = await Promise.allSettled(owed.map((one) => markSent(one.notificationId, one.text, profile?.id)));
    const bad = new Set(owed.filter((_, i) => results[i].status === 'rejected'));
    results.forEach((result) => { if (result.status === 'rejected') Sentry.captureException(toSentryError(result.reason), { extra: { context: 'mark_post_notification_sent', jobId } }); });
    if (bad.size === 0 && was.onlyMark) resetKey();
    keepTry(bad.size === 0 && was.onlyMark ? null : { ...was, unmarked: was.unmarked.map((one) => (bad.has(one) ? one : { ...one, recorded: true })) });
    const names = owed.map((one) => one.farm).join(', ');
    const says = bad.size === 0 ? `The email that went out is recorded: ${names}.` : `The email that went out is still not recorded: ${names}. Try again.`;
    toast(bad.size === 0 ? 'success' : 'error', onScreen.current === visit ? says : `Job ${was.jobNumber}: ${says}`);
    await log.read(true);
  };
  /** A look that gave nothing to send on. What is out already is marked all the same. */
  const lookOrMark = async (was: OpenTry | null): Promise<Seen | null> => {
    const seen = await look(was);
    if (!seen && was && isOwed(was) && onScreen.current === visit) await markOut(was);
    return seen;
  };

  const finish = (end: NoticeEnd, jobNumber: string, left: OpenTry) => {
    if (end.next === 'done') resetKey();
    if (end.next !== 'same') keepTry(end.next === 'open' ? left : null);
    // The result of a send still matters after the person moved on; then it says which job it is about.
    toast(end.tone, onScreen.current === visit ? end.message : `Job ${jobNumber}: ${end.message}`);
    if (end.report) Sentry.captureException(toSentryError(end.report), { extra: { context: 'send_post_notification', jobId } });
  };

  /** The last look at the job or invoice itself. Marking alone rests on neither. */
  const maySend = async (jobNumber: string, onlyMark: boolean): Promise<boolean> => {
    try {
      const gone = lastCheck && !onlyMark ? await within(READ_LIMIT_MS, lastCheck()) : null;
      if (onScreen.current !== visit) leftBeforeSending(jobNumber);
      else if (gone) gone();
      else return true;
    } catch (error) {
      unread(error);
    }
    return false;
  };

  const send = async ({ jobNumber, farms, template, rows, open }: Seen) => {
    if (!jobId || !(await maySend(jobNumber, open?.onlyMark === true))) return;
    const mine: OpenTry = open ?? { key: getKey(), since: Date.now(), ref: noticeRef(farms, template), unmarked: [], onlyMark: false, jobNumber };
    const here = () => onScreen.current === visit;
    let changed = false;
    let nothingYet = true;
    let left: OpenTry | null = mine;
    try {
      const outcome = await sendJobPostNotice({ jobId, jobNumber, farms, template, rows, key: mine.key, performedBy: profile?.id, unmarked: mine.unmarked, onlyMark: mine.onlyMark });
      if (profile && !mine.onlyMark) { // the press that emailed them is already in the activity log
        logActivity({ event: 'job_post_notification_sent', description: `Post-application notice for job ${jobNumber}: ${outcome.withEmail} recipient(s) with email, ${outcome.reached.size} emailed${from}`, performedBy: profile.id, entityType: 'job', entityId: jobId });
      }
      nothingYet = outcome.reached.size + outcome.failed.length + outcome.unconfirmed.length === 0;
      changed = outcome.stopped === 'recorded' || outcome.stopped === 'changed';
      const end = endOfNotice(outcome, here());
      const after = leftOpen(mine, outcome);
      finish(end, jobNumber, after);
      left = end.next === 'done' ? null : after;
    } catch (error) {
      const end = stopOfNotice(error, here());
      const owes = end.next === 'done' && mine.unmarked.length > 0;
      finish(owes ? { ...end, next: 'open' } : end, jobNumber, owes ? { ...mine, ref: '' } : mine);
    }
    const seen = changed && here() ? await look(left, !nothingYet) : null;
    if (seen) setAsked({ ...seen, visit, changed: nothingYet ? changedWords(seen.farms, farms) : NOTICE_CHANGED.midway });
    else await log.read(true); // also after a lost answer, or a look that failed: the list may have been saved
  };

  const press = () => alone('Checking previous notices…', async () => {
    const seen = await lookOrMark(tries[attempt] ?? null);
    if (seen) setAsked({ ...seen, visit, changed: '' });
  });

  const confirm = () => {
    if (!asking) return Promise.resolve();
    const seenBefore = asking;
    setAsked(null);
    return alone('Sending… Keep this page open until it is done.', async () => {
      const why = refusal?.();
      if (why) {
        toast('error', why);
        return;
      }
      const seen = await lookOrMark(seenBefore.open);
      if (onScreen.current !== visit) {
        leftBeforeSending(seenBefore.jobNumber);
        return;
      }
      if (!seen) return;
      if (seen.stamp !== seenBefore.stamp) setAsked({ ...seen, visit, changed: changedWords(seen.farms, seenBefore.farms) });
      else await send(seen);
    });
  };

  const close = useCallback(() => setAsked(null), []);
  const owes = isOwed(tries[attempt]);
  const recordSent = () => alone('Recording the email that went out…', async () => {
    const was = tries[attempt];
    if (was) await markOut(was);
  });
  /** What the window says instead of its question while it works. On another invoice of the same job only the button waits (busy). */
  const now = running[attempt];
  const working = now?.here === here ? now.says : null;
  return { press, confirm, close, owes, recordSent, asking, working, busy: now !== undefined, windowOpen: working !== null || asking !== null, open: asking ? asking.open : tries[attempt] ?? null };
}
