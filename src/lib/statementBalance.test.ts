import { describe, it, expect } from 'vitest';
import { getStatementAccountPosition as gate, reminderCoveredByCredit, statementAging4 } from './statementBalance';
import type { DetailedStatementData } from '../types';

// Most cases here are not about aging: a payload without one gets aging that matches its open total. The aging
// gate itself (Sol round 4 MED 2) is tested against `gate` directly below.
// Likewise a payload without held_for_orders (T2.4) gets an empty list; the held gate is tested against `gate` below.
const getStatementAccountPosition = (data: DetailedStatementData, request?: Parameters<typeof gate>[1]) => {
  let d = data as Partial<DetailedStatementData> | null;
  if (d && typeof d === 'object' && d.aging === undefined) d = { ...d, aging: {
    current_cents: d.outstanding_balance_cents as number, days_30_cents: 0, days_60_cents: 0, days_90_cents: 0, over_120_cents: 0,
  } };
  if (d && typeof d === 'object' && d.held_for_orders === undefined && d.held_for_orders_cents === undefined) d = { ...d, held_for_orders: [], held_for_orders_cents: 0 };
  return gate(d as DetailedStatementData, request);
};

/**
 * getStatementAccountPosition is the fail-closed gate between a statement RPC
 * payload and a customer-facing document. A legacy payload missing the balance
 * disclosure fields must THROW rather than render a statement with a wrong or
 * absent account position — so the throw is the behavior under test, not an edge case.
 */
const base = {
  outstanding_balance_cents: 250_00,
  open_credit_cents: 50_00,
  net_account_position_cents: 200_00,
  prepay_available_cents: 0,
  amount_due_cents: 200_00,
} as unknown as DetailedStatementData;

describe('getStatementAccountPosition', () => {
  it('refuses a payload whose net account position is not gross less credit memos', () => {
    expect(() => getStatementAccountPosition({ ...base, net_account_position_cents: 199_99 } as DetailedStatementData)).toThrow();
  });

  it('returns the authoritative figures from a complete payload', () => {
    expect(getStatementAccountPosition(base)).toEqual({
      grossOpenInvoiceCents: 250_00,
      openCreditCents: 50_00,
      availablePrepayCents: 0,
      netAccountPositionCents: 200_00,
      heldForOrders: [],
      heldForOrdersCents: 0,
    });
  });

  it('passes cents through untouched — no rounding, no division', () => {
    const odd = {
      outstanding_balance_cents: 1,
      open_credit_cents: 0,
      net_account_position_cents: 1,
      prepay_available_cents: 0,
      amount_due_cents: 1,
    } as unknown as DetailedStatementData;
    expect(getStatementAccountPosition(odd)).toEqual({
      grossOpenInvoiceCents: 1,
      openCreditCents: 0,
      availablePrepayCents: 0,
      netAccountPositionCents: 1,
      heldForOrders: [],
      heldForOrdersCents: 0,
    });
  });

  it('accepts a zero balance (a paid-up customer is not a legacy payload)', () => {
    const zero = {
      outstanding_balance_cents: 0,
      open_credit_cents: 0,
      net_account_position_cents: 0,
      prepay_available_cents: 0,
      amount_due_cents: 0,
    } as unknown as DetailedStatementData;
    expect(getStatementAccountPosition(zero).netAccountPositionCents).toBe(0);
  });

  it('accepts a negative net position (customer in credit)', () => {
    const credit = {
      outstanding_balance_cents: 0,
      open_credit_cents: 75_00,
      net_account_position_cents: -75_00,
      prepay_available_cents: 0,
      amount_due_cents: -75_00,
    } as unknown as DetailedStatementData;
    expect(getStatementAccountPosition(credit).netAccountPositionCents).toBe(-75_00);
  });

  it.each([
    ['open_credit_cents missing', { outstanding_balance_cents: 1, net_account_position_cents: 1 }],
    ['net_account_position_cents missing', { outstanding_balance_cents: 1, open_credit_cents: 1 }],
    ['both missing', { outstanding_balance_cents: 1 }],
    [
      'open_credit_cents null',
      { outstanding_balance_cents: 1, open_credit_cents: null, net_account_position_cents: 1 },
    ],
    [
      'net_account_position_cents a string',
      { outstanding_balance_cents: 1, open_credit_cents: 1, net_account_position_cents: '1' },
    ],
  ])('throws when the balance disclosure is not ready: %s', (_label, payload) => {
    expect(() => getStatementAccountPosition(payload as unknown as DetailedStatementData)).toThrow(
      /balance disclosure is not ready/,
    );
  });

  it('fails closed rather than defaulting a missing figure to zero', () => {
    const legacy = {
      outstanding_balance_cents: 500_00,
    } as unknown as DetailedStatementData;
    // The dangerous alternative would be returning netAccountPositionCents: 0
    // on a customer who owes $500.
    expect(() => getStatementAccountPosition(legacy)).toThrow();
  });
});

/**
 * #3629: a customer's available prepayment is netted off the amount due, the
 * same way unapplied credit memos are. The database sends it (prepay_available_cents)
 * together with the amount due after credits and prepayment (amount_due_cents).
 * Example: $100.01 owed, no memos, $25.02 prepay -> $74.99 due.
 */
describe('getStatementAccountPosition with available prepayment (#3629)', () => {
  const withPrepay = {
    outstanding_balance_cents: 100_01,
    open_credit_cents: 0,
    net_account_position_cents: 100_01,
    prepay_available_cents: 25_02,
    amount_due_cents: 74_99,
  } as unknown as DetailedStatementData;

  it('returns the available prepayment and the amount due after it', () => {
    expect(getStatementAccountPosition(withPrepay)).toMatchObject({
      grossOpenInvoiceCents: 100_01,
      openCreditCents: 0,
      availablePrepayCents: 25_02,
      netAccountPositionCents: 74_99,
    });
  });

  it('nets credit memo and prepayment together without subtracting either twice', () => {
    const both = {
      outstanding_balance_cents: 100_00,
      open_credit_cents: 25_00,
      net_account_position_cents: 75_00,
      prepay_available_cents: 10_00,
      amount_due_cents: 65_00,
    } as unknown as DetailedStatementData;
    expect(getStatementAccountPosition(both)).toMatchObject({
      openCreditCents: 25_00,
      availablePrepayCents: 10_00,
      netAccountPositionCents: 65_00,
    });
  });

  it('lets prepayment larger than the invoices go negative (a credit balance)', () => {
    const over = {
      outstanding_balance_cents: 100_00,
      open_credit_cents: 0,
      net_account_position_cents: 100_00,
      prepay_available_cents: 150_00,
      amount_due_cents: -50_00,
    } as unknown as DetailedStatementData;
    expect(getStatementAccountPosition(over).netAccountPositionCents).toBe(-50_00);
  });

  it('leaves a customer with no prepayment exactly as before', () => {
    const none = {
      outstanding_balance_cents: 250_00,
      open_credit_cents: 50_00,
      net_account_position_cents: 200_00,
      prepay_available_cents: 0,
      amount_due_cents: 200_00,
    } as unknown as DetailedStatementData;
    expect(getStatementAccountPosition(none)).toMatchObject({
      availablePrepayCents: 0,
      netAccountPositionCents: 200_00,
    });
  });

  it.each([
    ['prepay_available_cents missing', { amount_due_cents: 74_99 }],
    ['amount_due_cents missing', { prepay_available_cents: 25_02 }],
    ['prepay_available_cents null (never read as zero)', { prepay_available_cents: null, amount_due_cents: 100_01 }],
    ['prepay_available_cents a string', { prepay_available_cents: '2502', amount_due_cents: 74_99 }],
    ['both missing (database not yet updated)', {}],
  ])('throws when the prepayment disclosure is not ready: %s', (_label, extra) => {
    const payload = {
      outstanding_balance_cents: 100_01,
      open_credit_cents: 0,
      net_account_position_cents: 100_01,
      ...extra,
    } as unknown as DetailedStatementData;
    expect(() => getStatementAccountPosition(payload)).toThrow(/balance disclosure is not ready/);
  });

  it('throws when the figures do not add up (gross - credits - prepayment must equal amount due)', () => {
    const broken = {
      ...withPrepay,
      amount_due_cents: 100_01, // prepayment not netted
    } as unknown as DetailedStatementData;
    expect(() => getStatementAccountPosition(broken)).toThrow(/balance disclosure is not ready/);
  });
});

/** T2.1: every invoice's printed rows must take its total to its balance, or the statement is not printed. */
describe('getStatementAccountPosition at ~9e15 cents (exact figures)', () => {
  const max = Number.MAX_SAFE_INTEGER; // 9,007,199,254,740,991
  const at = (gross: number, credits: number, prepay: number, net: number, due: number) => ({
    ...base, outstanding_balance_cents: gross, open_credit_cents: credits, prepay_available_cents: prepay,
    net_account_position_cents: net, amount_due_cents: due, transactions: [],
  }) as unknown as DetailedStatementData;

  it('accepts figures that add up exactly at the largest safe amounts', () => {
    expect(getStatementAccountPosition(at(max, max - 3, 1, 3, 2)).netAccountPositionCents).toBe(2);
    expect(getStatementAccountPosition(at(max, 0, max - 1, max, 1)).netAccountPositionCents).toBe(1);
    expect(getStatementAccountPosition(at(-max, 0, 0, -max, -max)).netAccountPositionCents).toBe(-max);
  });

  it.each([
    ['amount due one cent off', at(max, max - 3, 1, 3, 1)],
    ['net position one cent off', at(max, max - 3, 1, 2, 2)],
    ['a true result below the safe range (gross -max less a cent of credit)', at(-max, 1, 0, -max - 1, -max - 1)],
    ['prepayment taking the amount due below the safe range', at(-max, 0, 1, -max, -max - 1)],
  ])('refuses %s', (_label, data) => {
    expect(() => getStatementAccountPosition(data)).toThrow(/balance disclosure is not ready/);
  });
});

describe('getStatementAccountPosition activity rows (T2.1)', () => {
  const tx = (total: number, balance: number, amounts: unknown[] | undefined) => ({
    invoice_number: 'INV-1',
    total_amount_cents: total,
    balance_cents: balance,
    activity: amounts?.map((amount_cents) => ({
      kind: 'payment', date: '2026-07-15', reference: null, description: 'Payment received: Check #1', amount_cents, is_summary: false,
    })),
  });
  const payload = (...transactions: unknown[]) => ({ ...base, transactions }) as unknown as DetailedStatementData;

  it('accepts invoices whose total plus activity equals the balance', () => {
    expect(() => getStatementAccountPosition(payload(tx(369_136, 69_136, [-300_000]), tx(500, 500, [])))).not.toThrow();
  });

  it('accepts a positive (returned check) row', () => {
    expect(() => getStatementAccountPosition(payload(tx(10_000, 10_000, [-10_000, 10_000])))).not.toThrow();
  });

  it('sums the activity exactly at the largest safe amounts (Sol 6)', () => {
    const max = Number.MAX_SAFE_INTEGER; // 9,007,199,254,740,991
    expect(() => getStatementAccountPosition(payload(tx(max, max - 2, [-max, -2, max])))).not.toThrow();
    expect(() => getStatementAccountPosition(payload(tx(max, max - 1, [-max, -2, max])))).toThrow(/balance disclosure is not ready/);
  });

  it.each([
    ['one cent short', tx(369_136, 69_136, [-299_999])],
    ['activity missing (database not yet updated)', tx(10_000, 10_000, undefined)],
    ['an amount that is not whole cents', tx(10_000, 9_999.5, [-0.5])],
  ])('throws the not-ready message when an invoice does not add up: %s', (_label, bad) => {
    expect(() => getStatementAccountPosition(payload(tx(500, 500, []), bad))).toThrow(/balance disclosure is not ready/);
  });
});

describe('getStatementAccountPosition own-share figures (Sol round 2, own share only from round 3)', () => {
  const tx = (extra: Record<string, unknown>) => ({
    invoice_number: 'INV-1', total_amount_cents: 500, balance_cents: 500, activity: [], finance_charge_cents: 0, shares: [], ...extra,
  });
  const payload = (t: unknown) => ({ ...base, transactions: [t] }) as unknown as DetailedStatementData;
  const share = (amount_cents: unknown) => ({ customer_id: 'c', customer_name: 'ZZ (fake)', amount_cents, price_per_acre_cents: null });

  it('accepts a whole-cent own share and no share at all', () => {
    expect(() => getStatementAccountPosition(payload(tx({ shares: [share(500)] })))).not.toThrow();
    expect(() => getStatementAccountPosition(payload(tx({ shares: [] })))).not.toThrow();
  });

  it.each([
    ['a share amount in fractional cents', tx({ shares: [share(500.5)] })],
    ['a share amount beyond the safe range', tx({ shares: [share(Number.MAX_SAFE_INTEGER + 2)] })],
    ['a share amount as text', tx({ shares: [share('500')] })],
    ['a share price per acre in fractional cents', tx({ shares: [{ ...share(500), price_per_acre_cents: 2.5 }] })],
    ['a fractional finance charge', tx({ finance_charge_cents: 1.5 })],
  ])('refuses %s', (_label, bad) => {
    expect(() => getStatementAccountPosition(payload(bad))).toThrow(/balance disclosure is not ready/);
  });
});

describe('statementAging4 (the stub\'s four buckets)', () => {
  it('folds 90-119 and 120+ into 90+ and totals the five buckets', () => {
    expect(statementAging4({
      current_cents: 207190, days_30_cents: 430395, days_60_cents: 227865, days_90_cents: 500000, over_120_cents: 312811,
    })).toEqual({ d0_29: 207190, d30_59: 430395, d60_89: 227865, d90_plus: 812811, total: 1678261 });
  });
});

describe('reminderCoveredByCredit (dunning hold, D1=B)', () => {
  it('holds when credit memos plus prepayment cover the overdue total', () => {
    expect(reminderCoveredByCredit(10_000, 4_000, 6_000)).toBe(true);
    expect(reminderCoveredByCredit(10_000, 0, 12_000)).toBe(true);
    expect(reminderCoveredByCredit(10_000, 12_000, 0)).toBe(true);
  });
  it('still reminds on partial cover, and when nothing is overdue', () => {
    expect(reminderCoveredByCredit(10_000, 4_000, 5_999)).toBe(false);
    expect(reminderCoveredByCredit(10_000, 0, 0)).toBe(false);
    expect(reminderCoveredByCredit(0, 5_000, 5_000)).toBe(false);
  });
});

describe('getStatementAccountPosition aging buckets (Sol round 4 MED 2)', () => {
  const aging = (c: unknown, d30: unknown = 0, d60: unknown = 0, d90: unknown = 0, d120: unknown = 0) => ({
    current_cents: c, days_30_cents: d30, days_60_cents: d60, days_90_cents: d90, over_120_cents: d120,
  });
  // A complete payload otherwise (T2.4's held keys too), so only the aging is under test.
  const at = (a: unknown) => ({ ...base, held_for_orders: [], held_for_orders_cents: 0, aging: a }) as unknown as DetailedStatementData;
  const max = Number.MAX_SAFE_INTEGER;

  it('accepts buckets that add up exactly to the open-invoice total, at the largest safe amounts too', () => {
    expect(() => gate(at(aging(100_00, 50_00, 50_00, 25_00, 25_00)))).not.toThrow();
    const big = { ...base, held_for_orders: [], held_for_orders_cents: 0, outstanding_balance_cents: max, open_credit_cents: 0, net_account_position_cents: max, amount_due_cents: max };
    expect(() => gate({ ...big, aging: aging(max - 3, 1, 1, 1, 0) } as unknown as DetailedStatementData)).not.toThrow();
    expect(() => gate({ ...big, aging: aging(max - 3, 1, 1, 1, 1) } as unknown as DetailedStatementData)).toThrow(/balance disclosure is not ready/);
  });

  it.each([
    ['buckets that sum to more than the open total', aging(250_00, 1)],
    ['buckets that sum to less', aging(249_99)],
    ['no open invoices but $100.00 aged', aging(100_00)],
    ['a missing bucket', { current_cents: 250_00, days_30_cents: 0, days_60_cents: 0, days_90_cents: 0 }],
    ['a fractional bucket', aging(249_99.5, 0.5)],
    ['a bucket as text', aging('250_00')],
    ['no aging at all', undefined],
  ])('refuses %s', (label, a) => {
    const data = label.startsWith('no open') ? { ...at(a), outstanding_balance_cents: 0, open_credit_cents: 0, net_account_position_cents: 0, amount_due_cents: 0 } : at(a);
    expect(() => gate(data as DetailedStatementData)).toThrow(/balance disclosure is not ready/);
  });
});

/**
 * T2.4 (rule D14): money held for an order is never netted from what the customer owes. The database sends each
 * held order (held_for_orders) and their sum; prepay_available_cents is the free prepayment only, so the invariant
 * stays gross - credits - free prepayment = due. Example: $1,000.00 owed, a $5,000.00 check on a $4,800.00 order:
 * $200.00 free, $800.00 due, $4,800.00 held (not subtracted).
 */
describe('getStatementAccountPosition with prepayment held for orders (T2.4)', () => {
  const aging = { current_cents: 1_000_00, days_30_cents: 0, days_60_cents: 0, days_90_cents: 0, over_120_cents: 0 };
  const held = {
    outstanding_balance_cents: 1_000_00,
    open_credit_cents: 0,
    net_account_position_cents: 1_000_00,
    prepay_available_cents: 200_00,
    amount_due_cents: 800_00,
    held_for_orders: [{ order_number: 'ORD-ZZ-1', held_cents: 4_800_00 }],
    held_for_orders_cents: 4_800_00,
    aging,
    transactions: [],
  } as unknown as DetailedStatementData;

  it('returns the held rows and their sum; the amount due nets only the free prepayment', () => {
    expect(gate(held)).toEqual({
      grossOpenInvoiceCents: 1_000_00,
      openCreditCents: 0,
      availablePrepayCents: 200_00,
      netAccountPositionCents: 800_00,
      heldForOrders: [{ orderNumber: 'ORD-ZZ-1', heldCents: 4_800_00 }],
      heldForOrdersCents: 4_800_00,
    });
  });

  it('keeps many rows in the order sent', () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({ order_number: `ORD-ZZ-${String(i + 1).padStart(2, '0')}`, held_cents: 100_00 + i }));
    const total = rows.reduce((s, r) => s + r.held_cents, 0);
    const out = gate({ ...held, held_for_orders: rows, held_for_orders_cents: total } as DetailedStatementData);
    expect(out.heldForOrders.map((r) => r.orderNumber)).toEqual(rows.map((r) => r.order_number));
    expect(out.heldForOrdersCents).toBe(total);
  });

  it('a customer with no deposits: an empty list and 0', () => {
    expect(gate({ ...held, prepay_available_cents: 0, amount_due_cents: 1_000_00, held_for_orders: [], held_for_orders_cents: 0 } as DetailedStatementData))
      .toMatchObject({ heldForOrders: [], heldForOrdersCents: 0, netAccountPositionCents: 1_000_00 });
  });

  it('refuses when the held deposit was subtracted from the amount due (gross - credits - free must equal due)', () => {
    expect(() => gate({ ...held, amount_due_cents: -4_000_00 } as DetailedStatementData)).toThrow(/balance disclosure is not ready/);
  });

  it.each([
    ['the sum does not match the rows', { held_for_orders_cents: 4_799_99 }],
    ['a row holds nothing', { held_for_orders: [{ order_number: 'ORD-ZZ-1', held_cents: 0 }, { order_number: 'ORD-ZZ-2', held_cents: 4_800_00 }] }],
    ['a row is negative', { held_for_orders: [{ order_number: 'ORD-ZZ-1', held_cents: -1 }, { order_number: 'ORD-ZZ-2', held_cents: 4_800_01 }] }],
    ['a row amount is not whole cents', { held_for_orders: [{ order_number: 'ORD-ZZ-1', held_cents: 4_800.5 }], held_for_orders_cents: 4_800.5 }],
    ['a row has no order number', { held_for_orders: [{ order_number: null, held_cents: 4_800_00 }] }],
    ['the rows are missing (database not yet updated)', { held_for_orders: undefined }],
    ['the sum is missing', { held_for_orders_cents: undefined }],
    ['the rows are not a list', { held_for_orders: { order_number: 'ORD-ZZ-1', held_cents: 4_800_00 } }],
    ['both missing (database not yet updated)', { held_for_orders: undefined, held_for_orders_cents: undefined }],
    ['the free prepayment is negative', { prepay_available_cents: -1, amount_due_cents: 1_000_01 }],
  ])('refuses: %s', (_label, extra) => {
    expect(() => gate({ ...held, ...extra } as unknown as DetailedStatementData)).toThrow(/balance disclosure is not ready/);
  });
});
