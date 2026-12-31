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
}

/** Whose batch it is, never "this customer": another customer's page may be the one that says it. */
export const batchOwner = (batch: PrepayBatch) => batch.customerName || `the customer on ${batch.lines[0]?.invoiceNumber ?? 'an earlier invoice'}`;

/** The browser's copy may have been written by another version of the app, or damaged. */
export function isReadableBatch(batch: PrepayBatch | null | undefined): batch is PrepayBatch {
  return !!batch && typeof batch.customerId === 'string' && batch.customerId !== '' && typeof batch.customerName === 'string'
    && Array.isArray(batch.discounts) && Array.isArray(batch.lines) && batch.lines.length > 0
    && batch.lines.every((line) => typeof line?.invoiceNumber === 'string' && Number.isSafeInteger(line.amount_cents));
}

// Keys of batches dropped after a refusal that proved nothing was saved. The person was told to enter those again, so a tab
// that was open all along and still shows one must never send it. The latest 50 are far more than one day's refusals.
const droppedName = (userId: string) => `crx:prepay-dropped:${userId}`;
function droppedKeys(userId: string): string[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(droppedName(userId)) ?? '[]');
    return Array.isArray(kept) ? kept.filter((key): key is string => typeof key === 'string') : [];
  } catch { return []; }
}
function noteDropped(userId: string, key: string): void {
  localStorage.setItem(droppedName(userId), JSON.stringify([...droppedKeys(userId), key].slice(-50)));
}

// A save outlives the view that started it: every view of the workspace in this tab stays locked until the reply is in.
let runningSave = false;
const saveListeners = new Set<() => void>();
const setRunningSave = (running: boolean) => { runningSave = running; saveListeners.forEach((listener) => listener()); };
const onRunningSave = (listener: () => void) => { saveListeners.add(listener); return () => { saveListeners.delete(listener); }; };
const isSaveRunning = () => runningSave;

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
async function warnMissedDiscounts(expected: Map<string, { offerCents: number; number: string }>,
  warn: (text: string) => void): Promise<void> {
  if (expected.size === 0) return;
  const { data, error } = await supabase.rpc('get_invoice_early_pay', { p_invoice_ids: [...expected.keys()].slice(0, 500) });
  if (error) return;
  let rows: Array<{ invoice_id: string; offer_cents: number; taken_cents: number; blocked: string | null; discount_date: string | null }>;
  try { rows = assertRpcResult(data, 'get_invoice_early_pay'); } catch { return; }
  for (const r of Array.isArray(rows) ? rows : []) {
    const want = expected.get(r.invoice_id);
    const text = want ? earlyPayMissedText(r, want.offerCents) : null;
    if (want && text) warn(`${want.number}: ${text}`);
  }
}

/** True in every view of the workspace in this tab while a save is on its way. */
export const usePrepaySaveRunning = () => useSyncExternalStore(onRunningSave, isSaveRunning);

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
  const { profile } = useAuth();
  const userId = profile?.id || '';
  const { toast } = useToast();
  const saveRunning = usePrepaySaveRunning();
  const [saving, setSaving] = useState(false);
  const batch: KeptPrepayBatch = useUncertainMutationIntent<PrepayBatch>({
    operation: 'batch_apply_prepayments',
    userId,
    surface: 'prepay-workspace',
    scope: customerId,
    getIntentIdentity: (intent) => intent.lines,
  });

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

  // Sends a new batch, or the kept one again when `request` is the unconfirmed one: same key, same lines.
  const sendBatch = async (request: PrepayBatch) => {
    if (runningSave) return;
    const repeat = batch.isIntentLocked;
    const report = (error: unknown, step: string) => Sentry.captureException(error, { tags: { source: 'prepay_workspace', action: 'batch_apply_prepayments', step } });
    setSaving(true);
    setRunningSave(true);
    try {
      const keptKey = repeat ? batch.getAttemptIdempotencyKey() : null;
      if (keptKey && droppedKeys(userId).includes(keptKey)) {
        await batch.resolveIntent();
        toast('warning', `Nothing was sent: this save for ${batchOwner(request)} was refused in another tab, and may have been entered again since. Check its invoices first.`);
        onSettled();
        return;
      }
      let sent: PrepayBatch;
      let key: string;
      try {
        sent = await batch.beginIntent(request, batch.reviewedRequest);
        key = batch.getIdempotencyKey();
      } catch (error: unknown) {
        report(error, 'keep');
        toast('error', notSentMessage(error));
        // Another tab saved in between: lines staged here may be the same work, so they do not stay ready to send.
        if (error instanceof Error && error.message === UNCERTAIN_MUTATION_INTENT_CONFLICT) onSettled();
        return;
      }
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
        await settleFailure(error, sent, key, repeat);
        return;
      }
      toast('success', `Applied ${fmt(result.total_applied_cents)} across ${result.applied_count} allocation(s) for ${batchOwner(sent)}`);
      try {
        await batch.resolveIntent();
      } catch (error: unknown) {
        report(error, 'settle');
        toast('warning', 'The prepay was applied, but this browser could not clear its record. If it still asks you to finish this save, do so: nothing is applied twice.');
      }
      void warnMissedDiscounts(new Map(sent.discounts.map((d) => [d.invoiceId, { offerCents: d.offerCents, number: d.number }])), (text) => toast('warning', text));
      onSettled();
    } finally {
      setSaving(false);
      setRunningSave(false);
    }
  };

  const settleFailure = async (error: unknown, sent: PrepayBatch, key: string, repeat: boolean) => {
    // Only the first send can be judged by any refusal: before a repeat, an earlier send may have been saved.
    const mayStillBeSaved = repeat && !refusedAfterLookup(error);
    const outcome = mayStillBeSaved ? 'uncertain' : await batch.classifyFailure(error);
    const owner = batchOwner(sent);
    const heldElsewhere = outcome === 'definitive' && batch.getPendingIdempotencyKey() !== null;
    if (outcome === 'definitive' && !heldElsewhere) noteDropped(userId, key);
    if (outcome === 'resolved') {
      toast('success', `The prepay save for ${owner} was already confirmed in another tab.`);
      onSettled();
    } else if (outcome === 'uncertain') {
      toast('warning', `${mayStillBeSaved ? `${sanitizeError(error)} ` : ''}The prepay save for ${owner} is not confirmed yet. Use "Finish this save"; do not enter it again.`);
      onSettled();
    } else if (RETIRED.test(String((error as { message?: unknown }).message))) {
      toast('error', `This save for ${owner} was cleared earlier. Check the invoices before you enter it again.`);
      onSettled();
    } else {
      toast('error', `${sanitizeError(error)} Nothing was applied for ${owner}.${heldElsewhere
        ? ' Another tab still holds this save: close it, then finish the save here.' : repeat ? ' Check the balances and enter it again.' : ''}`);
      // After a first refusal the lines stay staged to correct.
      if (repeat || heldElsewhere) onSettled();
    }
  };

  return { batch, saving, saveRunning, blocked: saveRunning || batch.isIntentLocked, sendBatch };
}
