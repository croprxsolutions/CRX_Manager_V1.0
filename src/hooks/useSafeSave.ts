import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { assertRpcResult, supabase } from '../lib/db';
import { sanitizeError } from '../lib/errorSanitizer';
import {
  digestIntentPayload, generateIdempotencyKey, getIdempotencyBindingRejection, isDefinitiveRpcRejection,
} from '../lib/idempotency';

/**
 * One save, told truthfully: it saved, the server refused it, or nobody knows yet.
 *
 * A lost reply looks the same as a failed save, so on anything but a clear answer this asks the server
 * (get_request_status) before it says a word, and keeps the request key so "Try again" repeats the SAME
 * request: the server runs it once however often it is sent. Contract:
 * docs/plans/2026-12-22-safe-save-trial-CONTRACT.md. Trial screens: Blend Recipes and New Delivery.
 *
 * An open form remembers an unconfirmed save for as long as it stays open. After leaving or reloading, this tab
 * remembers it until ten minutes after it was sent. A closed tab, another device or a longer absence starts
 * fresh, so the notices say "check the list", never "nothing saved".
 *
 * An operation may use this only if get_request_status answers for it and its receipt is kept 30 days
 * (keep_safe_save_receipt_30_days): both name their operations one by one.
 */

export const SAVE_LIMIT_MS = 30_000;
/** Waits before each lookup after a lost reply. */
const LOOKUP_WAITS_MS = [0, 2_000, 3_000];
const LOOKUP_LIMIT_MS = 10_000;
/** How long after sending it a save nobody confirmed is still remembered when the form is opened again. */
export const REMEMBER_MS = 10 * 60_000;
const SLOT_PREFIX = 'crx:safe-save:v1:';

export type SafeSaveOutcome =
  /** `data` is the server's full reply, or null when only the lookup confirmed the save. `firstNews`: no outcome
   *  has reported this save yet, so record it once however many times the same request is answered. */
  | { status: 'saved'; recordId: string; data: Record<string, unknown> | null; firstNews: boolean }
  /** `unsure`: an earlier try of this same save got no reply and may still have gone through. */
  | { status: 'refused'; error: unknown; unsure: boolean }
  | { status: 'unknown' }
  /** The reply landed after the person left the form: log or report it, but never touch the screen's form. */
  | { status: 'saved_after_leaving'; recordId: string; data: Record<string, unknown>; firstNews: boolean }
  | { status: 'refused_after_leaving'; error: unknown; unsure: boolean }
  /** An earlier save may have gone through and this content differs: ask, then run again with `confirmed`. */
  | { status: 'ask_first' }
  /** `before` said no, a save is already running, or the person left with nothing certain to report: do nothing. */
  | { status: 'stopped' };

export interface SafeSaveRequest {
  /** Everything the server will compare (the RPC's arguments, without the key). */
  content: unknown;
  send: (key: string, signal: AbortSignal) => PromiseLike<{ data: unknown; error: unknown }>;
  /** A check to finish first, inside the same lock. Skipped when this repeats an earlier request. */
  before?: () => Promise<boolean>;
  /** The person was asked about the earlier save and wants this one as well. */
  confirmed?: boolean;
}

/** What is known about a save this form sent before and never heard back from. */
export type EarlierSave = { state: 'saved'; recordId: string } | { state: 'unsure' };

/** An empty digest marks a key that belongs to other content: it matches nothing and is never looked up. */
type Remembered = { key: string; digest: string; at: number; /** An outcome already reported it saved. */ reported?: boolean };
export type SafeSavePhase = 'idle' | 'saving' | 'checking' | 'unknown';

/** What to tell the person about a refused save. */
export function refusalText(
  outcome: Extract<SafeSaveOutcome, { status: 'refused' | 'refused_after_leaving' }>, thing: string,
): string {
  const reason = sanitizeError(outcome.error);
  if (outcome.status === 'refused_after_leaving') {
    return outcome.unsure ? `We couldn't confirm your ${thing}. The last try was refused: ${reason}` : `Your ${thing} was not saved. ${reason}`;
  }
  return outcome.unsure ? `This try was refused: ${reason}` : reason;
}

/** What this tab remembers, by form. The copy in the tab's storage is what survives a reload. Exported for tests. */
export const rememberedSaves = new Map<string, Remembered>();
/** By key: its latest try, and whether an outcome has reported it saved. Two visits can send the same request. */
const tries = new Map<string, { latest: Remembered; reported: boolean }>();

function readSlot(slot: string): Remembered | null {
  let entry = rememberedSaves.get(slot) ?? null;
  try {
    const raw = window.sessionStorage.getItem(SLOT_PREFIX + slot);
    const stored = raw ? JSON.parse(raw) as Remembered | null : null;
    // The later one: a write the browser refused leaves an older copy in storage.
    if (stored && !(entry && entry.at > stored.at)) entry = stored;
  } catch { /* storage refused or damaged: the copy in memory stands */ }
  if (!entry || typeof entry.key !== 'string' || !(Date.now() - entry.at < REMEMBER_MS)) return null;
  return entry;
}
function writeSlot(slot: string, entry: Remembered | null): void {
  if (entry) rememberedSaves.set(slot, entry); else rememberedSaves.delete(slot);
  try {
    if (entry) window.sessionStorage.setItem(SLOT_PREFIX + slot, JSON.stringify(entry));
    else window.sessionStorage.removeItem(SLOT_PREFIX + slot);
  } catch { /* kept in memory */ }
}

const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

/** Settles within `ms` even if the request ignores its abort signal; a timeout, a throw or an empty reply is unclear. */
async function withLimit(
  start: (signal: AbortSignal) => PromiseLike<{ data: unknown; error: unknown }>,
  ms: number,
  rpcName: string,
): Promise<{ data: unknown; error: unknown }> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<{ data: null; error: unknown }>((resolve) => {
    timer = setTimeout(() => {
      resolve({ data: null, error: new Error('No reply in time') });
      controller.abort();
    }, ms);
  });
  try {
    const reply = await Promise.race([start(controller.signal), limit]);
    if (!reply.error) assertRpcResult(reply.data, rpcName);
    return reply;
  } catch (error) {
    return { data: null, error };
  } finally {
    clearTimeout(timer);
  }
}

/** The saved record's id, or null when the server cannot confirm the save (which is not proof that it failed). */
async function lookUp(key: string): Promise<string | null> {
  const { data, error } = await withLimit((signal) =>
    supabase.rpc('get_request_status', { p_request_key: key }).abortSignal(signal), LOOKUP_LIMIT_MS, 'get_request_status');
  const reply = data as { state?: unknown; record_id?: unknown } | null;
  return !error && reply?.state === 'saved' && typeof reply.record_id === 'string' ? reply.record_id : null;
}

/** Asks until the save is confirmed, the waits run out, or `stillHere` says stop. */
async function lookUpUntilSaved(key: string, stillHere: () => boolean, waits = LOOKUP_WAITS_MS): Promise<string | null> {
  for (const ms of waits) {
    if (ms > 0) await wait(ms);
    if (!stillHere()) return null;
    const recordId = await lookUp(key);
    if (recordId) return recordId;
  }
  return null;
}

interface HeldRequest {
  key: string;
  digest: string;
  send: SafeSaveRequest['send'];
  /** An earlier try of this same request may have gone through. */
  sentBefore: boolean;
  /** The unconfirmed save this one follows; it is remembered again if the server refuses this one outright. */
  previous: { held: Remembered | null; earlier: EarlierSave | null };
}

/** What one answer proves about the request it belongs to. */
function readAnswer({ data, error }: { data: unknown; error: unknown }, idField: string, sentBefore: boolean) {
  const reply = !error && data && typeof data === 'object' ? data as Record<string, unknown> : null;
  const recordId = reply?.[idField];
  // The key belongs to a save with other content (or a receipt nobody can use), so a lookup would answer for that one.
  const otherContent = Boolean(error) && getIdempotencyBindingRejection(error) !== null;
  const refused = otherContent || (Boolean(error) && isDefinitiveRpcRejection(error));
  return {
    saved: reply && typeof recordId === 'string' ? { recordId, data: reply } : null,
    error,
    otherContent,
    refused,
    // Only a refusal of the first and only send proves nothing was saved.
    nothingSaved: refused && !sentBefore && !otherContent,
  };
}
type Answer = ReturnType<typeof readAnswer>;

/** Notes this try as its key's latest, with whether this save was already reported (also before a reload). */
function startTry({ key, digest, previous: { held } }: HeldRequest): Remembered {
  const reported = tries.get(key)?.reported ?? (held?.key === key && held.reported === true);
  const sent: Remembered = { key, digest, at: Date.now(), ...(reported && { reported }) };
  tries.set(key, { latest: sent, reported });
  return sent;
}

/** True the first time any visit reports this request as saved. */
function firstNews(key: string, latest: Remembered): boolean {
  const known = tries.get(key);
  tries.set(key, { latest: known?.latest ?? latest, reported: true });
  return !known?.reported;
}

/** The answer landed after the person left. A save that went through, or may have, stays remembered. */
function outcomeAfterLeaving(answer: Answer, sent: Remembered): SafeSaveOutcome {
  if (answer.saved) return { status: 'saved_after_leaving', ...answer.saved, firstNews: firstNews(sent.key, sent) };
  // Someone who came back and sent this again may have saved it: then this refusal is not the last word.
  const lastWord = tries.get(sent.key)?.latest === sent;
  return answer.refused && lastWord
    ? { status: 'refused_after_leaving', error: answer.error, unsure: !answer.nothingSaved } : { status: 'stopped' };
}

/** Different content, while nobody knows whether the save before it went through. */
const mustAsk = (held: Remembered, digest: string, earlier: EarlierSave | null) =>
  held.digest !== digest && earlier?.state !== 'saved';

/** What the form still has to keep in mind once a save has ended. */
function whatRemains(
  saved: boolean, answer: Answer, sent: Remembered, previous: HeldRequest['previous'], creates: boolean,
): HeldRequest['previous'] {
  const { held, earlier } = previous;
  const isRepeat = held?.key === sent.key;
  const confirmed = earlier?.state === 'saved';
  if (saved) {
    // "Save anyway" went through, but the save before it is still unconfirmed: its content must not make a second one.
    const stillUnsure = creates && Boolean(held?.digest) && !isRepeat && !confirmed;
    return stillUnsure ? previous : { held: null, earlier: null };
  }
  if (answer.nothingSaved) return previous;
  // An empty digest matches no content, so the next save asks first instead of meeting the same refusal.
  if (answer.otherContent) return { held: { ...sent, digest: '' }, earlier: { state: 'unsure' } };
  // A refused repeat cannot undo a save the server already confirmed.
  return { held: sent, earlier: isRepeat && confirmed ? earlier : { state: 'unsure' } };
}

/**
 * @param operation the RPC's name (the key's first part, and the receipt's operation).
 * @param userId    the signed-in person.
 * @param record    the record being saved (`new` for a new one); null while no form is open.
 * @param options   `idField`: the reply's field that names the saved record. `creates`: true when each save makes
 *                  a new record, so the same content repeats the earlier request instead of making another. An
 *                  existing record is simply saved again: a replayed receipt could hide someone else's later change.
 */
export function useSafeSave(
  operation: string, userId: string | undefined, record: string | null,
  { idField, creates }: { idField: string; creates: boolean },
) {
  const { isSignedInAs } = useAuth();
  const slot = userId && record ? `${operation}:${userId}:${record}` : null;
  const [phase, setPhase] = useState<SafeSavePhase>('idle');
  const [earlier, setEarlier] = useState<EarlierSave | null>(null);
  // One token per open form. Anything still in flight compares it, so a late reply changes nothing on screen.
  const visitRef = useRef<object | null>(null);
  const busyRef = useRef(false);
  const requestRef = useRef<HeldRequest | null>(null);
  // The unconfirmed save this open form knows about. It does not age while the form is open.
  const heldRef = useRef<Remembered | null>(null);
  const earlierRef = useRef<EarlierSave | null>(null);

  const showEarlier = useCallback((value: EarlierSave | null) => {
    earlierRef.current = value;
    setEarlier(value);
  }, []);

  /** Asks the server about the held save, and shows it once confirmed. */
  const confirmHeld = useCallback(async (visit: object, slotName: string, held: Remembered, waits?: number[]) => {
    const stillHeld = () => visitRef.current === visit && heldRef.current === held;
    if (!held.digest) return;
    const recordId = await lookUpUntilSaved(held.key, stillHeld, waits);
    if (!recordId || !stillHeld()) return;
    if (!creates) {
      heldRef.current = null;
      if (readSlot(slotName)?.at === held.at) writeSlot(slotName, null);
    }
    showEarlier({ state: 'saved', recordId });
  }, [creates, showEarlier]);

  useEffect(() => {
    const visit = {};
    visitRef.current = visit;
    busyRef.current = false;
    requestRef.current = null;
    setPhase('idle');
    showEarlier(null);
    heldRef.current = slot ? readSlot(slot) : null;
    if (slot && heldRef.current) {
      // Assume the worst until the server says otherwise.
      showEarlier({ state: 'unsure' });
      void confirmHeld(visit, slot, heldRef.current);
    }
    return () => { visitRef.current = null; };
  }, [confirmHeld, showEarlier, slot, userId]);

  /** Sends the held request and settles it. The caller has taken the lock. */
  const attempt = useCallback(async (visit: object, slotName: string): Promise<SafeSaveOutcome> => {
    const request = requestRef.current;
    if (!request) return { status: 'stopped' };
    const stillHere = () => visitRef.current === visit;
    const sent = startTry(request);
    // The person may have come back and saved here again: only this try's own entry may be changed.
    const remember = (entry: Remembered | null) => {
      const stored = readSlot(slotName);
      if (stored?.key === sent.key && stored.at === sent.at) writeSlot(slotName, entry);
      if (stillHere()) heldRef.current = entry;
    };
    setPhase('saving');
    // Remembered before it is sent, so a reload in the middle still knows about it.
    writeSlot(slotName, sent);
    heldRef.current = sent;
    const answer = readAnswer(
      await withLimit((signal) => request.send(request.key, signal), SAVE_LIMIT_MS, operation), idField, request.sentBefore,
    );
    if (!stillHere()) {
      if (answer.nothingSaved) remember(request.previous.held);
      if (!userId || !isSignedInAs(userId)) return { status: 'stopped' };
      // Kept with the entry, so the same content sent again after a reload is not reported twice.
      if (answer.saved) remember({ ...sent, reported: true });
      return outcomeAfterLeaving(answer, sent);
    }

    let saved: { recordId: string; data: Record<string, unknown> | null } | null = answer.saved;
    if (!saved && !answer.otherContent && !answer.nothingSaved) {
      setPhase('checking');
      const recordId = await lookUpUntilSaved(request.key, stillHere, answer.refused ? [0] : LOOKUP_WAITS_MS);
      if (!stillHere()) return { status: 'stopped' };
      if (recordId) saved = { recordId, data: null };
    }

    busyRef.current = false;
    if (!saved && !answer.refused) {
      request.sentBefore = true;
      setPhase('unknown');
      return { status: 'unknown' };
    }
    requestRef.current = null;
    const remains = whatRemains(saved !== null, answer, sent, request.previous, creates);
    remember(remains.held);
    showEarlier(remains.earlier);
    setPhase('idle');
    return saved
      ? { status: 'saved', ...saved, firstNews: firstNews(sent.key, sent) }
      : { status: 'refused', error: answer.error, unsure: !answer.nothingSaved };
  }, [creates, idField, isSignedInAs, operation, showEarlier, userId]);

  const run = useCallback(async ({ content, send, before, confirmed }: SafeSaveRequest): Promise<SafeSaveOutcome> => {
    const visit = visitRef.current;
    // While a save is unknown only `retry` may send: the form is locked, so nothing else can be meant.
    if (!visit || !slot || !userId || busyRef.current || requestRef.current) return { status: 'stopped' };
    busyRef.current = true;
    setPhase('saving');
    const release = (outcome: SafeSaveOutcome): SafeSaveOutcome => {
      if (visitRef.current === visit) { busyRef.current = false; setPhase('idle'); }
      return outcome;
    };
    try {
      const digest = await digestIntentPayload(content);
      if (visitRef.current !== visit) return { status: 'stopped' };
      const held = heldRef.current;
      if (held && !confirmed && mustAsk(held, digest, earlierRef.current)) {
        // It may have landed since the form opened: ask with what the server knows now.
        await confirmHeld(visit, slot, held, [0]);
        return release({ status: visitRef.current === visit ? 'ask_first' : 'stopped' });
      }
      const repeats = creates && held?.digest === digest;
      if (!repeats && before && !(await before())) return release({ status: 'stopped' });
      if (visitRef.current !== visit) return { status: 'stopped' };
      const key = repeats ? held.key : generateIdempotencyKey(operation, userId);
      requestRef.current = { key, digest, send, sentBefore: repeats, previous: { held, earlier: earlierRef.current } };
      showEarlier(null);
    } catch (error) {
      return release({ status: 'refused', error, unsure: false });
    }
    return attempt(visit, slot);
  }, [attempt, confirmHeld, creates, operation, showEarlier, slot, userId]);

  /** Sends the very same request again. */
  const retry = useCallback(async (): Promise<SafeSaveOutcome> => {
    const visit = visitRef.current;
    if (!visit || !slot || busyRef.current || !requestRef.current) return { status: 'stopped' };
    busyRef.current = true;
    return attempt(visit, slot);
  }, [attempt, slot]);

  return { phase, earlier, run, retry };
}
