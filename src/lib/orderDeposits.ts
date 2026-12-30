/**
 * T1.3 order deposits: a check taken on an order before delivery, or customer prepay set aside for it. The database
 * (20270505020000_order_deposits.sql) decides everything; this file reads its summary, calls its two office writers
 * and puts the summary into the words the order page shows.
 */
import { assertRpcResult, rpcCodeDetail, RpcErrorCodes, sanitizeError, supabase } from './db';
import { parseLocalDate } from './dateUtils';
import { formatCents } from './money';
import { fetchAllRows, pageWithList } from './pagedRead';
import { parseDuplicateDetail, type DuplicateOutcome } from './paymentDuplicate';
import { readDollarEntry } from './parseCents';
import type { MovePrepayToOrderResult, OrderDepositEntry, OrderDepositSummary, ReleaseOrderDepositResult, TakeOrderPaymentResult } from '../types';

export type OrderPaymentsLoad = 'loading' | 'ready' | 'failed' | 'denied';

export async function loadOrderDepositSummary(orderId: string): Promise<OrderDepositSummary> {
  const { data, error } = await supabase.rpc('get_order_deposit_summary', { p_order_id: orderId });
  if (error) throw error;
  const summary = assertRpcResult<OrderDepositSummary>(data, 'get_order_deposit_summary');
  if (!summary || !Array.isArray(summary.entries)) throw new Error('get_order_deposit_summary returned no summary');
  return summary;
}

export interface TakeOrderPaymentRequest {
  orderId: string;
  amountCents: number;
  checkNumber: string;
  /** Today, the Chicago business day: the database takes no other date. */
  paymentDate: string;
  notes: string;
  performedBy: string;
  idempotencyKey: string;
  /** Record Anyway: the token from the duplicate-check refusal, sent with the same key. */
  duplicateToken?: string;
  /** The customer the dialog showed: refused (ORDER_CHANGED) when the order has another one by now. */
  shownCustomerId: string;
}

export async function takeOrderPayment(request: TakeOrderPaymentRequest): Promise<TakeOrderPaymentResult> {
  const { data, error } = await supabase.rpc('take_order_payment', {
    p_order_id: request.orderId,
    p_amount_cents: request.amountCents,
    p_payment_method: 'check',
    p_reference_number: request.checkNumber,
    p_payment_date: request.paymentDate,
    p_notes: request.notes || undefined,
    p_performed_by: request.performedBy,
    p_idempotency_key: request.idempotencyKey,
    p_confirm_duplicate_token: request.duplicateToken,
    p_shown_customer_id: request.shownCustomerId,
  });
  // Thrown as it came: the duplicate-check refusal carries its token in `details`.
  if (error) throw error;
  return assertRpcResult<TakeOrderPaymentResult>(data, 'take_order_payment');
}

/** `duplicateToken`: the confirm step after the repeat refusal (ORDER_DEPOSIT_DUPLICATE), sent with the same key. */
export async function movePrepayToOrder(request: {
  orderId: string; amountCents: number; performedBy: string; idempotencyKey: string; duplicateToken?: string; shownCustomerId: string;
}): Promise<MovePrepayToOrderResult> {
  const { data, error } = await supabase.rpc('move_prepay_to_order', {
    p_order_id: request.orderId,
    p_amount_cents: request.amountCents,
    p_performed_by: request.performedBy,
    p_idempotency_key: request.idempotencyKey,
    p_confirm_duplicate_token: request.duplicateToken,
    p_shown_customer_id: request.shownCustomerId,
  });
  if (error) throw error;
  return assertRpcResult<MovePrepayToOrderResult>(data, 'move_prepay_to_order');
}

/** Admin or Office: take a hold off, so the money is the customer's free prepay again (then apply it on the Prepay screen). The database checks the role. */
export async function releaseOrderDeposit(request: {
  orderId: string; creditId: string; amountCents: number; note: string; performedBy: string; idempotencyKey: string; duplicateToken?: string;
}): Promise<ReleaseOrderDepositResult> {
  const { data, error } = await supabase.rpc('release_order_deposit', {
    p_order_id: request.orderId,
    p_prepay_credit_id: request.creditId,
    p_amount_cents: request.amountCents,
    p_note: request.note,
    p_performed_by: request.performedBy,
    p_idempotency_key: request.idempotencyKey,
    p_confirm_duplicate_token: request.duplicateToken,
  });
  if (error) throw error;
  return assertRpcResult<ReleaseOrderDepositResult>(data, 'release_order_deposit');
}

/** `credits`: how much of that order's held money sits on each prepay credit; they add up to `held_cents`. */
export interface OrderDepositsHeldRow { order_id: string; order_number: string; held_cents: number; credits: { credit_id: string; held_cents: number }[] }

/**
 * What each of a customer's orders holds of their prepay today: money the prepay screens must not offer as spendable.
 * Read page by page (one row per order, sorted by its id): a single request is cut off at the API's row cap, and a
 * short list would show too much as available. Any failed or cut-short read throws; it is never a partial total.
 */
export async function loadOrderDepositsHeld(customerId: string): Promise<OrderDepositsHeldRow[]> {
  const { data, error } = await fetchAllRows((from, to) => pageWithList(supabase
    .rpc('get_order_deposits_held', { p_customer_id: customerId }, { count: 'exact' })
    .order('order_id')
    .range(from, to)));
  if (error) throw error;
  return assertRpcResult<OrderDepositsHeldRow[]>(data, 'get_order_deposits_held');
}

/** What the prepay screens know about a customer's held prepay: the rows, still being read, or the read failed. */
export type OrderDepositsHeld = OrderDepositsHeldRow[] | 'checking' | 'failed';

/** All that a customer's orders hold. Only a finished read has a total. */
export const orderDepositsHeldCents = (held: OrderDepositsHeldRow[]) => held.reduce((sum, row) => sum + row.held_cents, 0);

/** What orders hold on one prepay credit: the part of its balance the database will not let go. */
export const heldOnCredit = (held: OrderDepositsHeldRow[], creditId: string) =>
  held.reduce((sum, row) => sum + row.credits.reduce((s, c) => (c.credit_id === creditId ? s + c.held_cents : s), 0), 0);

/**
 * The repeat refusal of a check number already on the order, a move or a release (ORDER_DEPOSIT_DUPLICATE), read by its code: the database's own sentence
 * and the token its confirm step sends back. Null when the error is not that refusal; `refusal` null when it carries
 * no usable token (nothing to confirm then).
 */
export function readRepeatRefusal(err: unknown): { text: string; outcome: DuplicateOutcome } | null {
  const text = rpcCodeDetail(err, RpcErrorCodes.ORDER_DEPOSIT_DUPLICATE);
  if (text === null) return null;
  return { text, outcome: { refusal: parseDuplicateDetail((err as { details?: unknown } | null)?.details) } };
}

/** A typed amount as whole cents (never float maths), or why it cannot be used. */
export function readPositiveAmount(text: string): { cents: number; error?: undefined } | { cents: null; error: string } {
  const { cents, problem } = readDollarEntry(text);
  if (cents === null) return { cents: null, error: problem };
  if (cents <= 0) return { cents: null, error: 'Enter an amount above $0.00.' };
  return { cents };
}

export interface DepositRelease {
  creditId: string;
  /** "Check 1001" for a check taken on the order; "Customer prepay (check 1042)" for prepay moved onto it: how that prepay was paid, never called a check taken here. */
  from: string;
  /** YYYY-MM-DD, the day of the hold line. */
  date: string;
  isCheck: boolean;
  /** The check's or credit's original amount, as recorded when it was held; null on a line from before that was recorded. */
  creditAmountCents: number | null;
  /** What release_order_deposit caps against. */
  stillHeldCents: number;
}

export interface DepositRow {
  key: string;
  /** YYYY-MM-DD */
  date: string;
  label: string;
  reference: string;
  /** Set on a hold line whose credit still has money held for this order: what an admin or Office user can release. */
  release: DepositRelease | null;
  /** With its sign: + money in, − money out. */
  amount: string;
  heldAfterCents: number;
}

const MINUS = '\u2212';
// The money left the customer (it did not go back to prepay).
const NO_LONGER_HELD: Partial<Record<OrderDepositEntry['reason'], (e: OrderDepositEntry) => string>> = {
  check_returned: (e) => (e.reference ? `Check ${e.reference} returned` : 'Check returned'),
  payment_voided: () => 'Payment voided',
};

// A check taken on the order, or prepay moved onto it. A line from before the source was recorded goes by why it was held.
const isCheckHold = (e: OrderDepositEntry) => (e.source_kind ? e.source_kind === 'check' : e.reason === 'check_taken');
// How the prepay moved in was paid, as recorded then: " (check 1042)", " (ACH, ref. 778)"; empty when nothing was recorded.
function paidHow({ payment_method: method, reference }: OrderDepositEntry): string {
  if (method === 'check' && reference) return ` (check ${reference})`;
  const parts = [method === 'ach' ? 'ACH' : method?.replaceAll('_', ' '), reference && `ref. ${reference}`].filter(Boolean);
  return parts.length ? ` (${parts.join(', ')})` : '';
}
const checkName = (e: OrderDepositEntry) => (e.reference ? `Check ${e.reference}` : 'Check');

function rowWords(e: OrderDepositEntry): Pick<DepositRow, 'label' | 'reference' | 'amount'> {
  const money = formatCents(e.amount_cents);
  if (e.kind === 'hold') {
    const note = e.note ? ` · ${e.note}` : '';
    return isCheckHold(e)
      ? { label: 'Check taken', reference: checkName(e) + note, amount: `+${money}` }
      : { label: 'Moved from customer prepay', reference: `No new money${paidHow(e)}${note}`, amount: `+${money}` };
  }
  const gone = NO_LONGER_HELD[e.reason];
  return gone
    ? { label: 'No longer held', reference: gone(e), amount: `${MINUS}${money}` }
    // The one other release: staff_released, always with its reason.
    : { label: 'Released to customer prepay', reference: e.note ? `By staff · ${e.note}` : 'By staff', amount: `${MINUS}${money}` };
}

// Held is per credit: the database puts what is still held on the credit's latest hold line and 0 on its earlier ones.
function releaseOf(e: OrderDepositEntry): DepositRelease | null {
  if (e.kind !== 'hold' || !e.still_held_cents || e.still_held_cents <= 0) return null;
  const isCheck = isCheckHold(e);
  return {
    creditId: e.prepay_credit_id, from: isCheck ? checkName(e) : `Customer prepay${paidHow(e)}`, date: e.date, isCheck,
    creditAmountCents: e.credit_amount_cents, stillHeldCents: e.still_held_cents,
  };
}

/** The summary's lines (oldest first, as the database sends them) as page rows, newest first, with the held amount after each. */
export function depositRows(entries: OrderDepositEntry[]): DepositRow[] {
  let held = 0;
  return entries.map((e, i) => {
    held += e.kind === 'hold' ? e.amount_cents : -e.amount_cents;
    return { key: String(i), date: e.date, release: releaseOf(e), heldAfterCents: held, ...rowWords(e) };
  }).reverse();
}

export const formatEntryDate = (ymd: string) => parseLocalDate(ymd).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

const CLOSED: Record<OrderDepositSummary['order_state'], string> = {
  // The order's status chip says "Closed": the same word here.
  open: "This order can't take a payment.", closed: 'This order is closed. Record payments on its invoice.',
  cancelled: 'This order is cancelled.', voided: 'This order is voided.', deleted: 'This order was deleted.',
};

/**
 * In place of Take payment and Use customer prepay once the order takes no payment (order_open false: closed,
 * cancelled, voided or deleted; the database refuses take and move then, release stays allowed); null while it does.
 * `canRecord`: the viewer records payments (admin or Office); anyone else is not told where to record one.
 */
export function closedLine(summary: OrderDepositSummary, canRecord = true): string | null {
  if (summary.order_open) return null;
  return !canRecord && summary.order_state === 'closed' ? 'This order is closed.' : CLOSED[summary.order_state];
}

// How a closed or cancelled order is named in "still held on this ... order" (the status chip's word).
const ENDED_WORD: Record<Exclude<OrderDepositSummary['order_state'], 'open'>, string> = {
  closed: 'closed', cancelled: 'cancelled', voided: 'voided', deleted: 'deleted',
};

/**
 * The one line about held money; null when nothing is held. Nothing applies it by itself: on an open order, how it
 * reaches an invoice by hand; on a closed or cancelled one (order_state, never the order's status), that it is
 * still held and needs a release. `canRelease`: the viewer is admin or Office (release_order_deposit refuses others).
 */
export function heldLine(summary: OrderDepositSummary, canRelease: boolean, owing: number[] = []): { text: string; ended: boolean } | null {
  const { held_cents: held, order_state: state } = summary;
  if (held <= 0) return null;
  if (state === 'open') {
    // `owing`: what each of the order's invoices still owes (above zero), for admin and Office, who can release.
    const owed = owing.reduce((sum, cents) => sum + cents, 0);
    if (!canRelease || owed <= 0) return { ended: false, text: 'To apply held money to an invoice, release it to customer prepay, then apply prepay to the invoice.' };
    const start = owing.length > 1 ? `Invoices on this order still owe ${formatCents(owed)}.` : `An invoice on this order still owes ${formatCents(owed)}.`;
    return { ended: false, text: `${start} To pay it with held money, release it to customer prepay, then apply prepay to the invoice.` };
  }
  const start = `${formatCents(held)} still held on this ${ENDED_WORD[state]} order`;
  if (!canRelease) return { ended: true, text: `${start}. Ask the office to release it.` };
  // Release is per credit: with more than one held, each line below has its own.
  const credits = summary.entries.filter((e) => e.kind === 'hold' && (e.still_held_cents ?? 0) > 0).length;
  return { ended: true, text: credits > 1 ? `${start}: release each one below.` : `${start}: release it.` };
}

/**
 * The invoice statuses prepay can be applied to (apply_prepay_to_invoice accepts both; the daily cron flips a past-due
 * posted invoice to overdue). The Prepay workspace lists these, and the order panel counts only these as still owing.
 */
export const PREPAY_APPLY_STATUSES = ['posted', 'overdue'] as const;

export interface PaymentAction { disabled: boolean; reason?: string }

/**
 * Why Use customer prepay is off when the order can hold no more. The limit is said, not that the products are paid
 * for: freight paid on an invoice, or another payer's, also takes room. Held money pays nothing until it is released and
 * applied, so it is never said to have paid the products. The order total is products only: with nothing held,
 * what an invoice still owes is freight, tax or another charge, paid on the invoice.
 */
function coveredReason(summary: OrderDepositSummary, invoicesOwe: boolean): string {
  if (summary.held_cents > 0) return "This order can't hold more. To pay an invoice with held money, release it to customer prepay, then apply it.";
  return `This order can't hold more.${invoicesOwe ? ' Freight, tax or other charges are paid on the invoice.' : ''}`;
}

/**
 * Whether Take payment and Use customer prepay can be pressed, and the reason in words when one cannot. Whether the
 * order can take a payment is the database's answer (order_open / order_state), never a guess from the order's status.
 * `stale`: the last refresh failed. `refreshing`: a read is running. `invoicesOwe`: an invoice of the order on the page still has a balance.
 */
export function orderPaymentActions(
  load: OrderPaymentsLoad, summary: OrderDepositSummary | null, more: { stale?: boolean; refreshing?: boolean; invoicesOwe?: boolean } = {},
): { take: PaymentAction; prepay: PaymentAction } {
  const both = (reason: string) => ({ take: { disabled: true, reason }, prepay: { disabled: true, reason } });
  if (load === 'loading') return both('Loading payments…');
  if (!summary) return both('Load the payments first.');
  if (more.stale) return both('The figures may be out of date. Retry the refresh first.');
  // A read is running (after a save, a refusal, a change on the page): a dialog opened now would start from old figures.
  if (more.refreshing) return both('Refreshing the figures…');
  const closed = closedLine(summary);
  if (closed) return both(closed);
  const take = { disabled: false };
  if (summary.balance_cents <= 0) return { take, prepay: { disabled: true, reason: coveredReason(summary, !!more.invoicesOwe) } };
  if (summary.free_prepay_cents <= 0) return { take, prepay: { disabled: true, reason: 'No customer prepay available' } };
  return { take, prepay: { disabled: false } };
}

/**
 * The toast after a check is taken: where the database put it, which can differ from the dialog's preview. Of the
 * check, `held_cents` is held for the order and the rest is the customer's prepay.
 */
export function takePaymentToast(orderNumber: string, result: TakeOrderPaymentResult): string {
  const { held_cents: held, extra_to_prepay_cents: extra } = result;
  const start = `Payment recorded on ${orderNumber}`;
  if (held <= 0) return extra > 0 ? `${start}: all ${formatCents(extra)} went to customer prepay` : start;
  return `${start}: ${formatCents(held)} held for this order${extra > 0 ? `, ${formatCents(extra)} to prepay` : ''}`;
}

/**
 * True when a save got no definite answer: the request may or may not have been saved. Only an error the database or
 * the API itself returned (it carries their code) is a definite "nothing was saved".
 */
export function isUncertainFailure(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return !(typeof code === 'string' && /^([0-9A-Z]{5}|PGRST\w+)$/.test(code));
}

/**
 * Whether a failed resend of a save that got no answer decides it: the RPC looked its key up (and would have replayed
 * the first answer) and then refused. Not decided: no answer again, a lost session or another API error, a refusal the
 * RPC raises before it looks the key up (sign-in, role, key), a deadlock or a timeout. The original may still have saved.
 */
export function answersPending(err: unknown): boolean {
  if (isUncertainFailure(err)) return false;
  const code = String((err as { code?: unknown }).code);
  if (/^PGRST/.test(code) || ['40P01', '40001', '57014', '42501'].includes(code)) return false;
  return !/^(AUTH_REQUIRED|ACTOR_MISMATCH|INSUFFICIENT_ROLE|NOT_AUTHORIZED|IDEMPOTENCY_)/.test(messageOf(err));
}

const messageOf = (err: unknown) => (err && typeof err === 'object' && typeof (err as { message?: unknown }).message === 'string'
  ? (err as { message: string }).message : String(err ?? ''));

/**
 * What a dialog says when the database refused a save, or the save never got an answer. `again` ends the closed-month
 * sentence ("Then take the payment again."). The retry key is kept on every one of these, so pressing the button again
 * with the same entry can never save twice.
 */
export function orderPaymentRefusal(err: unknown, again: string): string {
  const message = messageOf(err);
  // The same move or release again, with no token to confirm it with: the database's own sentence.
  const repeat = readRepeatRefusal(err);
  if (repeat) return `Nothing was saved. ${repeat.text}`;
  // Two people saving for one customer in the same instant: PostgreSQL ends one of them (40P01) with nothing written.
  if ((err as { code?: unknown } | null)?.code === '40P01' || /deadlock detected/i.test(message)) {
    return 'Someone else was saving this customer at the same moment. Nothing was saved. Try again.';
  }
  // release_order_deposit's role refusal (active admin or Office).
  if (/^INSUFFICIENT_ROLE\b/.test(message)) return 'Nothing was saved. Only an admin or Office user can release a payment from an order.';
  // check_period_open: "Date 2026-12-24 falls in closed accounting period (2026-12-01 to 2026-12-31)".
  const closed = /falls in closed accounting period \((\d{4}-\d{2})-\d{2} to/.exec(message);
  if (closed) {
    const month = parseLocalDate(`${closed[1]}-01`).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    return `${month} is closed. Nothing was saved. An admin can reopen it under Month-End. ${again}`.trim();
  }
  if (err instanceof TypeError || /failed to fetch|networkerror|load failed/i.test(message)) {
    return "Couldn't reach the server, so this may or may not have saved. Check your connection, then send it again: the same entry is sent, it is never saved twice, and you see the result.";
  }
  return sanitizeError(err);
}

/**
 * What the dialog says when a resend of a save with no answer did not decide it (answersPending false). A refusal is
 * about this resend only, so its "Nothing was saved." or "Nothing was changed." is left out: the first try may have saved.
 */
export function resendFailure(err: unknown, text: string): string {
  if (isUncertainFailure(err)) return text;
  return `This try did not go through, so what happened to the first one is still not known. ${text.replace(/Nothing was (saved|changed)\.\s*/, '').trim()}`;
}
