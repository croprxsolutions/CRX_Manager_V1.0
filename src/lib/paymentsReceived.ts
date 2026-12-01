/**
 * X3/X7: payments received and returned checks, one row each, from the database list Month-End sums
 * (get_payments_received over _payments_received_rows_20270410). Payment History reads it for its totals, count, CSV
 * and returned-check rows, so both screens count the same payments on the same days.
 */
import { supabase, assertRpcResult } from './db';
import { fetchAllRows, pageWithList } from './pagedRead';
import { exportToCSV, fmtCentsCSV } from './csvExport';
import { isDayInRange, isRangeBackwards } from './paymentDateRange';
import { formatExactCentsMinus } from './money';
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

const AMOUNTS_TOO_LARGE = 'an amount is too large to add exactly';
const wholeCents = (v: unknown) => Number.isSafeInteger(v);

/** What the screen says when its read fails: the reason when it is one a person can act on. */
export const loadFailedMessage = (err: unknown) => (err instanceof Error && err.message === AMOUNTS_TOO_LARGE
  ? `Failed to load payment history: ${AMOUNTS_TOO_LARGE}` : 'Failed to load payment history');

/** Every row, all dates: the screen filters by customer and dates, as it does its list. */
async function fetchPaymentsReceived(): Promise<ReceivedRow[]> {
  const { data, error } = await supabase.rpc('get_payments_received', {});
  if (error) throw error;
  const rows = assertRpcResult<ReceivedRow[]>(data, 'get_payments_received');
  // Cents arrive as JSON numbers: each must be a whole number a browser holds exactly. Totals are added in bigint
  // cents (receivedTotals), so no sum is ever rounded (Sol r2 HIGH 6, r3 HIGH 2, r4 HIGH 2).
  if (!rows.every((r) => wholeCents(r.cents))) throw new Error(AMOUNTS_TOO_LARGE);
  return rows;
}

/**
 * Whether the Record Payments list and the received rows (two reads) show the same payments: every counted Record
 * Payment is listed, active, on the same day, customer and amount, and every active, dated payment listed is counted.
 * Another user's payment or void between the two reads makes them differ (Sol r1 HIGH 1); the screen then reads again.
 */
function samePayments(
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
  // A Record Payment always has a payment date (validated CHECK allocation_sets_payment_has_date), so every active
  // one listed must be counted (Sol r3 MED 4: no undated payment can slip past this).
  return [...active.values()].every((s) => counted.has(s.id));
}

/** The rows for the chosen customer and dates (inclusive); none for a backwards range. */
export function receivedShown(rows: ReadonlyArray<ReceivedRow>, customerId: string, from: string | null, to: string | null): ReceivedRow[] {
  if (isRangeBackwards(from, to)) return [];
  return rows.filter((r) => (!customerId || r.customer_id === customerId) && isDayInRange(r.day, from, to));
}

export interface ReceivedTotals {
  /** Net of returned checks, as Month-End's Payments Received. Bigint: exact however large. */
  cents: bigint;
  count: number;
  returnedCount: number;
  /** Positive: what the returned checks took off. */
  returnedCents: bigint;
  prepayCount: number;
  prepayCents: bigint;
  /** The old payments table's rows (none live): counted, not in Payment History's list. */
  legacyCount: number;
}

export function receivedTotals(rows: ReadonlyArray<ReceivedRow>): ReceivedTotals {
  const t: ReceivedTotals = { cents: 0n, count: 0, returnedCount: 0, returnedCents: 0n, prepayCount: 0, prepayCents: 0n, legacyCount: 0 };
  for (const r of rows) {
    t.cents += BigInt(r.cents);
    if (r.counts) t.count += 1;
    else { t.returnedCount += 1; t.returnedCents -= BigInt(r.cents); }
    if (r.kind === 'prepay_check') { t.prepayCount += 1; t.prepayCents += BigInt(r.cents); }
    if (r.kind === 'legacy') t.legacyCount += 1;
  }
  return t;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** "11 payments, less 3 returned checks ($3,100.00)", or "11 payments" with none returned. Month-End uses the same words. */
export function receivedNote(count: number, returnedCount: number, returnedCents: number | bigint): string {
  const payments = plural(count, 'payment');
  return returnedCount ? `${payments}, less ${plural(returnedCount, 'returned check')} (${formatExactCentsMinus(BigInt(returnedCents))})` : payments;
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

/**
 * Payment History's list (Record Payments only, as Month-End counts them) and then the received rows. The second read
 * sees any return recorded during the first, so a returned check never shows as Active (Sol r2 HIGH 2). Read again
 * (up to twice) while another user's payment or void lands between the two reads.
 */
export async function readPaymentHistory() {
  for (let attempt = 1; ; attempt += 1) {
    const { data, error } = await fetchAllRows((from, to) => pageWithList(supabase
      .from('allocation_sets')
      .select(`
        id, customer_id, total_payment_cents, total_allocated_cents,
        payment_method, check_number, reference_number, payment_date,
        season, is_active, notes, created_at,
        customers!allocation_sets_customer_id_fkey ( farm_name )
      `, { count: 'exact' })
      .eq('entity_type', 'payment')
      .order('created_at', { ascending: false })
      .order('id')
      .range(from, to)));
    if (error || !data) return { data: null, rows: null, failed: error };
    if (!data.every((s) => [s.total_payment_cents, s.total_allocated_cents].every((v) => v == null || wholeCents(v)))) {
      return { data: null, rows: null, failed: new Error(AMOUNTS_TOO_LARGE) };
    }
    const { rows, failed } = await fetchPaymentsReceived()
      .then((r) => ({ rows: r, failed: null as unknown }), (err: unknown) => ({ rows: null, failed: err }));
    if (!rows) return { data: null, rows: null, failed };
    if (samePayments(data, rows)) return { data, rows, failed: null };
    if (attempt === 3) return { data: null, rows: null, failed: new Error('payment history kept changing between its two reads') };
  }
}

type ListedPayment = {
  id: string; payment_date: string | null; farm_name: string; payment_method: string | null;
  check_number: string | null; reference_number: string | null; total_payment_cents: number; total_allocated_cents: number;
};

/**
 * Payment History's CSV: the listed Record Payments, then Prepay Credits checks, old-table payments and returned checks
 * (negative). Active = counted in Payments Received, so the Active lines add up to the card.
 */
export function exportPaymentHistory(
  payments: ReadonlyArray<ListedPayment>, received: ReadonlyArray<ReceivedRow>,
  returnedOn: ReadonlyMap<string, string>, counted: ReadonlySet<string | null>,
) {
  const source = { prepay_check: 'Prepay Credits', legacy: 'Payments (old)', returned_check: 'Returned check', payment: '' };
  exportToCSV(
    [
      // Same Check # as the table: a typed reference when there is no check number. A returned check's invoice
      // payments were reversed, so nothing of it is allocated any more (as the table). A payment with no payment
      // date is listed but not counted.
      ...payments.map((p) => ({
        ...p, check_number: p.check_number || p.reference_number, source: 'Record Payments',
        total_allocated_cents: returnedOn.has(p.id) ? 0 : p.total_allocated_cents, is_active: counted.has(p.id),
      })),
      // The old payments table's method is not in the list: left blank rather than guessed.
      ...received.filter((r) => r.kind !== 'payment').map((r) => ({
        payment_date: r.day, farm_name: r.farm_name || 'Unknown', payment_method: r.kind === 'legacy' ? '' : 'check',
        // A returned check is a negative line, not a payment: Active says "Returned".
        check_number: r.reference, total_payment_cents: r.cents, total_allocated_cents: 0,
        is_active: r.kind === 'returned_check' ? 'Returned' : true, source: source[r.kind],
      })),
    ] as unknown as Record<string, unknown>[],
    [
      { key: 'source', header: 'Entered On' },
      { key: 'payment_date', header: 'Date' },
      { key: 'farm_name', header: 'Customer' },
      { key: 'payment_method', header: 'Method' },
      { key: 'check_number', header: 'Check #' },
      { key: 'total_payment_cents', header: 'Total ($)', format: fmtCentsCSV },
      { key: 'total_allocated_cents', header: 'Allocated ($)', format: fmtCentsCSV },
      { key: 'is_active', header: 'Active' },
    ],
    'payment-history',
  );
}
