import type { DetailedStatementData } from '../types';

const NOT_READY =
  'Statement generation is temporarily unavailable because the database balance disclosure is not ready.';

const isCents = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value);

/** T2.1: an invoice's activity rows take its total to its balance exactly; anything else is not printed. */
const activityAddsUp = (tx: DetailedStatementData['transactions'][number]) =>
  isCents(tx.total_amount_cents) &&
  isCents(tx.balance_cents) &&
  Array.isArray(tx.activity) &&
  tx.activity.every((row) => isCents(row?.amount_cents)) &&
  // Summed exactly: each amount is a safe integer, but a running JS-number sum of large ones can round.
  BigInt(tx.total_amount_cents) + tx.activity.reduce((sum, row) => sum + BigInt(row.amount_cents), 0n) === BigInt(tx.balance_cents);

const centsOrNull = (value: unknown) => value == null || isCents(value);

/** Every money figure the PDF prints from a row's own share and finance charge is whole safe cents. Nothing is
 *  summed from them. */
const splitFiguresAreCents = (tx: DetailedStatementData['transactions'][number]) =>
  (tx.shares ?? []).every((s) => centsOrNull(s?.amount_cents) && centsOrNull(s?.price_per_acre_cents)) &&
  centsOrNull(tx.finance_charge_cents);

/** The stub prints "Total open" twice (totals box and aging), so the five aging buckets must be whole cents that
 *  add up, exactly, to the open-invoice total (Sol round 4 MED 2). */
const agingAddsUp = (data: DetailedStatementData) => {
  const a = data.aging;
  const buckets = a ? [a.current_cents, a.days_30_cents, a.days_60_cents, a.days_90_cents, a.over_120_cents] : [];
  return buckets.length === 5 && buckets.every(isCents) &&
    buckets.reduce((sum, c) => sum + BigInt(c), 0n) === BigInt(data.outstanding_balance_cents);
};

/** T2.4: each held order is a named order with whole positive cents, and the sum is exactly their total. Held money is
 *  printed, never netted: prepay_available_cents is already the free figure. */
const heldAddsUp = (data: DetailedStatementData) =>
  Array.isArray(data.held_for_orders) &&
  isCents(data.held_for_orders_cents) &&
  data.held_for_orders.every((r) => typeof r?.order_number === 'string' && r.order_number !== '' && isCents(r.held_cents) && r.held_cents > 0) &&
  data.held_for_orders.reduce((sum, r) => sum + BigInt(r.held_cents), 0n) === BigInt(data.held_for_orders_cents);

/** What the screen asked for; a payload for anything else is refused (never printed). */
export type StatementRequest = { customerId: string; asOfDate: string; mode: 'summary' | 'detailed' };

/** The payload is for the customer, date and mode the screen asked for (no request: nothing to match). */
const matchesRequest = (data: DetailedStatementData, request?: StatementRequest) =>
  !request || (data.customer?.id === request.customerId && data.as_of_date === request.asOfDate && data.mode === request.mode);

/**
 * The ONE place statement balance figures are read. It returns the account-position figures and
 * rejects legacy or inconsistent RPC payloads before a customer-facing document can be generated.
 * `netAccountPositionCents` carries the payload's `amount_due_cents` (after credit memos and FREE prepayment; money held
 * for an order is returned in `heldForOrders` to print, never subtracted, T2.4);
 * the payload's own `net_account_position_cents` (credit memos only) must still equal gross - credits.
 * A missing figure is never treated as zero, and every invoice's activity rows must take its total to its balance.
 */
export function getStatementAccountPosition(data: DetailedStatementData, request?: StatementRequest) {
  const gross = data.outstanding_balance_cents;
  const credits = data.open_credit_cents;
  const prepay = data.prepay_available_cents;
  const due = data.amount_due_cents;
  if (
    !isCents(gross) ||
    !isCents(credits) ||
    !isCents(prepay) ||
    !isCents(due) ||
    !isCents(data.net_account_position_cents) ||
    credits < 0 ||
    prepay < 0 ||
    // Exact integer arithmetic (every figure is already checked as a safe integer above, so BigInt cannot throw).
    BigInt(gross) - BigInt(credits) - BigInt(prepay) !== BigInt(due) ||
    BigInt(data.net_account_position_cents) !== BigInt(gross) - BigInt(credits) ||
    !(data.transactions ?? []).every(activityAddsUp) ||
    !(data.transactions ?? []).every(splitFiguresAreCents) ||
    !agingAddsUp(data) ||
    !heldAddsUp(data) ||
    !matchesRequest(data, request)
  ) {
    throw new Error(NOT_READY);
  }

  return {
    grossOpenInvoiceCents: gross,
    openCreditCents: credits,
    availablePrepayCents: prepay,
    netAccountPositionCents: due,
    heldForOrders: data.held_for_orders.map((r) => ({ orderNumber: r.order_number, heldCents: r.held_cents })),
    heldForOrdersCents: data.held_for_orders_cents,
  };
}

/** The stub's four aging buckets from the payload's five: 90-119 and 120+ print together as 90+. */
export function statementAging4(aging: DetailedStatementData['aging']) {
  const d90_plus = aging.days_90_cents + aging.over_120_cents;
  return {
    d0_29: aging.current_cents,
    d30_59: aging.days_30_cents,
    d60_89: aging.days_60_cents,
    d90_plus,
    total: aging.current_cents + aging.days_30_cents + aging.days_60_cents + d90_plus,
  };
}

/**
 * Overdue-reminder hold (Mason 2026-07-11 for credit memos; prepayment added 2026-12-13): skip a customer whose
 * unapplied credit memos plus FREE prepayment (not held for an order, T2.4) cover the whole overdue total. Partial cover still reminds.
 */
export function reminderCoveredByCredit(overdueCents: number, creditCents: number, prepayCents: number): boolean {
  return overdueCents > 0 && creditCents + prepayCents >= overdueCents;
}
