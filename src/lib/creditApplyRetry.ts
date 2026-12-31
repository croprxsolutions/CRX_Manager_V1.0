import { assertRpcResult, supabase } from './db';
import { inspectPendingRetry, type RetryInspection } from './pendingRetry';

/** One Apply Credit request, kept in the browser tab until its outcome is known (#4342). */
export interface CreditApplyRequest {
  actorId: string;
  creditMemoId: string;
  creditMemoNumber: string;
  targetInvoiceId: string;
  amountCents: number;
}

/** Half of the 24 hours the server keeps a saved result: a slow retry, or a computer clock set back by hours, still finds it. */
const RETRY_WINDOW_MS = 12 * 60 * 60 * 1000;

/** Requests waiting for a reply. Module-level: a send outlives the page that made it. */
export const creditSends = new Set<string>();

export const creditRetryName = (actorId: string, invoiceId: string) => `apply-credit:${actorId}:${invoiceId}`;

const isText = (value: unknown) => typeof value === 'string' && value.length > 0;

export function isCreditApplyRequest(value: unknown): value is CreditApplyRequest {
  const request = value as Partial<CreditApplyRequest> | null;
  return !!request && typeof request === 'object' && isText(request.actorId) && isText(request.creditMemoId)
    && isText(request.creditMemoNumber) && isText(request.targetInvoiceId)
    && Number.isSafeInteger(request.amountCents) && (request.amountCents as number) > 0;
}

/** The unconfirmed request for this person and invoice. `expired`: too old to send again safely. */
export function readCreditRetry(actorId: string, invoiceId: string): RetryInspection<CreditApplyRequest> {
  const kept = inspectPendingRetry(creditRetryName(actorId, invoiceId), isCreditApplyRequest, actorId);
  if (kept.kind !== 'valid') return kept;
  if (kept.pending.request.targetInvoiceId !== invoiceId) return { kind: 'damaged' };
  const expired = kept.pending.expired || Date.now() - kept.pending.sentAt >= RETRY_WINDOW_MS;
  return { kind: 'valid', pending: { ...kept.pending, expired } };
}

/**
 * Refusals apply_credit_memo_to_invoice makes only after it looked for this key's saved result and found none, so
 * they prove an earlier send saved nothing. It checks sign-in, role and owner before that look-up: those prove nothing.
 */
export function refusedAfterReceiptCheck(error: unknown): boolean {
  const message = String((error as { message?: unknown } | null)?.message ?? '');
  return /^(?:INVOICE_DELETED|NOT_A_CREDIT_MEMO|CREDIT_MEMO_NOT_POSTED|TARGET_IS_CREDIT_MEMO|TARGET_NOT_OPEN|CUSTOMER_MISMATCH|AMOUNT_EXCEEDS_CREDIT|AMOUNT_EXCEEDS_BALANCE)\b/.test(message)
    || /falls in closed accounting period/.test(message);
}

export interface AppliedCredit {
  id: string;
  credit_memo_id: string;
  amount_cents: number;
  applied_by: string | null;
  applied_at: string;
  reversed_at: string | null;
}

/** Every credit the database holds for this invoice, newest first. Throws when it cannot be read. */
export async function readAppliedCredits(invoiceId: string): Promise<AppliedCredit[]> {
  const { data, error } = await supabase.from('credit_memo_applications')
    .select('id, credit_memo_id, amount_cents, applied_by, applied_at, reversed_at')
    .eq('target_invoice_id', invoiceId).order('applied_at', { ascending: false });
  if (error) throw error;
  return data ?? [];
}

/**
 * Sends a credit once. A retry first asks the database what it holds, so it relies on neither the server's saved result
 * nor this computer's clock being right; when the credit is there, nothing is sent and its row is returned.
 * A clock that runs fast only misses the match, and the same key then returns the first result.
 */
export async function sendCreditApply(key: string, request: CreditApplyRequest, firstSentAt: number | null): Promise<AppliedCredit | null> {
  if (firstSentAt !== null) {
    const saved = (await readAppliedCredits(request.targetInvoiceId)).find((row) => row.credit_memo_id === request.creditMemoId
      && row.amount_cents === request.amountCents && row.applied_by === request.actorId && Date.parse(row.applied_at) >= firstSentAt);
    if (saved) return saved;
  }
  const { data, error } = await supabase.rpc('apply_credit_memo_to_invoice', {
    p_credit_memo_id: request.creditMemoId,
    p_target_invoice_id: request.targetInvoiceId,
    p_amount_cents: request.amountCents,
    p_performed_by: request.actorId,
    p_idempotency_key: key,
  });
  if (error) throw error;
  assertRpcResult(data, 'apply_credit_memo_to_invoice');
  return null;
}
