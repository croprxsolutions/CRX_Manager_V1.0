import { describe, expect, it, vi } from 'vitest';
import type { OrderDepositEntry, OrderDepositSummary } from '../types';
const rpc = vi.hoisted(() => vi.fn());
vi.mock('./db', async () => ({ ...(await vi.importActual<typeof import('./db')>('./db')), supabase: { rpc } }));

import {
  answersPending, closedLine, depositRows, heldLine, isUncertainFailure, loadOrderDepositsHeld, movePrepayToOrder, orderPaymentActions, orderPaymentRefusal, readPositiveAmount, resendFailure,
  readRepeatRefusal, releaseOrderDeposit, takePaymentToast,
} from './orderDeposits';
import { PAGE_RETURNED_NO_LIST } from './pagedRead';

const entry = (over: Partial<OrderDepositEntry>): OrderDepositEntry => ({
  date: '2026-12-24', kind: 'hold', reason: 'check_taken', amount_cents: 470159, reference: '1001', note: null,
  prepay_credit_id: 'credit-1001', source_kind: null, payment_method: null, credit_amount_cents: null, still_held_cents: null, ...over,
});
const summary = (over: Partial<OrderDepositSummary> = {}): OrderDepositSummary => ({
  order_id: 'o1', order_number: 'ORD-2231', order_total_cents: 470159, order_state: 'open', order_open: true,
  held_cents: 0, paid_other_cents: 0,
  balance_cents: 470159, free_prepay_cents: 125000, entries: [], ...over,
});

describe('depositRows', () => {
  it('lists newest first, with a sign on money in and out and the held amount after each line', () => {
    const rows = depositRows([
      entry({}),
      entry({ date: '2027-01-06', kind: 'release', reason: 'staff_released', amount_cents: 282095, note: 'to apply to INV-3051' }),
    ]);
    expect(rows.map((r) => [r.label, r.reference, r.amount, r.heldAfterCents])).toEqual([
      ['Released to customer prepay', 'By staff · to apply to INV-3051', '\u2212$2,820.95', 188064],
      ['Check taken', 'Check 1001', '+$4,701.59', 470159],
    ]);
  });

  it('says "No longer held" when the money left, and "Released to customer prepay" when it went back to prepay', () => {
    const out = (reason: OrderDepositEntry['reason'], note: string | null = null) =>
      depositRows([entry({ reference: '1014' }), entry({ kind: 'release', reason, amount_cents: 100, reference: '1014', note })])[0];
    expect([out('check_returned').label, out('check_returned').reference]).toEqual(['No longer held', 'Check 1014 returned']);
    expect([out('payment_voided').label, out('payment_voided').reference]).toEqual(['No longer held', 'Payment voided']);
    expect(out('staff_released', 'Taken on the wrong order').reference).toBe('By staff · Taken on the wrong order');
    expect(out('payment_voided').amount).toBe('\u2212$1.00');
    expect(out('payment_voided').heldAfterCents).toBe(470059);
  });

  it('shows prepay moved onto the order as no new money', () => {
    const [row] = depositRows([entry({ reason: 'prepay_moved', amount_cents: 125000, reference: null })]);
    expect([row.label, row.reference, row.amount]).toEqual(['Moved from customer prepay', 'No new money', '+$1,250.00']);
  });

});

describe('depositRows: what can be released, and the note on a hold line', () => {
  it('offers a release only on a hold line with money still held, with the figures the dialog shows', () => {
    const rows = depositRows([
      entry({ source_kind: 'check', payment_method: 'check', credit_amount_cents: 470159, still_held_cents: 188064 }),
      entry({ date: '2027-01-07', kind: 'release', reason: 'staff_released', amount_cents: 100, note: 'wrong order' }),
    ]);
    expect(rows.map((r) => r.release)).toEqual([
      null,
      { creditId: 'credit-1001', from: 'Check 1001', date: '2026-12-24', isCheck: true, creditAmountCents: 470159, stillHeldCents: 188064 },
    ]);
  });

  it('a credit with two hold lines is released once, on the line that carries what is still held', () => {
    const rows = depositRows([
      entry({ amount_cents: 100000, credit_amount_cents: 470159, still_held_cents: 0 }),
      entry({ date: '2026-12-26', amount_cents: 50000, credit_amount_cents: 470159, still_held_cents: 150000 }),
    ]);
    expect(rows.map((r) => r.release?.stillHeldCents ?? null)).toEqual([150000, null]);
  });

  it('names the source from source_kind: prepay with a reference is never called a check', () => {
    const [ach] = depositRows([entry({ reason: 'prepay_moved', source_kind: 'prepay', payment_method: 'ach', reference: 'ACH-778', credit_amount_cents: 125000, still_held_cents: 125000 })]);
    expect(ach.release).toMatchObject({ from: 'Customer prepay (ACH, ref. ACH-778)', isCheck: false });
    expect([ach.label, ach.reference]).toEqual(['Moved from customer prepay', 'No new money (ACH, ref. ACH-778)']);
    // A line written before the source was recorded falls back on why it was held.
    const [old] = depositRows([entry({ reason: 'prepay_moved', source_kind: null, reference: '1001', still_held_cents: 100 })]);
    expect(old.release).toMatchObject({ from: 'Customer prepay (ref. 1001)', isCheck: false });
    const [check] = depositRows([entry({ source_kind: null, still_held_cents: 100 })]);
    expect(check.release).toMatchObject({ from: 'Check 1001', isCheck: true });
  });

  it('two credits moved in on one day are told apart by how each was paid, on the line and in the Release window', () => {
    const moved = { reason: 'prepay_moved' as const, source_kind: 'prepay' as const, amount_cents: 50000, credit_amount_cents: 50000, still_held_cents: 50000 };
    const rows = depositRows([
      entry({ ...moved, prepay_credit_id: 'k1', payment_method: 'check', reference: '1042' }),
      entry({ ...moved, prepay_credit_id: 'k2', payment_method: 'wire_transfer', reference: null }),
    ]);
    expect(rows.map((r) => [r.release?.creditId, r.release?.from, r.reference])).toEqual([
      ['k2', 'Customer prepay (wire transfer)', 'No new money (wire transfer)'],
      ['k1', 'Customer prepay (check 1042)', 'No new money (check 1042)'],
    ]);
  });

  it('leaves the original amount out when the line does not carry it', () => {
    const [row] = depositRows([entry({ source_kind: 'check', credit_amount_cents: null, still_held_cents: 100 })]);
    expect(row.release?.creditAmountCents).toBeNull();
  });

  it("shows a hold line's note after its reference", () => {
    const [check] = depositRows([entry({ source_kind: 'check', note: 'handed over at the counter' })]);
    expect(check.reference).toBe('Check 1001 · handed over at the counter');
    const [moved] = depositRows([entry({ reason: 'prepay_moved', source_kind: 'prepay', reference: null, note: 'for the spring order' })]);
    expect(moved.reference).toBe('No new money · for the spring order');
  });
});

describe('orderPaymentActions', () => {
  it('offers both on an open order with a balance and free prepay', () => {
    expect(orderPaymentActions('ready', summary())).toEqual({ take: { disabled: false }, prepay: { disabled: false } });
  });
  it('turns both off while the figures are being read again (a summary is fresh only while no read is running)', () => {
    expect(orderPaymentActions('ready', summary(), { refreshing: true })).toEqual({
      take: { disabled: true, reason: 'Refreshing the figures…' }, prepay: { disabled: true, reason: 'Refreshing the figures…' },
    });
  });
  it('turns Use customer prepay off, with the reason, at $0.00 free', () => {
    expect(orderPaymentActions('ready', summary({ free_prepay_cents: 0 })).prepay).toEqual({ disabled: true, reason: 'No customer prepay available' });
  });
  it('never says "Paid in full" when only the products are covered', () => {
    // Held money pays nothing until it is released and applied: never call the products paid by it.
    const held = summary({ balance_cents: 0, held_cents: 470159 });
    expect(orderPaymentActions('ready', held).take.disabled).toBe(false);
    const heldWords = "This order can't hold more. To pay an invoice with held money, release it to customer prepay, then apply it.";
    expect(orderPaymentActions('ready', held).prepay).toEqual({ disabled: true, reason: heldWords });
    expect(orderPaymentActions('ready', held, { invoicesOwe: true }).prepay.reason).toBe(heldWords);
    // Paid on its invoices, nothing held: the products are covered; what an invoice still owes is freight, tax or another charge.
    const paid = summary({ balance_cents: 0, paid_other_cents: 470159 });
    expect(orderPaymentActions('ready', paid).prepay.reason).toBe("This order can't hold more.");
    expect(orderPaymentActions('ready', paid, { invoicesOwe: true }).prepay.reason)
      .toBe("This order can't hold more. Freight, tax or other charges are paid on the invoice.");
  });
  it('turns both off with the reason while loading and after a failed load', () => {
    expect(orderPaymentActions('loading', null).take).toEqual({ disabled: true, reason: 'Loading payments…' });
    expect(orderPaymentActions('failed', null).prepay).toEqual({ disabled: true, reason: 'Load the payments first.' });
  });
  it("follows the summary's order_open and order_state, not the order status or a release line", () => {
    const off = (order_state: OrderDepositSummary['order_state']) => orderPaymentActions('ready', summary({ order_state, order_open: false }));
    expect(off('cancelled').take).toEqual({ disabled: true, reason: 'This order is cancelled.' });
    expect(off('voided').prepay.reason).toBe('This order is voided.');
    expect(off('deleted').take.reason).toBe('This order was deleted.');
    expect(off('closed').take.reason).toBe('This order is closed. Record payments on its invoice.');
    const withRelease = summary({ entries: [entry({}), entry({ kind: 'release', reason: 'staff_released' })] });
    expect(orderPaymentActions('ready', withRelease).take.disabled).toBe(false);
  });
  it('turns both off while the figures could not be refreshed', () => {
    expect(orderPaymentActions('ready', summary(), { stale: true }).take)
      .toEqual({ disabled: true, reason: 'The figures may be out of date. Retry the refresh first.' });
  });
});

describe('closedLine', () => {
  it('follows order_open: nothing while the order takes payments, else what the order is, by order_state', () => {
    expect(closedLine(summary())).toBeNull();
    // order_open decides, not order_state.
    expect(closedLine(summary({ order_state: 'closed', order_open: true }))).toBeNull();
    const shut = (order_state: OrderDepositSummary['order_state']) => closedLine(summary({ order_state, order_open: false }));
    expect(shut('closed')).toBe('This order is closed. Record payments on its invoice.');
    expect(shut('cancelled')).toBe('This order is cancelled.');
    expect(shut('voided')).toBe('This order is voided.');
    expect(shut('deleted')).toBe('This order was deleted.');
    expect(shut('open')).toBe("This order can't take a payment.");
  });
});

describe('heldLine', () => {
  it('on an open order, says how held money reaches an invoice: by hand, never by itself', () => {
    expect(heldLine(summary({ held_cents: 40000 }), true)).toEqual({
      ended: false, text: 'To apply held money to an invoice, release it to customer prepay, then apply prepay to the invoice.',
    });
    expect(heldLine(summary(), true)).toBeNull();
    expect(heldLine(summary({ paid_other_cents: 60000 }), true)).toBeNull();
  });
  it('on a closed or cancelled order, asks for the release: from admin and office, or of the office', () => {
    const left = (order_state: OrderDepositSummary['order_state']) => summary({ order_state, order_open: false, held_cents: 188064 });
    expect(heldLine(left('closed'), true)).toEqual({ ended: true, text: '$1,880.64 still held on this closed order: release it.' });
    expect(heldLine(left('cancelled'), true)?.text).toBe('$1,880.64 still held on this cancelled order: release it.');
    expect(heldLine(left('voided'), true)?.text).toBe('$1,880.64 still held on this voided order: release it.');
    expect(heldLine(left('closed'), false)?.text).toBe('$1,880.64 still held on this closed order. Ask the office to release it.');
    // Held on two credits: one Release per line, below.
    const two = { ...left('closed'), entries: [entry({ still_held_cents: 100000 }), entry({ prepay_credit_id: 'credit-2', still_held_cents: 88064 })] };
    expect(heldLine(two, true)?.text).toBe('$1,880.64 still held on this closed order: release each one below.');
    expect(heldLine(two, false)?.text).toBe('$1,880.64 still held on this closed order. Ask the office to release it.');
    // order_state decides, not order_open: a closed order with an invoice still owing reads open to a payment.
    expect(heldLine({ ...left('closed'), order_open: true }, true)?.ended).toBe(true);
    expect(heldLine(summary({ order_state: 'closed', order_open: false }), true)).toBeNull();
  });
});

describe('takePaymentToast', () => {
  it("gives the split the server returned, not the dialog's preview: held for the order, the rest to prepay", () => {
    const result = (held_cents: number, extra_to_prepay_cents: number) => ({ receipt_credit_id: 'c1', held_cents, extra_to_prepay_cents, order_summary: summary() });
    expect(takePaymentToast('ORD-2231', result(470159, 0))).toBe('Payment recorded on ORD-2231: $4,701.59 held for this order');
    expect(takePaymentToast('ORD-2231', result(170159, 300000))).toBe('Payment recorded on ORD-2231: $1,701.59 held for this order, $3,000.00 to prepay');
    expect(takePaymentToast('ORD-2231', result(0, 50000))).toBe('Payment recorded on ORD-2231: all $500.00 went to customer prepay');
    expect(takePaymentToast('ORD-2231', result(0, 0))).toBe('Payment recorded on ORD-2231');
  });
});

describe('isUncertainFailure', () => {
  it('is true only when there was no definite answer from the database', () => {
    expect(isUncertainFailure(new TypeError('Failed to fetch'))).toBe(true);
    expect(isUncertainFailure({ message: 'TypeError: Failed to fetch', code: '' })).toBe(true);
    expect(isUncertainFailure(new Error('take_order_payment returned no data'))).toBe(true);
    expect(isUncertainFailure({ code: 'P0001', message: 'ORDER_NOT_OPEN: order ORD-1 is cancelled and cannot take a payment' })).toBe(false);
    expect(isUncertainFailure({ code: '40P01', message: 'deadlock detected' })).toBe(false);
    expect(isUncertainFailure({ code: 'PGRST301', message: 'JWT expired' })).toBe(false);
  });
});

describe('answersPending: only an answer for the key itself decides a save that got no answer', () => {
  it('is true for what the RPC said after it looked the key up: a business refusal or a repeat warning', () => {
    expect(answersPending({ code: 'P0001', message: 'ORDER_ALREADY_PAID: order ORD-1 needs only $100.00 more; $300.00 was asked for' })).toBe(true);
    expect(answersPending({ code: '23514', message: 'ORDER_DEPOSIT_HELD: this prepay is held for order ORD-1 ($1.00 held); $0.00 would be left on the credit' })).toBe(true);
    expect(answersPending({ code: 'P0001', message: 'ORDER_DEPOSIT_DUPLICATE: $300.00 of customer prepay was already moved onto this order on 12/24/2026.' })).toBe(true);
  });
  it('is false for no answer, a lost session, a refusal raised before the key was looked up, a deadlock or a timeout', () => {
    for (const err of [
      new TypeError('Failed to fetch'), { message: 'TypeError: Failed to fetch', code: '' }, { code: 'PGRST301', message: 'JWT expired' },
      { code: 'P0001', message: 'AUTH_REQUIRED' }, { code: 'P0001', message: 'ACTOR_MISMATCH' }, { code: 'P0001', message: 'INSUFFICIENT_ROLE' },
      { code: '42501', message: 'NOT_AUTHORIZED: only an active admin or Office user can use prepay on an order' },
      { code: '22023', message: 'IDEMPOTENCY_KEY_REQUIRED: move_prepay_to_order requires p_idempotency_key' },
      { code: 'P0001', message: 'IDEMPOTENCY_RESULT_INVALID' }, { code: '40P01', message: 'deadlock detected' },
      { code: '57014', message: 'canceling statement due to statement timeout' },
    ]) expect(answersPending(err)).toBe(false);
  });
});

describe('loadOrderDepositsHeld', () => {
  // One page of the set-returning read: supabase.rpc(...).order(...).range(from, to).
  const pages = (answer: (from: number, to: number) => unknown) => {
    const ranges: Array<[number, number]> = [];
    rpc.mockImplementation(() => ({ order: () => ({ range: (from: number, to: number) => { ranges.push([from, to]); return Promise.resolve(answer(from, to)); } }) }));
    return ranges;
  };
  const held = (n: number) => ({ order_id: `o${String(n).padStart(5, '0')}`, order_number: `ORD-${n}`, held_cents: 100, credits: [{ credit_id: 'k1', held_cents: 100 }] });

  it('reads what each order holds for a customer, in whole cents', async () => {
    pages(() => ({ data: [{ order_id: 'o1', order_number: 'ORD-2231', held_cents: 80000, credits: [{ credit_id: 'k1', held_cents: 80000 }] }], error: null, count: 1 }));
    await expect(loadOrderDepositsHeld('cust-1')).resolves.toEqual([{ order_id: 'o1', order_number: 'ORD-2231', held_cents: 80000, credits: [{ credit_id: 'k1', held_cents: 80000 }] }]);
    expect(rpc).toHaveBeenCalledWith('get_order_deposits_held', { p_customer_id: 'cust-1' }, { count: 'exact' });
    pages(() => ({ data: { success: true }, error: null }));
    await expect(loadOrderDepositsHeld('cust-1')).rejects.toMatchObject({ message: PAGE_RETURNED_NO_LIST });
    pages(() => ({ data: null, error: { code: 'P0001', message: "NOT_AUTHORIZED: you cannot read this customer's order deposits" } }));
    await expect(loadOrderDepositsHeld('cust-1')).rejects.toMatchObject({ code: 'P0001' });
  });

  it('reads past the API row cap page by page, so a long list is never a partial total', async () => {
    const all = Array.from({ length: 1500 }, (_, i) => held(i));
    // The server gives at most 1,000 rows a request, whatever is asked for.
    const ranges = pages((from, to) => ({ data: all.slice(from, Math.min(to + 1, from + 1000)), error: null, count: all.length }));
    const rows = await loadOrderDepositsHeld('cust-1');
    expect(rows).toHaveLength(1500);
    expect(ranges.length).toBeGreaterThan(1);
  });

  it('refuses a list the server cut short instead of returning a partial total', async () => {
    const all = Array.from({ length: 1500 }, (_, i) => held(i));
    // Says 1,500 and never gives more than the first 1,000.
    pages((from) => ({ data: from === 0 ? all.slice(0, 1000) : [], error: null, count: 1500 }));
    await expect(loadOrderDepositsHeld('cust-1')).rejects.toBeTruthy();
  });
});

describe('the repeat check on Use customer prepay and Release (ORDER_DEPOSIT_DUPLICATE)', () => {
  const detail = JSON.stringify({ kind: 'prepay_moved', payment_date: '2026-12-24', match_count: 1, match_token: 'tok-7',
    matches: [{ kind: 'prepay_moved', payment_date: '2026-12-24', total_cents: 10000 }] });
  const refusal = { code: 'P0001', details: detail,
    message: 'ORDER_DEPOSIT_DUPLICATE: $100.00 of customer prepay was already moved onto this order on 12/24/2026. If this really is a second one, confirm it.' };

  it("reads the server's own sentence and its token, by the code and never by the wording", () => {
    expect(readRepeatRefusal(refusal)).toEqual({
      text: '$100.00 of customer prepay was already moved onto this order on 12/24/2026. If this really is a second one, confirm it.',
      outcome: { refusal: expect.objectContaining({ token: 'tok-7', matchCount: 1 }) },
    });
    // Reworded by the database later: still read, still confirmable.
    expect(readRepeatRefusal({ ...refusal, message: 'ORDER_DEPOSIT_DUPLICATE: some other words' })?.outcome.refusal?.token).toBe('tok-7');
    // No usable token: the sentence still shows, with nothing to confirm.
    expect(readRepeatRefusal({ ...refusal, details: null })).toEqual({ text: expect.stringContaining('already moved'), outcome: { refusal: null } });
    expect(readRepeatRefusal({ code: 'P0001', message: 'ORDER_NOT_OPEN: order ORD-1 is closed and cannot take a payment' })).toBeNull();
    // The words inside another refusal or a note are not the code.
    expect(readRepeatRefusal({ code: 'P0001', message: 'NOTE_REQUIRED: ORDER_DEPOSIT_DUPLICATE' })).toBeNull();
  });

  it('sends the confirm token with a move and with a release', async () => {
    rpc.mockReset();
    rpc.mockResolvedValue({ data: { moved_cents: 10000, released_cents: 10000, order_summary: summary() }, error: null });
    await movePrepayToOrder({ orderId: 'o1', amountCents: 10000, performedBy: 'u1', idempotencyKey: 'k1', duplicateToken: 'tok-7', shownCustomerId: 'cust-1' });
    expect(rpc).toHaveBeenLastCalledWith('move_prepay_to_order', { p_order_id: 'o1', p_amount_cents: 10000, p_performed_by: 'u1', p_idempotency_key: 'k1', p_confirm_duplicate_token: 'tok-7', p_shown_customer_id: 'cust-1' });
    await releaseOrderDeposit({ orderId: 'o1', creditId: 'c1', amountCents: 10000, note: 'wrong order', performedBy: 'u1', idempotencyKey: 'k2', duplicateToken: 'tok-8' });
    expect(rpc).toHaveBeenLastCalledWith('release_order_deposit', {
      p_order_id: 'o1', p_prepay_credit_id: 'c1', p_amount_cents: 10000, p_note: 'wrong order', p_performed_by: 'u1', p_idempotency_key: 'k2', p_confirm_duplicate_token: 'tok-8',
    });
  });
});

it('a resend that did not decide the first try never says that nothing was saved or changed', () => {
  const err = { code: 'P0001', message: 'IDEMPOTENCY_KEY_REQUIRED' };
  for (const said of ['Nothing was saved. Try again.', 'Try again. Nothing was changed.']) {
    expect(resendFailure(err, said)).toBe('This try did not go through, so what happened to the first one is still not known. Try again.');
  }
});

describe('readPositiveAmount', () => {
  it('reads a typed amount as whole cents, with no float maths', () => {
    expect(readPositiveAmount('5,000.00')).toEqual({ cents: 500000 });
    expect(readPositiveAmount('4701.59')).toEqual({ cents: 470159 });
    expect(readPositiveAmount('0.29')).toEqual({ cents: 29 });
  });
  it('refuses $0.00, a blank, a sign and a fraction of a cent', () => {
    expect(readPositiveAmount('0.00').error).toBe('Enter an amount above $0.00.');
    expect(readPositiveAmount('').error).toBe('Enter an amount above $0.00.');
    expect(readPositiveAmount('-5').cents).toBeNull();
    expect(readPositiveAmount('1.005').cents).toBeNull();
  });
});

describe('orderPaymentRefusal', () => {
  it('names the closed month and what to do', () => {
    expect(orderPaymentRefusal({ message: 'Date 2026-12-24 falls in closed accounting period (2026-12-01 to 2026-12-31)' }, 'Then take the payment again.'))
      .toBe('December 2026 is closed. Nothing was saved. An admin can reopen it under Month-End. Then take the payment again.');
  });
  it('says a deadlock (40P01) was two people saving at once, and to try again', () => {
    const text = 'Someone else was saving this customer at the same moment. Nothing was saved. Try again.';
    expect(orderPaymentRefusal({ code: '40P01', message: 'deadlock detected' }, '')).toBe(text);
    expect(orderPaymentRefusal(new Error('deadlock detected'), '')).toBe(text);
  });
  it('says the same when Use prepay met a customer being saved, by its own name only: another lock error keeps its own text', () => {
    const text = 'Someone else was saving this customer at the same moment. Nothing was saved. Try again.';
    const busy = { code: 'P0001', message: 'ORDER_DEPOSIT_CUSTOMER_BUSY: someone else is saving this customer at the same moment. Nothing was saved. Try again.' };
    expect(orderPaymentRefusal(busy, '')).toBe(text);
    expect(isUncertainFailure(busy)).toBe(false);
    for (const message of ['could not obtain lock on row in relation "customers"', 'canceling statement due to lock timeout']) {
      expect(orderPaymentRefusal({ code: '55P03', message }, '')).not.toBe(text);
    }
  });
  it('says only an admin or Office user can release (INSUFFICIENT_ROLE)', () => {
    expect(orderPaymentRefusal({ code: 'P0001', message: 'INSUFFICIENT_ROLE' }, '')).toBe('Nothing was saved. Only an admin or Office user can release a payment from an order.');
  });
  it('puts every other refusal in plain words', () => {
    expect(orderPaymentRefusal({ message: 'CHECK_NUMBER_REQUIRED: enter the check number' }, '')).toBe('Nothing was saved. Enter the check number.');
    // Both of the database's sentences, as it words them.
    expect(orderPaymentRefusal({ message: 'CHECK_NUMBER_REQUIRED: enter the check number (letters or digits)' }, ''))
      .toBe('Nothing was saved. Enter the check number (letters or digits).');
  });
});
