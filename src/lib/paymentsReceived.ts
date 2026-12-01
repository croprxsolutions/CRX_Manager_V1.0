/**
 * X3/X7: payments received and returned checks, one row each, from the database list Month-End sums
 * (get_payments_received over _payments_received_rows_20270410). Payment History reads it for its totals, count, CSV
 * and returned-check rows, so both screens count the same payments on the same days.
 */
import { supabase, assertRpcResult } from './db';
import { isDayInRange, isRangeBackwards } from './paymentDateRange';
import { formatCentsMinus } from './money';
import { parseLocalDate } from './dateUtils';

export interface ReceivedRow {
  /** payment: Record Payments; prepay_check: Prepay Credits > New Check; legacy: the old payments table. */
  kind: 'payment' | 'prepay_check' | 'legacy' | 'returned_check';
  /** The day it counts on: payment date, the Chicago day a Prepay Credits check was entered, or the day a return was recorded. */
  day: string;
  customer_id: string;
  farm_name: string | null;
  reference: string | null;
  /** Signed whole cents: a returned check is negative. */
  cents: number;
  /** A payment (true) or a returned check (false: it is not a payment). */
  counts: boolean;
  /** The Record Payment (allocation set), for a payment or its return. */
  payment_id: string | null;
  /** The Prepay Credits check credit a return took back. */
  credit_id: string | null;
  /** The day the returned check was paid or entered. */
  paid_on: string | null;
  /** The bank's return date (text only; the return counts on `day`). */
  bank_returned_on: string | null;
}

/** Every row, all dates: the screen filters by customer and dates, as it does its list. */
export async function fetchPaymentsReceived(): Promise<ReceivedRow[]> {
  const { data, error } = await supabase.rpc('get_payments_received', {});
  if (error) throw error;
  const rows = assertRpcResult<ReceivedRow[]>(data, 'get_payments_received');
  // Cents arrive as JSON numbers: refuse any a browser number cannot hold exactly (Sol r2 HIGH 6).
  let total = 0;
  for (const r of rows) {
    total += r.cents;
    if (!Number.isSafeInteger(r.cents) || !Number.isSafeInteger(total)) throw new Error('get_payments_received: an amount is too large to add exactly');
  }
  return rows;
}

/**
 * Whether the Record Payments list and the received rows (two reads) show the same payments: every counted Record
 * Payment is listed, active, on the same day, customer and amount, and every active, dated payment listed is counted.
 * Another user's payment or void between the two reads makes them differ (Sol r1 HIGH 1); the screen then reads again.
 */
export function samePayments(
  list: ReadonlyArray<{
    id: string; customer_id: string | null; is_active: boolean; payment_date: string | null;
    total_payment_cents: number | null; total_allocated_cents: number | null;
  }>,
  rows: ReadonlyArray<ReceivedRow>,
): boolean {
  const active = new Map(list.filter((s) => s.is_active).map((s) => [s.id, s]));
  const counted = new Set<string | null>();
  for (const r of rows.filter((x) => x.kind === 'payment')) {
    const s = r.payment_id ? active.get(r.payment_id) : undefined;
    if (!s || s.payment_date !== r.day || s.customer_id !== r.customer_id
      || (s.total_payment_cents ?? s.total_allocated_cents ?? 0) !== r.cents) return false;
    counted.add(r.payment_id);
  }
  return [...active.values()].every((s) => !s.payment_date || counted.has(s.id));
}

/** The rows for the chosen customer and dates (inclusive); none for a backwards range. */
export function receivedShown(rows: ReadonlyArray<ReceivedRow>, customerId: string, from: string | null, to: string | null): ReceivedRow[] {
  if (isRangeBackwards(from, to)) return [];
  return rows.filter((r) => (!customerId || r.customer_id === customerId) && isDayInRange(r.day, from, to));
}

export interface ReceivedTotals {
  /** Net of returned checks, as Month-End's Payments Received. */
  cents: number;
  count: number;
  returnedCount: number;
  /** Positive: what the returned checks took off. */
  returnedCents: number;
  prepayCount: number;
  prepayCents: number;
  /** The old payments table's rows (none live): counted, not in Payment History's list. */
  legacyCount: number;
}

export function receivedTotals(rows: ReadonlyArray<ReceivedRow>): ReceivedTotals {
  const t: ReceivedTotals = { cents: 0, count: 0, returnedCount: 0, returnedCents: 0, prepayCount: 0, prepayCents: 0, legacyCount: 0 };
  for (const r of rows) {
    t.cents += r.cents;
    if (r.counts) t.count += 1;
    else { t.returnedCount += 1; t.returnedCents -= r.cents; }
    if (r.kind === 'prepay_check') { t.prepayCount += 1; t.prepayCents += r.cents; }
    if (r.kind === 'legacy') t.legacyCount += 1;
  }
  return t;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** "11 payments, less 3 returned checks ($3,100.00)", or "11 payments" with none returned. Month-End uses the same words. */
export function receivedNote(count: number, returnedCount: number, returnedCents: number): string {
  const payments = plural(count, 'payment');
  return returnedCount ? `${payments}, less ${plural(returnedCount, 'returned check')} (${formatCentsMinus(returnedCents)})` : payments;
}

const longDay = (ymd: string) => parseLocalDate(ymd).toLocaleDateString();
const slashDay = (ymd: string) => parseLocalDate(ymd).toLocaleDateString('en-US', { month: 'numeric', day: 'numeric' });
const monthOf = (ymd: string) => parseLocalDate(ymd).toLocaleDateString('en-US', { month: 'long' });

/**
 * Payment History's grey line under the customer: a return row says when the check was paid and when the bank
 * returned it; a returned check's paid row says it still counts that day and where it comes off.
 */
export function paymentRowNote(returnOf: ReceivedRow | undefined, paymentDate: string | null, returnedOn: string | undefined): string | null {
  if (returnOf) {
    const paid = returnOf.paid_on
      ? (returnOf.credit_id ? `Prepay Credits check · entered ${longDay(returnOf.paid_on)}` : `Paid ${longDay(returnOf.paid_on)}`)
      : 'Returned check';
    return returnOf.bank_returned_on ? `${paid} · bank returned ${longDay(returnOf.bank_returned_on)}` : paid;
  }
  if (!returnedOn || !paymentDate) return null;
  if (paymentDate.slice(0, 7) === returnedOn.slice(0, 7)) {
    return `Counted ${slashDay(paymentDate)} · taken off ${slashDay(returnedOn)} (Returned check row)`;
  }
  // Across a year, each month says its year.
  const month = (ymd: string) => (paymentDate.slice(0, 4) === returnedOn.slice(0, 4) ? monthOf(ymd) : `${monthOf(ymd)} ${ymd.slice(0, 4)}`);
  return `Counted in ${month(paymentDate)} · taken off ${slashDay(returnedOn)} (Returned check row in ${month(returnedOn)})`;
}
