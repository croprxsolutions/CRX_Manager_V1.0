import { inspectPendingRetry, type RetryInspection } from './pendingRetry';

/** One Apply Credit request, kept in the browser tab until its outcome is known (#4342). */
export interface CreditApplyRequest {
  actorId: string;
  creditMemoId: string;
  creditMemoNumber: string;
  targetInvoiceId: string;
  amountCents: number;
}

/** An hour short of the 24 hours the server keeps a saved result, so a slow retry still finds it. */
const RETRY_WINDOW_MS = 23 * 60 * 60 * 1000;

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
  return /^(?:INVOICE_DELETED|NOT_A_CREDIT_MEMO|CREDIT_MEMO_NOT_POSTED|TARGET_IS_CREDIT_MEMO|TARGET_NOT_OPEN|CUSTOMER_MISMATCH|AMOUNT_EXCEEDS_CREDIT|AMOUNT_EXCEEDS_BALANCE|OPENING_BALANCE_OFFICE_ONLY)\b/.test(message)
    || /falls in closed accounting period/.test(message);
}
