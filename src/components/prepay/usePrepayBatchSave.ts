/**
 * Saving a prepay batch: it is kept in this browser until its outcome is known, so a lost reply is finished with the same
 * key instead of being entered again (#4309, #4796). Contract: docs/plans/2026-12-31-prepay-workspace-saves-CONTRACT.md.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useToast } from '../ui/Toast';
import { useAuth } from '../../contexts/AuthContext';
import { supabase, assertRpcResult } from '../../lib/db';
import type { Json } from '../../types/supabase';
import {
  UNCERTAIN_MUTATION_INTENT_CONFLICT,
  UNCERTAIN_MUTATION_RECONCILIATION_MESSAGE,
  UNCERTAIN_MUTATION_RETRY_EXPIRED,
  useUncertainMutationIntent,
} from '../../hooks/useUncertainMutationIntent';
import { sanitizeError } from '../../lib/errorSanitizer';
import { earlyPayMissedText } from '../../lib/earlyPay';
import { formatCents as fmt } from '../../lib/money';
import { fetchAllRowsForIds, pageWithList } from '../../lib/pagedRead';
import { isDefinitiveRpcRejection } from '../../lib/idempotency';
import { Sentry } from '../../lib/sentry';

export interface PendingAllocation {
  prepay_credit_id: string;
  invoice_id: string;
  amount_cents: number;
}

/** One batch as it is sent, kept in this browser until its outcome is known (#4796). */
export interface PrepayBatch {
  customerId: string;
  /** Empty when the customer list did not name them. */
  customerName: string;
  /** Sent in this order: the database treats a reordered batch as a different one. */
  lines: Array<PendingAllocation & { invoiceNumber: string }>;
  /** Invoices this batch pays down to exactly their open early-pay offer. */
  discounts: Array<{ invoiceId: string; offerCents: number; number: string }>;
  /** Prepay already recorded on these credits before the first send: any other match is this batch, whatever the clocks say. */
  knownIds: string[];
}
export type NewPrepayBatch = Omit<PrepayBatch, 'knownIds'>;

/** Whose batch it is, never "this customer": another customer's page may be the one that says it. */
export const batchOwner = (batch: NewPrepayBatch) => batch.customerName || `the customer on ${batch.lines[0]?.invoiceNumber ?? 'an earlier invoice'}`;

const isText = (value: unknown) => typeof value === 'string' && value !== '';
const isCents = (value: unknown) => Number.isSafeInteger(value) && (value as number) > 0;

/** The browser's copy may have been written by another version of the app, or damaged. */
export function isReadableBatch(batch: PrepayBatch | null | undefined): batch is PrepayBatch {
  return !!batch && isText(batch.customerId) && typeof batch.customerName === 'string'
    && Array.isArray(batch.lines) && batch.lines.length > 0
    && batch.lines.every((line) => isText(line?.prepay_credit_id) && isText(line.invoice_id) && isText(line.invoiceNumber) && isCents(line.amount_cents))
    && Array.isArray(batch.discounts) && batch.discounts.every((d) => isText(d?.invoiceId) && isText(d.number) && isCents(d.offerCents))
    && Array.isArray(batch.knownIds) && batch.knownIds.every(isText);
}

// A batch dropped after a refusal that proved nothing was saved, or cleared by hand: the person was told to enter it again, so a
// tab that was open all along and still shows it must never send it.
const DROPPED = 'crx:prepay-dropped:';
const droppedName = (key: string) => `${DROPPED}${key}`;
const wasDropped = (key: string) => localStorage.getItem(droppedName(key)) !== null;
export function noteDroppedBatch(key: string): boolean {
  // No tab can send a batch after a day, so older notes are not needed.
  for (const name of Object.keys(localStorage).filter((n) => n.startsWith(DROPPED))) {
    if (Date.now() - Date.parse(localStorage.getItem(name) ?? '') > 7 * 24 * 60 * 60 * 1000) localStorage.removeItem(name);
  }
  try { localStorage.setItem(droppedName(key), new Date().toISOString()); return true; } catch { return false; }
}

interface PrepayRecord { id: string; prepay_credit_id: string; invoice_id: string; applied_amount_cents: number; applied_by: string | null }

/** All prepay recorded on the batch's credits. Throws when it cannot be read whole. */
async function readPrepayRecords(batch: NewPrepayBatch): Promise<PrepayRecord[]> {
  const { data, error } = await fetchAllRowsForIds<PrepayRecord, string>(batch.lines.map((line) => line.prepay_credit_id), (creditIds, from, to) => pageWithList(supabase
    .from('prepay_applications')
    .select('id, prepay_credit_id, invoice_id, applied_amount_cents, applied_by', { count: 'exact' })
    .in('prepay_credit_id', creditIds)
    .order('id')
    .range(from, to)));
  if (error || !data) throw error ?? new Error('The prepay records could not be read.');
  return data;
}

/** A batch is saved whole or not at all: it is there when every line has its own new record by this person. */
function isRecorded(batch: PrepayBatch, records: PrepayRecord[], userId: string): boolean {
  const fresh = records.filter((r) => r.applied_by === userId && !batch.knownIds.includes(r.id));
  return batch.lines.every((line) => {
    const at = fresh.findIndex((r) => r.prepay_credit_id === line.prepay_credit_id && r.invoice_id === line.invoice_id && r.applied_amount_cents === line.amount_cents);
    if (at >= 0) fresh.splice(at, 1);
    return at >= 0;
  });
}

// A save outlives the view that started it: every view of the workspace in this tab stays locked until the reply is in.
// 'checking' until this browser holds the batch: before that a reload loses the staged lines.
let savePhase: 'idle' | 'checking' | 'kept' = 'idle';
const saveListeners = new Set<() => void>();
const setSavePhase = (phase: typeof savePhase) => { savePhase = phase; saveListeners.forEach((listener) => listener()); };
const onSavePhase = (listener: () => void) => { saveListeners.add(listener); return () => { saveListeners.delete(listener); }; };
const getSavePhase = () => savePhase;

/**
 * One tab of this browser sends at a time, from its check to its answer: a refusal here can then never cross a repeat of the
 * same batch that another tab has on its way. False when another tab is at it.
 */
const asOnlyTab = async (work: () => Promise<void>): Promise<boolean> =>
  await navigator.locks.request('crx:prepay-batch-save', { ifAvailable: true }, async (lock) => {
    if (lock) await work();
    return lock !== null;
  });

const RETIRED = /^IDEMPOTENCY_REQUEST_RETIRED\b/;
/**
 * Refusals batch_apply_prepayments makes only after it looked for this key's saved result and found none, so they prove an
 * earlier send saved nothing. It checks sign-in and role before that look-up: those prove nothing.
 */
function refusedAfterLookup(error: unknown): boolean {
  const message = String((error as { message?: unknown } | null)?.message ?? '');
  return RETIRED.test(message) || /falls in closed accounting period/.test(message)
    || /^(?:CUSTOMER_MISMATCH|Invoice not found|Prepay credit not found|Can only apply prepay|Application amount must|Amount exceeds)\b/.test(message);
}

function notSentMessage(error: unknown): string {
  const reason = error instanceof Error ? error.message : '';
  if (reason === UNCERTAIN_MUTATION_RETRY_EXPIRED) return UNCERTAIN_MUTATION_RECONCILIATION_MESSAGE;
  if (reason === UNCERTAIN_MUTATION_INTENT_CONFLICT) {
    return 'Nothing was sent: another tab changed or finished this save. If this stays, close this tab and open Prepayments in a new one.';
  }
  return 'Nothing was sent, because this browser could not keep a record of the save. Check that site storage is allowed, then reload.';
}

// S4 (Taha 2026-12-08, warn): an apply that pays an invoice down to its open offer saves even if the offer was
// withdrawn or can no longer be earned before the save; say what is still owed. A failed read only skips the warning.
async function warnMissedDiscounts(expected: Map<string, { offerCents: number; number: string }>, owner: string,
  warn: (text: string) => void): Promise<void> {
  if (expected.size === 0) return;
  const { data, error } = await supabase.rpc('get_invoice_early_pay', { p_invoice_ids: [...expected.keys()].slice(0, 500) });
  if (error) return;
  // Never more than is still owed: a batch finished later may have been paid down or off since.
  const { data: invoices } = await supabase.from('invoices').select('id, balance_cents').in('id', [...expected.keys()].slice(0, 500));
  const owed = new Map((invoices ?? []).map((i) => [i.id, i.balance_cents]));
  let rows: Array<{ invoice_id: string; offer_cents: number; taken_cents: number; blocked: string | null; discount_date: string | null }>;
  try { rows = assertRpcResult(data, 'get_invoice_early_pay'); } catch { return; }
  for (const r of Array.isArray(rows) ? rows : []) {
    const want = expected.get(r.invoice_id);
    const left = Math.min(want?.offerCents ?? 0, owed.get(r.invoice_id) ?? 0);
    const text = left > 0 ? earlyPayMissedText(r, left) : null;
    if (want && text) warn(`${want.number}, ${owner}: ${text}`);
  }
}

/** True in every view of the workspace in this tab while a save is on its way. */
export const usePrepaySaveRunning = () => useSyncExternalStore(onSavePhase, getSavePhase) !== 'idle';

export type KeptPrepayBatch = ReturnType<typeof useUncertainMutationIntent<PrepayBatch>>;

/**
 * One customer's view of the batch save. `onSettled` shows current balances after this view's own save;
 * `onSettledElsewhere` runs when a save this view did not make has started or settled.
 */
export function usePrepayBatchSave({ customerId, onSettled, onSettledElsewhere }: {
  customerId: string;
  onSettled: () => void;
  onSettledElsewhere: () => void;
}) {
  const { profile, isSignedInAs } = useAuth();
  const userId = profile?.id || '';
  const { toast } = useToast();
  const saveRunning = usePrepaySaveRunning();
  const checking = useSyncExternalStore(onSavePhase, getSavePhase) === 'checking';
  const [saving, setSaving] = useState(false);
  const batch: KeptPrepayBatch = useUncertainMutationIntent<PrepayBatch>({
    operation: 'batch_apply_prepayments',
    userId,
    surface: 'prepay-workspace',
    scope: customerId,
    getIntentIdentity: (intent) => intent.lines,
  });

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // A message names a customer and may come late: it is only for the person who saved.
  const say = (type: 'success' | 'error' | 'warning', text: string) => {
    if (isSignedInAs(userId)) toast(type, text);
  };

  // Another tab settled or dropped the very batch this one still shows: nothing is left to finish here.
  const { isIntentResolved, unresolvedIntent, resolveIntent, getAttemptIdempotencyKey } = batch;
  useEffect(() => {
    if (!unresolvedIntent || saveRunning) return;
    const key = getAttemptIdempotencyKey();
    if (!isIntentResolved && !(key !== null && wasDropped(key))) return;
    void resolveIntent().then(() => { if (mounted.current) onSettledElsewhere(); }, () => { /* Finish checks again before it sends. */ });
  }, [getAttemptIdempotencyKey, isIntentResolved, onSettledElsewhere, resolveIntent, saveRunning, unresolvedIntent]);

  // A save made by another view or tab started or settled: lines staged here were checked against balances it may have
  // changed, and may be the same work. Start again from what the database holds.
  const recordSeen = `${batch.isIntentLocked}|${batch.reviewedRequest?.requireFreshAfter ?? ''}`;
  const seen = useRef({ record: recordSeen, running: saveRunning, own: false });
  useEffect(() => {
    const before = seen.current;
    const own = saving || before.own;
    seen.current = { record: recordSeen, running: saveRunning, own: saving };
    if (!own && !saveRunning && (before.running || before.record !== recordSeen)) onSettledElsewhere();
  }, [onSettledElsewhere, recordSeen, saveRunning, saving]);

  const report = (error: unknown, step: string) => Sentry.captureException(error, { tags: { source: 'prepay_workspace', action: 'batch_apply_prepayments', step } });

  const settle = async () => {
    try {
      await batch.resolveIntent();
    } catch (error: unknown) {
      report(error, 'settle');
      say('warning', 'This save is settled, but this browser could not clear its record. If it still asks you to finish it, do so: nothing is applied twice.');
    }
  };

  /** True when the kept batch needs no sending: it was settled in another tab, or the database already holds it. */
  const alreadySettled = async (request: PrepayBatch): Promise<boolean> => {
    const key = batch.getAttemptIdempotencyKey();
    if (key !== null && wasDropped(key)) {
      say('warning', `Nothing was sent: this save for ${batchOwner(request)} was refused in another tab, and may have been entered again since. Check its invoices first.`);
    } else if (batch.getIsIntentResolved()) {
      say('warning', `Nothing was sent: another tab settled this save for ${batchOwner(request)}. The balances shown are current.`);
    } else if (isRecorded(request, await readPrepayRecords(request), userId)) {
      say('success', `Already recorded for ${batchOwner(request)}: ${fmt(request.lines.reduce((sum, line) => sum + line.amount_cents, 0))} across ${request.lines.length} allocation(s), applied by you since this save. Nothing was sent again.`);
      warnDiscounts(request);
    } else {
      return false;
    }
    await settle();
    return true;
  };

  const warnDiscounts = (sent: PrepayBatch) => {
    void warnMissedDiscounts(new Map(sent.discounts.map((d) => [d.invoiceId, { offerCents: d.offerCents, number: d.number }])), batchOwner(sent), (text) => say('warning', text));
  };

  /** Keeps the batch in this browser. Null when nothing may be sent; the reason has been shown. */
  const prepare = async (request: NewPrepayBatch | PrepayBatch, repeat: boolean): Promise<{ sent: PrepayBatch; key: string } | null> => {
    let whole: PrepayBatch;
    try {
      if (repeat && await alreadySettled(request as PrepayBatch)) {
        onSettled();
        return null;
      }
      whole = 'knownIds' in request ? request : { ...request, knownIds: (await readPrepayRecords(request)).map((r) => r.id) };
    } catch (error: unknown) {
      report(error, 'check');
      say('error', `Nothing was sent, because the prepay already recorded could not be checked. ${sanitizeError(error)}`);
      return null;
    }
    try {
      const sent = await batch.beginIntent(whole, batch.reviewedRequest);
      const key = batch.getIdempotencyKey();
      // Another tab may have dropped it while this one was checking.
      if (wasDropped(key)) {
        await alreadySettled(sent);
        onSettled();
        return null;
      }
      return { sent, key };
    } catch (error: unknown) {
      report(error, 'keep');
      say('error', notSentMessage(error));
      // Another tab saved in between: lines staged here may be the same work, so they do not stay ready to send.
      if (error instanceof Error && error.message === UNCERTAIN_MUTATION_INTENT_CONFLICT) onSettled();
      return null;
    }
  };

  // Sends a new batch, or the kept one again when `request` is the unconfirmed one: same key, same lines.
  const sendBatch = async (request: NewPrepayBatch | PrepayBatch) => {
    if (savePhase !== 'idle') return;
    if (!navigator.locks) say('error', 'Nothing was sent: this browser is too old to save prepay safely. Update it and try again.');
    else if (!await asOnlyTab(() => sendAlone(request))) say('warning', 'Nothing was sent: another CRX tab is still saving prepay. Wait for it to end, or close that tab, then try again.');
  };

  const sendAlone = async (request: NewPrepayBatch | PrepayBatch) => {
    if (savePhase !== 'idle') return;
    const repeat = batch.isIntentLocked;
    setSaving(true);
    setSavePhase(repeat ? 'kept' : 'checking');
    try {
      const ready = await prepare(request, repeat);
      if (!ready) return;
      setSavePhase('kept');
      const { sent, key } = ready;
      let result: { applied_count: number; total_applied_cents: number };
      try {
        const { data, error } = await supabase.rpc('batch_apply_prepayments', {
          p_allocations: sent.lines.map((a) => ({
            prepay_credit_id: a.prepay_credit_id,
            invoice_id: a.invoice_id,
            amount_cents: a.amount_cents,
          })) as Json,
          p_performed_by: userId,
          p_idempotency_key: key,
        });
        if (error) throw error;
        result = assertRpcResult<{ applied_count: number; total_applied_cents: number }>(data, 'batch_apply_prepayments');
      } catch (error: unknown) {
        report(error, 'send');
        await (repeat ? settleRepeatFailure(error, sent, key) : settleFirstFailure(error, sent, key));
        return;
      }
      say('success', `Applied ${fmt(result.total_applied_cents)} across ${result.applied_count} allocation(s) for ${batchOwner(sent)}`);
      await settle();
      warnDiscounts(sent);
      onSettled();
    } finally {
      setSaving(false);
      setSavePhase('idle');
    }
  };

  const stillUnconfirmed = (sent: PrepayBatch) => `The prepay save for ${batchOwner(sent)} is not confirmed yet. Use "Finish this save"; do not enter it again.`;

  /**
   * Releases a batch the database refused with nothing saved. Marked first, so no tab can send it once the person may enter it
   * again.
   */
  const drop = async (error: unknown, sent: PrepayBatch, key: string, advice: string) => {
    const marked = noteDroppedBatch(key);
    await settle();
    say('error', RETIRED.test(String((error as { message?: unknown }).message))
      ? `This save for ${batchOwner(sent)} was cleared earlier. Check the invoices before you enter it again.`
      : `${sanitizeError(error)} Nothing was applied for ${batchOwner(sent)}.${advice}${marked ? '' : ' Close any other CRX tab first.'}`);
  };

  /** Only this send used the key, so any certain refusal proves nothing was saved: the lines stay staged to correct. */
  const settleFirstFailure = async (error: unknown, sent: PrepayBatch, key: string) => {
    if (isDefinitiveRpcRejection(error)) return drop(error, sent, key, '');
    const outcome = await batch.classifyFailure(error);
    say('warning', outcome === 'resolved' ? `Another tab settled the prepay save for ${batchOwner(sent)}. The balances shown are current.` : stillUnconfirmed(sent));
    onSettled();
  };

  /** Before a repeat, an earlier send may have been saved: only a refusal made after the database looked for it drops the batch. */
  const settleRepeatFailure = async (error: unknown, sent: PrepayBatch, key: string) => {
    if (isDefinitiveRpcRejection(error) && refusedAfterLookup(error)) await drop(error, sent, key, ' Check the balances and enter it again.');
    else say('warning', `${isDefinitiveRpcRejection(error) ? `${sanitizeError(error)} ` : ''}${stillUnconfirmed(sent)}`);
    onSettled();
  };

  return { batch, saving, checking, saveRunning, blocked: saveRunning || batch.isIntentLocked, sendBatch };
}
