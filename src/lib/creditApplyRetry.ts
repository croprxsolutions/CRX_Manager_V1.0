import { assertRpcResult, supabase } from './db';
import { sanitizeError } from './errorSanitizer';
import { generateIdempotencyKey, isDefinitiveRpcRejection } from './idempotency';
import { clearPendingRetry, createPendingRetryIfAbsent, inspectPendingRetry, type RetryInspection } from './pendingRetry';

/** One Apply Credit request, kept in the browser tab until its outcome is known (#4342). */
export interface CreditApplyRequest {
  actorId: string;
  creditMemoId: string;
  creditMemoNumber: string;
  targetInvoiceId: string;
  amountCents: number;
  /** Credits already on the invoice before the first send: any other match is this one, whatever the clocks say. */
  knownIds: string[];
}

export const CREDIT_STORAGE_TOAST = 'The credit was not sent, because this browser could not keep a record of it. Check that site storage is allowed, then reload.';

/** Requests waiting for a reply. Module-level: a send outlives the page that made it. */
export const creditSends = new Set<string>();

/** A link may spell the invoice's id in capitals: it is still the same invoice. */
export const creditRetryName = (actorId: string, invoiceId: string) => `apply-credit:${actorId}:${invoiceId.toLowerCase()}`;

const isText = (value: unknown) => typeof value === 'string' && value.length > 0;

function isCreditApplyRequest(value: unknown): value is CreditApplyRequest {
  const request = value as Partial<CreditApplyRequest> | null;
  return !!request && typeof request === 'object' && isText(request.actorId) && isText(request.creditMemoId)
    && isText(request.creditMemoNumber) && isText(request.targetInvoiceId)
    && Number.isSafeInteger(request.amountCents) && (request.amountCents as number) > 0
    && Array.isArray(request.knownIds) && request.knownIds.every(isText);
}

/** The unconfirmed request for this person and invoice. Its age does not matter: a retry checks the database first. */
export function readCreditRetry(actorId: string, invoiceId: string): RetryInspection<CreditApplyRequest> {
  const kept = inspectPendingRetry(creditRetryName(actorId, invoiceId), isCreditApplyRequest, actorId);
  return kept.kind === 'valid' && kept.pending.request.targetInvoiceId.toLowerCase() !== invoiceId.toLowerCase() ? { kind: 'damaged' } : kept;
}

/** Drops the kept request once its outcome is known, unless another one has taken its place. */
export function settleCreditRetry(actorId: string, invoiceId: string, key: string): void {
  const kept = readCreditRetry(actorId, invoiceId);
  if (kept.kind === 'valid' && kept.pending.key === key) clearPendingRetry(creditRetryName(actorId, invoiceId));
}

/**
 * Refusals apply_credit_memo_to_invoice makes only after it looked for this key's saved result and found none, so
 * they prove an earlier send saved nothing. It checks sign-in, role and owner before that look-up: those prove nothing.
 */
function refusedAfterReceiptCheck(error: unknown): boolean {
  const message = String((error as { message?: unknown } | null)?.message ?? '');
  return /^(?:INVOICE_DELETED|NOT_A_CREDIT_MEMO|CREDIT_MEMO_NOT_POSTED|TARGET_IS_CREDIT_MEMO|TARGET_NOT_OPEN|CUSTOMER_MISMATCH|AMOUNT_EXCEEDS_CREDIT|AMOUNT_EXCEEDS_BALANCE)\b/.test(message)
    || /falls in closed accounting period/.test(message);
}

export interface AppliedCredit {
  id: string;
  credit_memo_id: string;
  amount_cents: number;
  applied_by: string;
  applied_at: string;
  reversed_at: string | null;
  memo: { invoice_number: string } | null;
}

/** One database read returns at most this many rows, so a full answer may be missing some. */
const MAX_ROWS = 1000;

/** Every credit the database holds for this invoice, newest first. Throws when it cannot be read whole. */
export async function readAppliedCredits(invoiceId: string): Promise<AppliedCredit[]> {
  const { data, error } = await supabase.from('credit_memo_applications')
    .select('id, credit_memo_id, amount_cents, applied_by, applied_at, reversed_at, memo:invoices!credit_memo_applications_credit_memo_id_fkey(invoice_number)')
    .eq('target_invoice_id', invoiceId).order('applied_at', { ascending: false }).limit(MAX_ROWS);
  if (error) throw error;
  if ((data ?? []).length >= MAX_ROWS) throw new Error('This invoice has too many credits to check here. Ask an admin to look at it.');
  return data ?? [];
}

/** Nothing left this browser. The message is ready to show. */
export class CreditNotSentError extends Error {}

async function callApplyCredit(key: string, request: CreditApplyRequest): Promise<void> {
  const { data, error } = await supabase.rpc('apply_credit_memo_to_invoice', {
    p_credit_memo_id: request.creditMemoId,
    p_target_invoice_id: request.targetInvoiceId,
    p_amount_cents: request.amountCents,
    p_performed_by: request.actorId,
    p_idempotency_key: key,
  });
  if (error) throw error;
  assertRpcResult(data, 'apply_credit_memo_to_invoice');
}

/** First send: note the credits already on the invoice, keep the request in this tab, then send it. */
export async function sendNewCredit(request: Omit<CreditApplyRequest, 'knownIds'>, stillOpen: () => boolean): Promise<string> {
  let knownIds: string[];
  try {
    knownIds = (await readAppliedCredits(request.targetInvoiceId)).map((row) => row.id);
  } catch (err: unknown) {
    throw new CreditNotSentError(`The credit was not sent. ${sanitizeError(err)}`);
  }
  if (!stillOpen()) throw new CreditNotSentError('The credit was not sent, because you left the invoice first.');
  const key = generateIdempotencyKey('apply_credit_memo_to_invoice', request.actorId);
  const pending = { key, request: { ...request, knownIds }, sentAt: Date.now() };
  if (!createPendingRetryIfAbsent(creditRetryName(request.actorId, request.targetInvoiceId), pending)) throw new CreditNotSentError(CREDIT_STORAGE_TOAST);
  try {
    await callApplyCredit(key, pending.request);
  } catch (err: unknown) {
    // Only this send used the key, so a definitive refusal proves nothing was saved.
    if (isDefinitiveRpcRejection(err)) settleCreditRetry(request.actorId, request.targetInvoiceId, key);
    throw err;
  }
  return key;
}

/**
 * Retry: when the database already holds the credit, nothing is sent and its row is returned. When it does not, the
 * same key goes out again, so an earlier send still on its way cannot add a second one.
 */
export async function resendCredit(key: string, request: CreditApplyRequest, stillOpen: () => boolean): Promise<AppliedCredit | null> {
  const saved = (await readAppliedCredits(request.targetInvoiceId)).find((row) => row.credit_memo_id === request.creditMemoId
    && row.amount_cents === request.amountCents && row.applied_by === request.actorId && !request.knownIds.includes(row.id));
  if (saved) return saved;
  if (!stillOpen()) throw new CreditNotSentError('The credit was not sent again, because you left the invoice first.');
  try {
    await callApplyCredit(key, request);
  } catch (err: unknown) {
    if (isDefinitiveRpcRejection(err) && refusedAfterReceiptCheck(err)) settleCreditRetry(request.actorId, request.targetInvoiceId, key);
    throw err;
  }
  return null;
}
