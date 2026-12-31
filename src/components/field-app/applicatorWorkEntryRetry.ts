// A save that got no answer may have been recorded. The phone keeps the exact request and its retry key, so sending it
// again, also after the form was closed or the page reloaded, can never record it twice (Mason, 2026-12-29; before that
// the key lived only in the open form, PR #3340). There is at most one per applicator, job and field: while it is
// unanswered the form is locked, so nothing can pile up behind it.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { generateIdempotencyKey } from '../../lib/idempotency';
import { useToast } from '../ui/Toast';
import {
  applicatorErrorMessage,
  buildWorkPassPayload,
  isSignInEnded,
  isUncertainApplicatorSaveError,
  saveApplicatorWorkEntry,
  type ApplicatorWorkEntryDraft,
} from './applicatorPhoneApi';
import { isGaugeReady, isPauseReady, isPositive, type TappedTime } from './applicatorPhoneFormUtils';
import { isFinishRecorded } from './applicatorTankRead';
import { dropDraftOf, isTextMap, readWorkEntrySnapshot, type WorkEntrySnapshot } from './applicatorWorkEntryDraft';

// The request is built again from `sent` on every send, so for a day after an app update an older `sent` must still pass
// buildWorkPassPayload and give the same request: add to it, do not change what is there.
export interface UnansweredSave {
  key: string;
  /** When it was first sent; it is kept for a day from then. */
  sentAt: number;
  sent: ApplicatorWorkEntryDraft;
  /** The answers on the form it came from, to put back if the database shows it was not saved; null when unreadable. */
  form: WorkEntrySnapshot | null;
  /** What the lists called the sent tank, crew members and restricted-use questions, by id. */
  names: Record<string, string>;
  /** The phone's storage refused it, so it is held only while the app stays open. */
  unkept?: boolean;
  /** It was sent more than once, so the first try refused late does not settle it, in this tab or another. */
  resent?: boolean;
}

export const UNKEPT_NOTICE = 'This phone could not store the entry. Do not close the app until it is saved.';

const KEPT_FOR_MS = 24 * 60 * 60 * 1000;

/**
 * The refusals save_field_work_pass raises only after it has looked for the first try's receipt, so that on a resend
 * they show the first try was not saved. Any other answer keeps the request: several FIELD_PASS_ and FIELD_WORK_
 * refusals are raised before that look. A test checks this list against the newest migration.
 */
export const NOT_SAVED_REFUSALS = [
  'FIELD_WORK_JOB_CLOSED', 'FIELD_WORK_FIELD_SCOPE', 'FIELD_PASS_RIG_INVALID', 'FIELD_PASS_RIG_MISMATCH',
  'FIELD_PASS_FIELD_REQUIRED', 'FIELD_PASS_SEGMENT_INVALID', 'FIELD_PASS_LOAD_SCOPE', 'FIELD_PASS_CREW_INVALID',
  'FIELD_EXTRA_NOT_ELIGIBLE', 'FIELD_LOAD_CHANGED', 'FIELD_LOAD_LEFTOVER_INVALID', 'FIELD_LOAD_CARRY_REQUIRES_LAST',
  'FIELD_LOAD_CARRY_ALREADY_TAKEN', 'FIELD_LOAD_ALREADY_INVOICED', 'FIELD_LOAD_FILED_TANK_OVERDRAWN',
];

export function provesNotSaved(error: unknown): boolean {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  return code === 'P0001' && typeof message === 'string' && NOT_SAVED_REFUSALS.includes(message.split(':')[0]);
}

const isFilled = (value: unknown) => typeof value === 'string' && value.trim() !== '';
const isPinned = (time: string, tapped: TappedTime | null) => tapped?.local === time;

/** The answers a new save has to have, by the form's own checks. */
function isComplete({ segments: [tank], gauge, pause }: ApplicatorWorkEntryDraft): boolean {
  return isPositive(tank.acres) && isPauseReady(pause !== null, pause?.acresLeft ?? '')
    && isGaugeReady(gauge?.disposition ?? 'not_finished', gauge?.gallonsLeft ?? '', isFinishRecorded(tank));
}

/**
 * A kept request read back from the phone's storage, which is outside the app's control: null unless it could be sent
 * again as it stands. Whatever is missing or misshapen throws or fails a check here. An unreadable form does not stop
 * that: only its answers cannot be put back.
 */
export function readUnansweredSave(stored: string, place: string): UnansweredSave | null {
  try {
    const save = JSON.parse(stored) as UnansweredSave;
    const { sent } = save;
    const [tank] = sent.segments;
    // The same checks as for a new save, at the time it was sent.
    buildWorkPassPayload(sent, new Date(save.sentAt));
    const usable = isFilled(save.key) && Number.isFinite(save.sentAt)
      && [sent.applicatorId, sent.jobId, sent.fieldId].join(':') === place
      // A time without its exact moment could be sent as another one.
      && isPinned(sent.startedAt, sent.startedNow) && (sent.finishedAt === '' || isPinned(sent.finishedAt, sent.finishedNow))
      && [tank.loadId, tank.revisionId, tank.observedRevisionId].every(isFilled)
      && (tank.vehicleId === null || isFilled(tank.vehicleId)) && typeof tank.tankGallons === 'number'
      && isComplete(sent)
      && Array.isArray(sent.crewMemberIds) && sent.crewMemberIds.every(isFilled)
      && isTextMap(save.names);
    if (!usable) return null;
    // The draft's own reader; a form that was sent always has its start time.
    const form = readWorkEntrySnapshot(save.form);
    return { ...save, form: form?.startedAt ? form : null };
  } catch {
    return null;
  }
}

// ── The one slot per applicator, job and field (its "place") ──
const slotKey = (place: string) => `crx_field_unanswered:${place}`;
/** Requests the phone's storage refused. They outlive the form, not the app. */
const inMemory = new Map<string, string>();
/** Settled without being saved: their answers go back on the form. */
const handedBack = new Set<string>();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Other tabs are heard through the storage event, which never reaches the page that wrote the change.
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

function storedSlot(place: string): string | null {
  try {
    return localStorage.getItem(slotKey(place));
  } catch {
    return null;
  }
}

function clearSlot(place: string) {
  if (inMemory.delete(place)) return;
  try {
    localStorage.removeItem(slotKey(place));
  } catch {
    // Blocked storage never held it.
  }
}

const isExpired = (save: UnansweredSave) => Date.now() - save.sentAt > KEPT_FOR_MS;

/** Every read goes through here, so an expired or unusable request is never shown or sent. */
function readSlot(place: string): string | null {
  const stored = inMemory.get(place) ?? storedSlot(place);
  if (stored === null) return null;
  const save = readUnansweredSave(stored, place);
  if (save && !isExpired(save)) return stored;
  clearSlot(place);
  return null;
}

/** Requests past their day leave the phone when its page opens, also for a field nobody opens again. */
export function dropExpiredSaves() {
  try {
    const prefix = slotKey('');
    Object.keys(localStorage).filter((key) => key.startsWith(prefix)).forEach((key) => readSlot(key.slice(prefix.length)));
  } catch {
    // Blocked storage holds none.
  }
}

function heldIn(place: string): UnansweredSave | null {
  const stored = readSlot(place);
  return stored === null ? null : readUnansweredSave(stored, place);
}

function keep(place: string, save: UnansweredSave) {
  const text = JSON.stringify(save);
  try {
    localStorage.setItem(slotKey(place), text);
  } catch {
    // Full or blocked storage: read back below.
  }
  if (storedSlot(place) !== text) inMemory.set(place, JSON.stringify({ ...save, unkept: true }));
  notify();
}

function markResent(place: string, save: UnansweredSave) {
  const text = JSON.stringify({ ...save, resent: true });
  if (inMemory.has(place)) inMemory.set(place, text);
  else {
    try {
      localStorage.setItem(slotKey(place), text);
    } catch {
      // The copy already there stays as it is.
    }
  }
  notify();
}

/** Clears the slot only if it still holds this request; another tab may have settled it and sent its own. */
function settle(place: string, key: string, wasSaved: boolean) {
  if (heldIn(place)?.key === key) {
    clearSlot(place);
    if (!wasSaved) handedBack.add(key);
  }
  notify();
}

interface WorkEntrySaveOptions {
  /** applicator:job:field */
  place: string;
  draftKey: string;
  onSaved: () => void;
  onSavingChange: (saving: boolean) => void;
}

/** Sends work entries for one field, and holds the one whose answer never came. */
export function useWorkEntrySave({ place, draftKey, onSaved, onSavingChange }: WorkEntrySaveOptions) {
  const { toast } = useToast();
  const stored = useSyncExternalStore(subscribe, () => readSlot(place));
  const held = useMemo(() => (stored === null ? null : readUnansweredSave(stored, place)), [stored, place]);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<(Pick<UnansweredSave, 'key' | 'form'> & { error: unknown; reason: string | null }) | null>(null);
  // A first try still on its way from this form is kept on the phone but is not yet "unanswered".
  const [firstTry, setFirstTry] = useState<string | null>(null);
  const locked = held && held.key !== firstTry ? held : null;
  const [lastLocked, setLastLocked] = useState(locked);
  if (locked && locked !== lastLocked) setLastLocked(locked);

  // An unlock this form did not cause (another tab, or a late answer to a form since closed) is said, and the list re-read.
  const waitingOn = useRef<string | null>(null);
  useEffect(() => {
    if (locked) {
      waitingOn.current = saving ? null : locked.key;
    } else if (waitingOn.current) {
      waitingOn.current = null;
      toast('warning', 'This phone is no longer waiting on the entry sent earlier. Check Saved work entries.');
      onSavingChange(false);
    }
  }, [locked, saving, toast, onSavingChange]);

  async function send(save: UnansweredSave, again: boolean) {
    setSaving(true);
    setFailed(null);
    onSavingChange(true);
    try {
      const { duplicate } = await saveApplicatorWorkEntry(save.sent, save.key, new Date(save.sentAt));
      dropDraftOf(draftKey, save.form);
      settle(place, save.key, true);
      onSaved();
      if (duplicate) {
        toast('warning', 'Work entry saved. Another entry exists for this field today, so the office will review both.');
      } else {
        toast('success', 'Work entry saved.');
      }
    } catch (error) {
      const kept = isSignInEnded(error) && !inMemory.has(place) ? ' The entry is kept on this phone.' : '';
      const reason = applicatorErrorMessage(error, '');
      // Any refusal settles a first try, unless it comes after the entry was sent again: that try has its own answer. A
      // refused resend settles it only when the refusal shows that no try was saved.
      const overtaken = !again && heldIn(place)?.resent === true;
      if (again ? provesNotSaved(error) : !overtaken && !isUncertainApplicatorSaveError(error)) settle(place, save.key, false);
      setFailed({ key: save.key, form: save.form, error, reason: reason ? reason + kept : null });
      toast('warning', reason ? reason + kept : 'The save did not finish. It may or may not have saved: check Saved work entries after the list reloads before entering it again.');
    } finally {
      setFirstTry(null);
      setSaving(false);
      onSavingChange(false);
    }
  }

  return {
    saving,
    /** The last refusal or lost answer, and the answers it was about. */
    failed,
    /** The unanswered request; the form stays locked while there is one. */
    locked,
    /** The request held for this field, first try included, is only in memory. */
    unkept: held?.unkept === true,
    /** Answers to put back on the form: the request it was locked on turned out not to be saved, or is too old. */
    returned: !locked && lastLocked && (handedBack.has(lastLocked.key) || isExpired(lastLocked)) ? lastLocked.form : null,
    forgetReturned: () => setLastLocked(null),
    sendFirst(request: Pick<UnansweredSave, 'sent' | 'form' | 'names'>) {
      // Another tab got there first: show its entry instead of sending a second one.
      if (heldIn(place)) {
        notify();
        return;
      }
      const save = { ...request, key: generateIdempotencyKey('field_app_work_entry', request.sent.applicatorId), sentAt: Date.now() };
      setFirstTry(save.key);
      // Kept before the request goes: the answer can be lost by the page closing too.
      keep(place, save);
      void send(save, false);
    },
    sendAgain(save: UnansweredSave) {
      if (heldIn(place)?.key === save.key) {
        markResent(place, save);
        void send(save, true);
        return;
      }
      if (isExpired(save)) {
        waitingOn.current = null;
        toast('warning', 'This entry was sent more than a day ago, so it cannot be sent again. Check Saved work entries before you save it as a new entry.');
      }
      notify();
    },
    discard(save: UnansweredSave) {
      waitingOn.current = null;
      setLastLocked(null);
      dropDraftOf(draftKey, save.form);
      settle(place, save.key, true);
    },
  };
}
