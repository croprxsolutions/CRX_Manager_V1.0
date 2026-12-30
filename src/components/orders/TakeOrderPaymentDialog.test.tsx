/**
 * TakeOrderPaymentDialog.test.tsx — T1.3 (F12): Take payment and Use customer prepay on an order. Fake data only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState, type ComponentType } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { renderHook } from '@testing-library/react';
import type { OrderDepositSummary } from '../../types';
import type { DepositRelease } from '../../lib/orderDeposits';
import { useIdempotencyKey } from '../../hooks/useIdempotencyKey';

const H = vi.hoisted(() => ({ toast: vi.fn(), rpc: vi.fn(), captureException: vi.fn(), today: '2026-12-24' }));

vi.mock('../../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../../lib/db')>('../../lib/db');
  return { ...actual, supabase: { rpc: H.rpc } };
});
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: H.captureException } }));
vi.mock('../../lib/dateUtils', async () => {
  const actual = await vi.importActual<typeof import('../../lib/dateUtils')>('../../lib/dateUtils');
  return { ...actual, todayInBusinessTz: () => H.today };
});

import TakeOrderPaymentDialog, { ReleaseOrderDepositDialog, UseCustomerPrepayDialog } from './TakeOrderPaymentDialog';

const summary: OrderDepositSummary = {
  order_id: 'o1', order_number: 'ORD-2231', order_total_cents: 470159, order_state: 'open', order_open: true,
  held_cents: 0, paid_other_cents: 0,
  balance_cents: 470159, free_prepay_cents: 125000, entries: [],
};
const after: OrderDepositSummary = { ...summary, held_cents: 470159, balance_cents: 0 };
const order = { id: 'o1', order_number: 'ORD-2231', customer_id: 'cust-1' };

// The page's read of the payments as a dialog sees it. `left()` voids every ticket taken so far (another order is on screen).
type Pay = { fresh: boolean; stale: boolean; reload: () => void; ticket: () => () => boolean };
function payOf(over: Partial<Pay> = {}) {
  let visit = 0;
  const pay: Pay = { fresh: true, stale: false, reload: vi.fn(), ticket: () => { const mine = visit; return () => mine === visit; }, ...over };
  return { pay, left: () => { visit += 1; } };
}
// What the panel holds for the order: a save that got no answer outlives the dialog. "Reopen …" closes the dialog on
// screen and opens that one, as the panel's buttons do; the slot stays.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDialog = ComponentType<any>;
function Host({ dialogs, first, props }: { dialogs: Record<string, AnyDialog>; first: string; props: Record<string, unknown> }) {
  const [pending, setPending] = useState<unknown>(null);
  const [open, setOpen] = useState<string | null>(first);
  const Dialog = open ? dialogs[open] : null;
  return (
    <>
      {Object.keys(dialogs).map((name) => <button key={name} type="button" onClick={() => setOpen(name)}>Reopen {name}</button>)}
      {Dialog && <Dialog {...props} slot={{ pending, hold: setPending, clear: () => setPending(null) }} onClose={() => { (props.onClose as () => void)(); setOpen(null); }} />}
    </>
  );
}
function setup(Dialog: typeof TakeOrderPaymentDialog | typeof UseCustomerPrepayDialog, s: OrderDepositSummary = summary, over: Partial<Pay> = {}) {
  const idem = renderHook(() => useIdempotencyKey('order_payment_test', 'user-1')).result.current;
  const { pay, left } = payOf(over);
  const props = { order, customerName: 'ZZ Test Farms (fake)', summary: s, pay, userId: 'user-1', idem, onClose: vi.fn(), onSaved: vi.fn() };
  const dialogs = { take: TakeOrderPaymentDialog, move: UseCustomerPrepayDialog };
  const first = Dialog === TakeOrderPaymentDialog ? 'take' : 'move';
  const { rerender } = render(<Host dialogs={dialogs} first={first} props={props} />);
  return {
    ...props, left, onRefused: pay.reload,
    refresh: (next: OrderDepositSummary, payNow: Partial<Pay> = {}, more: Record<string, unknown> = {}) => rerender(<Host dialogs={dialogs} first={first} props={{ ...props, summary: next, pay: { ...pay, ...payNow }, ...more }} />),
  };
}
const resend = (noun: string) => screen.getByRole('button', { name: `Send the same ${noun} again` });
const repeatRefusal = (sentence: string, token = 'tok-7') => ({ data: null, error: {
  code: 'P0001', message: `ORDER_DEPOSIT_DUPLICATE: ${sentence}`,
  details: JSON.stringify({ kind: 'x', payment_date: '2026-12-24', match_count: 1, match_token: token, matches: [{ kind: 'x', payment_date: '2026-12-24', total_cents: 125000 }] }),
} });
const lost = () => new TypeError('Failed to fetch');
const amount = () => screen.getByLabelText(/^Amount/) as HTMLInputElement;
const checkNumber = () => screen.getByLabelText(/^Check number/) as HTMLInputElement;
const takeCalls = () => H.rpc.mock.calls.filter(([name]) => name === 'take_order_payment').map(([, args]) => args);

beforeEach(() => { vi.clearAllMocks(); H.rpc.mockReset(); H.today = '2026-12-24'; });
afterEach(cleanup);

describe('TakeOrderPaymentDialog', () => {
  it('opens pre-filled: the order, the customer and what is still to collect', () => {
    setup(TakeOrderPaymentDialog);
    expect(screen.getByRole('dialog', { name: 'Take payment' })).toHaveTextContent('ORD-2231 · ZZ Test Farms (fake)');
    expect(amount().value).toBe('4701.59');
    expect(amount()).toHaveAttribute('inputmode', 'decimal');
    expect(screen.getByText('Held for this order').nextSibling).toHaveTextContent('$0.00');
    expect(screen.getByText('Still to collect').nextSibling).toHaveTextContent('$4,701.59');
    expect(screen.getByText('Check · today, Dec 24, 2026')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Take $4,701.59' })).toBeInTheDocument();
  });

  it('sends whole cents as a check dated today, and reuses its retry key when the first try got no answer', async () => {
    H.rpc.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({ data: { receipt_credit_id: 'c1', held_cents: 470159, extra_to_prepay_cents: 29841, order_summary: after }, error: null });
    const props = setup(TakeOrderPaymentDialog);
    fireEvent.change(amount(), { target: { value: '5,000.00' } });
    fireEvent.change(checkNumber(), { target: { value: ' 1001 ' } });
    fireEvent.click(screen.getByRole('button', { name: /^Take \$5,000\.00/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/may or may not have saved/);
    expect(props.onSaved).not.toHaveBeenCalled();

    fireEvent.click(resend('payment'));
    await waitFor(() => expect(props.onSaved).toHaveBeenCalledWith(null, undefined));
    const [first, second] = takeCalls();
    expect(first).toEqual({
      p_order_id: 'o1', p_amount_cents: 500000, p_payment_method: 'check', p_reference_number: '1001', p_payment_date: '2026-12-24',
      p_notes: undefined, p_performed_by: 'user-1', p_idempotency_key: first.p_idempotency_key, p_confirm_duplicate_token: undefined,
      p_shown_customer_id: 'cust-1',
    });
    expect(first.p_idempotency_key).toMatch(/\S/);
    expect(second.p_idempotency_key).toBe(first.p_idempotency_key);
    // The split the database made (held $4,701.59), not the dialog's preview.
    expect(H.toast).toHaveBeenCalledWith('success', 'Payment recorded on ORD-2231: $4,701.59 held for this order, $298.41 to prepay');
  });

  it('a try with no answer is held: only the same entry can be resent, under the same key, until the database answers it', async () => {
    H.rpc.mockRejectedValueOnce(lost()).mockRejectedValueOnce(lost())
      .mockResolvedValueOnce({ data: null, error: { code: '40P01', message: 'deadlock detected' } })
      .mockResolvedValue({ data: null, error: { code: 'P0001', message: 'ORDER_CHANGED: the order\'s customer changed while this was saving. Reload the order and try again.' } });
    setup(TakeOrderPaymentDialog);
    fireEvent.change(checkNumber(), { target: { value: '1001' } });
    fireEvent.change(screen.getByLabelText(/^Notes/), { target: { value: 'at the counter' } });
    fireEvent.click(screen.getByRole('button', { name: 'Take $4,701.59' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Your last payment of $4,701.59 (check 1001) got no answer. Find out what happened before entering another.');
    expect(screen.getByRole('alert')).toHaveTextContent('Check your connection, then send it again: the same entry is sent, it is never saved twice, and you see the result.');
    expect(screen.queryByLabelText(/^Amount/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
    // No answer again, then a deadlock: neither says what became of the first try.
    for (const n of [2, 3]) {
      fireEvent.click(resend('payment'));
      await waitFor(() => expect(takeCalls()).toHaveLength(n));
      await waitFor(() => expect(resend('payment')).toBeEnabled());
    }
    expect(takeCalls()[1]).toEqual(takeCalls()[0]);
    expect(takeCalls()[2]).toEqual(takeCalls()[0]);

    // The database answered it: the form is back, and what is typed then is a new request with a new key.
    fireEvent.click(resend('payment'));
    expect(await screen.findByText(/The order changed while this was saving/)).toBeInTheDocument();
    expect(amount()).toBeEnabled();
    fireEvent.change(amount(), { target: { value: '4000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Take $4,000.00' }));
    await waitFor(() => expect(takeCalls()).toHaveLength(5));
    expect(takeCalls()[3].p_idempotency_key).toBe(takeCalls()[0].p_idempotency_key);
    expect(takeCalls()[4].p_idempotency_key).not.toBe(takeCalls()[0].p_idempotency_key);
  });

  it('while a save is in flight every input is locked', async () => {
    H.rpc.mockReturnValue(new Promise(() => {}));
    setup(TakeOrderPaymentDialog);
    fireEvent.change(checkNumber(), { target: { value: '1001' } });
    fireEvent.click(screen.getByRole('button', { name: 'Take $4,701.59' }));
    await screen.findByRole('button', { name: 'Saving…' });
    for (const input of [amount(), checkNumber(), screen.getByLabelText(/^Notes/)]) expect(input).toBeDisabled();
  });

  it('Record Anyway with no answer is resent with its token, under the same key', async () => {
    const details = JSON.stringify({ match_token: 'tok-9', match_count: 1,
      matches: [{ kind: 'prepay_check', payment_date: '2026-12-18', total_cents: 150000, matched_number: '1001', shown_number: '1001', shown_differs: false }] });
    const duplicate = { code: 'P0001', message: 'DUPLICATE_CHECK_RECEIPT: this customer already has a receipt with the same check number and amount', details };
    H.rpc.mockResolvedValueOnce({ data: null, error: duplicate }).mockRejectedValueOnce(lost())
      .mockResolvedValueOnce({ data: { receipt_credit_id: 'c1', held_cents: 470159, extra_to_prepay_cents: 0, order_summary: after }, error: null });
    const props = setup(TakeOrderPaymentDialog);
    fireEvent.change(checkNumber(), { target: { value: '1001' } });
    fireEvent.click(screen.getByRole('button', { name: 'Take $4,701.59' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Record Anyway' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Record Anyway' }));
    expect(await screen.findByText(/may or may not have saved/)).toBeInTheDocument();
    expect(takeCalls()[1].p_confirm_duplicate_token).toBe('tok-9');
    fireEvent.click(resend('payment'));
    await waitFor(() => expect(props.onSaved).toHaveBeenCalledWith(null, undefined));
    expect(takeCalls()[2]).toEqual(takeCalls()[1]);
  });

  it('on an order whose products are covered: a blank amount, and the whole check goes to customer prepay', () => {
    setup(TakeOrderPaymentDialog, { ...summary, held_cents: 470159, balance_cents: 0 });
    expect(amount().value).toBe('');
    expect(screen.getByText('The whole check goes to customer prepay.')).toBeInTheDocument();
    expect(screen.queryByText(/What is still to collect/)).not.toBeInTheDocument();
    expect(screen.getByText('This note is kept only when part of the check is held for the order.')).toBeInTheDocument();
    fireEvent.change(amount(), { target: { value: '500' } });
    expect(screen.getByText('The whole check goes to customer prepay.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Take $500.00 ($500.00 to prepay)' })).toBeInTheDocument();
  });

  it('does not show the note hint while part of the check is held for the order', () => {
    setup(TakeOrderPaymentDialog);
    expect(screen.queryByText(/This note is kept only/)).not.toBeInTheDocument();
  });

  it('shows what is held; what was paid on its invoices by any route is its own line', () => {
    setup(TakeOrderPaymentDialog, { ...summary, held_cents: 100000, paid_other_cents: 60000, balance_cents: 310159 });
    expect(screen.getByText('Held for this order').nextSibling).toHaveTextContent('$1,000.00');
    expect(screen.getByText('Still to collect').nextSibling).toHaveTextContent('$3,101.59');
    expect(screen.getByText(/paid on its invoices/)).toHaveTextContent('$600.00 paid on its invoices (payments, prepay, credits, discounts or write-offs).');
    expect(screen.queryByText('Already received')).not.toBeInTheDocument();
  });
  it('has no paid-on-its-invoices line when there is nothing of it', () => {
    setup(TakeOrderPaymentDialog);
    expect(screen.queryByText(/paid on its invoices/)).not.toBeInTheDocument();
  });

  it('with figures that could not be refreshed: says so, offers Retry, and sends nothing new', () => {
    const props = setup(TakeOrderPaymentDialog, summary, { fresh: false, stale: true });
    expect(screen.getByText(/Could not refresh\. Figures may be out of date\./)).toBeInTheDocument();
    fireEvent.change(checkNumber(), { target: { value: '1001' } });
    const take = screen.getByRole('button', { name: 'Take $4,701.59' });
    expect(take).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(take);
    expect(takeCalls()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(props.pay.reload).toHaveBeenCalledTimes(1);
  });

  it('sends nothing while the figures are being read again, and says so', () => {
    setup(TakeOrderPaymentDialog, summary, { fresh: false });
    expect(screen.getByRole('status')).toHaveTextContent('Refreshing the figures…');
    fireEvent.change(checkNumber(), { target: { value: '1001' } });
    fireEvent.click(screen.getByRole('button', { name: 'Take $4,701.59' }));
    expect(takeCalls()).toHaveLength(0);
  });

  it('the exact retry of a save that got no answer is still sent when the figures have gone stale', async () => {
    H.rpc.mockRejectedValueOnce(lost()).mockResolvedValueOnce({ data: { receipt_credit_id: 'c1', held_cents: 470159, extra_to_prepay_cents: 0, order_summary: after }, error: null });
    const props = setup(TakeOrderPaymentDialog);
    fireEvent.change(checkNumber(), { target: { value: '1001' } });
    fireEvent.click(screen.getByRole('button', { name: 'Take $4,701.59' }));
    await screen.findByText(/may or may not have saved/);
    props.refresh(summary, { fresh: false, stale: true });
    fireEvent.click(resend('payment'));
    await waitFor(() => expect(props.onSaved).toHaveBeenCalledWith(null, undefined));
    expect(takeCalls()[1]).toEqual(takeCalls()[0]);
  });

  it('an answer that comes back after the order was left changes nothing here: no summary, no refresh, no error', async () => {
    let answer!: (v: unknown) => void;
    H.rpc.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const props = setup(TakeOrderPaymentDialog);
    fireEvent.change(checkNumber(), { target: { value: '1001' } });
    fireEvent.click(screen.getByRole('button', { name: 'Take $4,701.59' }));
    await waitFor(() => expect(takeCalls()).toHaveLength(1));
    props.left();
    answer({ data: { receipt_credit_id: 'c1', held_cents: 470159, extra_to_prepay_cents: 0, order_summary: after }, error: null });
    await new Promise((r) => setTimeout(r, 20));
    expect(H.toast).not.toHaveBeenCalled();
    expect(props.onSaved).not.toHaveBeenCalled();

    let refuse!: (v: unknown) => void;
    H.rpc.mockReturnValueOnce(new Promise((resolve) => { refuse = resolve; }));
    cleanup();
    const again = setup(TakeOrderPaymentDialog);
    fireEvent.change(checkNumber(), { target: { value: '1002' } });
    fireEvent.click(screen.getByRole('button', { name: 'Take $4,701.59' }));
    await waitFor(() => expect(takeCalls()).toHaveLength(2));
    again.left();
    refuse({ data: null, error: { code: 'P0001', message: 'ORDER_NOT_OPEN: order ORD-2231 is closed and cannot take a payment' } });
    await new Promise((r) => setTimeout(r, 20));
    expect(again.pay.reload).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it("is dated the Chicago day of the first press, not the day the dialog was opened", async () => {
    H.rpc.mockResolvedValue({ data: { receipt_credit_id: 'c1', held_cents: 470159, extra_to_prepay_cents: 0, order_summary: after }, error: null });
    const props = setup(TakeOrderPaymentDialog);
    fireEvent.change(checkNumber(), { target: { value: '1001' } });
    // Left open overnight.
    H.today = '2026-12-25';
    fireEvent.click(screen.getByRole('button', { name: 'Take $4,701.59' }));
    await waitFor(() => expect(props.onSaved).toHaveBeenCalled());
    expect(takeCalls()[0].p_payment_date).toBe('2026-12-25');
  });

  it('keeps the sent date only while a try has no answer; a definite refusal lets the next try take the new day', async () => {
    H.rpc.mockRejectedValueOnce(lost())
      .mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'ORDER_CHANGED: the order\'s customer changed while this was saving. Reload the order and try again.' } })
      .mockResolvedValue({ data: { receipt_credit_id: 'c1', held_cents: 470159, extra_to_prepay_cents: 0, order_summary: after }, error: null });
    const props = setup(TakeOrderPaymentDialog);
    fireEvent.change(checkNumber(), { target: { value: '1001' } });
    fireEvent.click(screen.getByRole('button', { name: 'Take $4,701.59' }));
    await screen.findByText(/may or may not have saved/);
    H.today = '2026-12-25';
    // No answer yet: the same entry, the same day, the same key.
    fireEvent.click(resend('payment'));
    await screen.findByText(/The order changed while this was saving/);
    expect(takeCalls()[1]).toEqual(takeCalls()[0]);
    // Nothing was saved, for certain: this is a new try, dated today.
    fireEvent.click(screen.getByRole('button', { name: 'Take $4,701.59' }));
    await waitFor(() => expect(props.onSaved).toHaveBeenCalled());
    expect(takeCalls().map((c) => c.p_payment_date)).toEqual(['2026-12-24', '2026-12-24', '2026-12-25']);
    expect(takeCalls()[2].p_idempotency_key).not.toBe(takeCalls()[0].p_idempotency_key);
  });

  it('$5,000.00 on a $4,701.59 balance says $298.41 goes to customer prepay', () => {
    setup(TakeOrderPaymentDialog);
    fireEvent.change(amount(), { target: { value: '5000' } });
    expect(screen.getByRole('status')).toHaveTextContent('$298.41 goes to customer prepay. The order only needs $4,701.59.');
    expect(screen.getByRole('button', { name: 'Take $5,000.00 ($298.41 to prepay)' })).toBeInTheDocument();
  });

  it('$0.00 and no check number are refused on the page; nothing is sent', () => {
    setup(TakeOrderPaymentDialog);
    fireEvent.change(amount(), { target: { value: '0.00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Take payment' }));
    expect(screen.getByText('Enter an amount above $0.00.')).toHaveAttribute('role', 'alert');
    expect(screen.getByText('Enter the check number.')).toHaveAttribute('role', 'alert');
    expect(amount()).toHaveAttribute('aria-invalid', 'true');
    expect(checkNumber()).toHaveAttribute('aria-invalid', 'true');
    expect(H.rpc).not.toHaveBeenCalled();
  });

  it('a duplicate check offers Record Anyway in two taps and resends the same key with the token', async () => {
    const details = JSON.stringify({ match_token: 'tok-9', match_count: 1,
      matches: [{ kind: 'prepay_check', payment_date: '2026-12-18', total_cents: 150000, matched_number: '1001', shown_number: '1001', shown_differs: false }] });
    H.rpc.mockImplementation((_name: string, args: Record<string, unknown>) => Promise.resolve(args.p_confirm_duplicate_token
      ? { data: { receipt_credit_id: 'c1', held_cents: 470159, extra_to_prepay_cents: 0, order_summary: after }, error: null }
      : { data: null, error: { code: 'P0001', message: 'DUPLICATE_CHECK_RECEIPT: this customer already has a receipt with the same check number and amount', details } }));
    const props = setup(TakeOrderPaymentDialog);
    fireEvent.change(checkNumber(), { target: { value: '1001' } });
    fireEvent.click(screen.getByRole('button', { name: 'Take $4,701.59' }));

    const warning = await screen.findByRole('alert');
    expect(warning).toHaveTextContent('Check 1001 was already recorded for this customer.');
    expect(warning).toHaveTextContent('Earlier receipt: Dec 18, 2026, $1,500.00. Nothing is saved yet.');
    // The main button is off until the number changes.
    const main = screen.getByRole('button', { name: 'Take $4,701.59' });
    expect(main).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(main);
    expect(takeCalls()).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Record Anyway' }));
    expect(takeCalls()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Record Anyway' }));
    await waitFor(() => expect(props.onSaved).toHaveBeenCalledWith(after, undefined));
    const [first, second] = takeCalls();
    expect(second.p_confirm_duplicate_token).toBe('tok-9');
    expect(second.p_idempotency_key).toBe(first.p_idempotency_key);
    expect({ ...second, p_confirm_duplicate_token: undefined }).toEqual(first);
  });

  it('the same check again after a lost answer and a page reload, at the smaller amount now filled in, is asked about first', async () => {
    // $600.00 on check 1042 was saved, but its answer was lost.
    const thousand: OrderDepositSummary = { ...summary, order_total_cents: 60000, balance_cents: 60000 };
    H.rpc.mockRejectedValueOnce(lost());
    setup(TakeOrderPaymentDialog, thousand);
    fireEvent.change(checkNumber(), { target: { value: '1042' } });
    fireEvent.click(screen.getByRole('button', { name: 'Take $600.00' }));
    await screen.findByRole('button', { name: 'Send the same payment again' });
    // The page is reloaded: the held entry and its retry key are gone, and the order now needs $400.00.
    cleanup();
    H.captureException.mockClear();
    const sentence = 'Check 1042 is already on this order: $600.00 on 12/24/2026. $600.00 is held from it now. If this really is a second check, confirm it.';
    H.rpc.mockImplementation((_name: string, args: Record<string, unknown>) => Promise.resolve(args.p_confirm_duplicate_token
      ? { data: { receipt_credit_id: 'c2', held_cents: 40000, extra_to_prepay_cents: 0, order_summary: after }, error: null }
      : repeatRefusal(sentence)));
    const props = setup(TakeOrderPaymentDialog, { ...thousand, order_total_cents: 100000, held_cents: 60000, balance_cents: 40000 });
    fireEvent.change(checkNumber(), { target: { value: '1042' } });
    fireEvent.click(screen.getByRole('button', { name: 'Take $400.00' }));
    const warning = await screen.findByRole('alert');
    expect(warning).toHaveTextContent(`${sentence} Nothing is saved yet.`);
    expect(screen.getByRole('button', { name: 'Take $400.00' })).toHaveAttribute('aria-disabled', 'true');
    expect(H.captureException).not.toHaveBeenCalled();
    // It asks, it does not block: a real second check is saved in two taps, under the same key.
    fireEvent.click(screen.getByRole('button', { name: 'Record anyway' }));
    expect(takeCalls()).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm record anyway' }));
    await waitFor(() => expect(props.onSaved).toHaveBeenCalledWith(after, undefined));
    const [, asked, confirmed] = takeCalls();
    expect(asked.p_amount_cents).toBe(40000);
    expect(confirmed).toEqual({ ...asked, p_confirm_duplicate_token: 'tok-7' });
  });

  it.each([
    ['Take payment', TakeOrderPaymentDialog, 'take_order_payment'],
    ['Use customer prepay', UseCustomerPrepayDialog, 'move_prepay_to_order'],
  ] as const)('%s left open while the order is given to another customer is still sent for the customer it opened with', async (_title, Dialog, rpcName) => {
    H.rpc.mockResolvedValue({ data: null, error: { code: 'P0001', message: 'ORDER_CHANGED: the order\'s customer changed while this was saving. Reload the order and try again.' } });
    const props = setup(Dialog);
    if (Dialog === TakeOrderPaymentDialog) fireEvent.change(checkNumber(), { target: { value: '1001' } });
    props.refresh(summary, {}, { order: { ...order, customer_id: 'cust-2' }, customerName: 'ZZ Other Farms (fake)' });
    expect(screen.getByRole('dialog')).toHaveTextContent('ORD-2231 · ZZ Test Farms (fake)');
    fireEvent.click(screen.getByRole('button', { name: /^(Take|Move) \$/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Nothing was saved. The order changed while this was saving. Reload the order and try again.');
    expect(H.rpc).toHaveBeenCalledWith(rpcName, expect.objectContaining({ p_shown_customer_id: 'cust-1' }));
  });

  it('changing the check number clears the duplicate warning and turns the main button back on', async () => {
    const details = JSON.stringify({ match_token: 'tok-9', match_count: 1,
      matches: [{ kind: 'prepay_check', payment_date: '2026-12-18', total_cents: 150000, matched_number: '1001', shown_number: '1001', shown_differs: false }] });
    H.rpc.mockResolvedValue({ data: null, error: { code: 'P0001', message: 'DUPLICATE_CHECK_RECEIPT: same', details } });
    setup(TakeOrderPaymentDialog);
    fireEvent.change(checkNumber(), { target: { value: '1001' } });
    fireEvent.click(screen.getByRole('button', { name: 'Take $4,701.59' }));
    await screen.findByRole('button', { name: 'Record Anyway' });
    fireEvent.change(checkNumber(), { target: { value: '1002' } });
    expect(screen.queryByRole('button', { name: 'Record Anyway' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Take $4,701.59' })).not.toHaveAttribute('aria-disabled');
  });

  it('a refusal shows in the dialog in plain words, keeps the form and asks the page to reload the payments', async () => {
    H.rpc.mockResolvedValue({ data: null, error: { code: 'P0001', message: 'ORDER_NOT_OPEN: order ORD-2231 is cancelled and cannot take a payment' } });
    const props = setup(TakeOrderPaymentDialog);
    fireEvent.change(checkNumber(), { target: { value: '1001' } });
    fireEvent.click(screen.getByRole('button', { name: 'Take $4,701.59' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "This order was cancelled, voided or deleted a moment ago. It can't take a payment. Nothing was saved. To keep the check, record it under Payments for this customer.");
    expect(checkNumber().value).toBe('1001');
    expect(props.onRefused).toHaveBeenCalledTimes(1);
    // The page read the order again: a cancelled order cannot take this entry, so its fields are greyed.
    props.refresh({ ...summary, order_open: false, order_state: 'cancelled' });
    expect(checkNumber()).toBeDisabled();
    expect(amount()).toBeDisabled();
    expect(props.onSaved).not.toHaveBeenCalled();
  });

  it('a deadlock says someone else was saving, and the retry keeps its key', async () => {
    H.rpc.mockResolvedValue({ data: null, error: { code: '40P01', message: 'deadlock detected' } });
    setup(TakeOrderPaymentDialog);
    fireEvent.change(checkNumber(), { target: { value: '1001' } });
    fireEvent.click(screen.getByRole('button', { name: 'Take $4,701.59' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Someone else was saving this customer at the same moment. Nothing was saved. Try again.');
    fireEvent.click(screen.getByRole('button', { name: 'Take $4,701.59' }));
    await waitFor(() => expect(takeCalls()).toHaveLength(2));
    expect(takeCalls()[1].p_idempotency_key).toBe(takeCalls()[0].p_idempotency_key);
  });

  it('while saving, the button is busy and says Saving…', async () => {
    H.rpc.mockReturnValue(new Promise(() => {}));
    setup(TakeOrderPaymentDialog);
    fireEvent.change(checkNumber(), { target: { value: '1001' } });
    fireEvent.click(screen.getByRole('button', { name: 'Take $4,701.59' }));
    const busy = await screen.findByRole('button', { name: 'Saving…' });
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('status')).toHaveTextContent('Saving the payment…');
  });
});

describe('UseCustomerPrepayDialog', () => {
  const moveCalls = () => H.rpc.mock.calls.filter(([name]) => name === 'move_prepay_to_order').map(([, args]) => args);

  it('opens with the smaller of the free prepay and what is still to collect', () => {
    setup(UseCustomerPrepayDialog);
    expect(screen.getByRole('dialog', { name: 'Use customer prepay' })).toHaveTextContent('ORD-2231 · ZZ Test Farms (fake)');
    expect(screen.getByText('Customer prepay available').nextSibling).toHaveTextContent('$1,250.00');
    expect(amount().value).toBe('1250.00');
    expect(screen.getByText('All the available prepay. After this, $0.00 stays available.')).toBeInTheDocument();
    // Nothing applies it by itself: it stays held until someone releases it.
    expect(screen.getByText(/^No new money comes in\./)).toHaveTextContent('No new money comes in. This sets aside prepay the customer already has for this order. It stays held until someone releases it.');
    cleanup();
    setup(UseCustomerPrepayDialog, { ...summary, held_cents: 460159, balance_cents: 10000 });
    expect(amount().value).toBe('100.00');
  });

  it('refuses more than the free prepay, and more than the order needs, before anything is sent', () => {
    setup(UseCustomerPrepayDialog);
    fireEvent.change(amount(), { target: { value: '2000' } });
    expect(screen.getByRole('alert')).toHaveTextContent('Only $1,250.00 of customer prepay is available. Enter $1,250.00 or less.');
    // More than it may move: the button is off, reads no amount and points at the error.
    expect(screen.getByRole('button', { name: 'Move to this order' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Move to this order' })).toHaveAttribute('aria-describedby', 'prepay-amount-help');
    fireEvent.click(screen.getByRole('button', { name: 'Move to this order' }));
    cleanup();
    setup(UseCustomerPrepayDialog, { ...summary, held_cents: 460159, balance_cents: 10000 });
    fireEvent.change(amount(), { target: { value: '1250' } });
    expect(screen.getByRole('alert')).toHaveTextContent('This order only needs $100.00. Enter $100.00 or less.');
    fireEvent.click(screen.getByRole('button', { name: 'Move to this order' }));
    expect(H.rpc).not.toHaveBeenCalled();
  });

  it('moves whole cents with a retry key and says what moved', async () => {
    const moved = { ...summary, held_cents: 125000, balance_cents: 345159, free_prepay_cents: 0 };
    H.rpc.mockResolvedValue({ data: { moved_cents: 125000, order_summary: moved }, error: null });
    const props = setup(UseCustomerPrepayDialog);
    fireEvent.click(screen.getByRole('button', { name: 'Move $1,250.00 to this order' }));
    await waitFor(() => expect(props.onSaved).toHaveBeenCalledWith(moved, undefined));
    expect(moveCalls()).toEqual([{ p_order_id: 'o1', p_amount_cents: 125000, p_performed_by: 'user-1', p_idempotency_key: expect.stringMatching(/\S/), p_shown_customer_id: 'cust-1' }]);
    expect(H.toast).toHaveBeenCalledWith('success', 'Moved $1,250.00 of customer prepay to ORD-2231');
  });

  it('a lost reply stays redeemable: refreshed limits never block resending the original amount', async () => {
    const moved = { ...summary, held_cents: 125000, balance_cents: 345159, free_prepay_cents: 0 };
    H.rpc.mockRejectedValueOnce(lost()).mockResolvedValueOnce({ data: { moved_cents: 125000, order_summary: moved }, error: null });
    const props = setup(UseCustomerPrepayDialog);
    fireEvent.click(screen.getByRole('button', { name: 'Move $1,250.00 to this order' }));
    expect(await screen.findByText(/may or may not have saved/)).toBeInTheDocument();
    // The page re-read the payments: the move did save, so no prepay is free any more. The held try is unchanged.
    props.refresh(moved);
    expect(screen.getByRole('alert')).toHaveTextContent('Your last move of $1,250.00 got no answer.');
    expect(screen.queryByText(/Only \$0\.00 of customer prepay is available/)).not.toBeInTheDocument();
    expect(screen.getByText(/may or may not have saved/)).toBeInTheDocument();
    fireEvent.click(resend('move'));
    await waitFor(() => expect(props.onSaved).toHaveBeenCalledWith(null, undefined));
    expect(moveCalls()[1]).toEqual(moveCalls()[0]);
  });

  it('a refusal stays on screen with its amount when the refreshed limits change', async () => {
    H.rpc.mockResolvedValue({ data: null, error: { code: 'P0001', message: 'PREPAY_NOT_ENOUGH: this customer has $0.00 of prepay free to use; $1,250.00 was asked for' } });
    const props = setup(UseCustomerPrepayDialog);
    fireEvent.click(screen.getByRole('button', { name: 'Move $1,250.00 to this order' }));
    await screen.findByText(/Nothing was saved\. Only \$0\.00 of customer prepay is available/);
    props.refresh({ ...summary, free_prepay_cents: 0 });
    expect(amount().value).toBe('1250.00');
    expect(amount()).toBeEnabled();
    expect(screen.getByText(/Nothing was saved\. Only \$0\.00 of customer prepay is available/)).toBeInTheDocument();
    expect(screen.getByText('Customer prepay available').nextSibling).toHaveTextContent('$0.00');
  });

  it('a move already made on this order asks to confirm a second one, in the database\'s words, and resends with its token and the same key', async () => {
    const moved = { ...summary, held_cents: 125000, balance_cents: 345159, free_prepay_cents: 0 };
    const sentence = '$1,250.00 of customer prepay was already moved onto this order on 12/24/2026. If this really is a second one, confirm it.';
    H.rpc.mockResolvedValueOnce(repeatRefusal(sentence)).mockResolvedValueOnce({ data: { moved_cents: 125000, order_summary: moved }, error: null });
    const props = setup(UseCustomerPrepayDialog);
    fireEvent.click(screen.getByRole('button', { name: 'Move $1,250.00 to this order' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(`${sentence} Nothing is saved yet.`);
    // The main button is off while the warning stands: only the two-tap confirm sends.
    const main = screen.getByRole('button', { name: 'Move $1,250.00 to this order' });
    expect(main).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(main);
    fireEvent.click(screen.getByRole('button', { name: 'Move anyway' }));
    expect(moveCalls()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm move anyway' }));
    await waitFor(() => expect(props.onSaved).toHaveBeenCalledWith(moved, undefined));
    const [first, second] = moveCalls();
    expect(first.p_confirm_duplicate_token).toBeUndefined();
    expect(second).toEqual({ ...first, p_confirm_duplicate_token: 'tok-7' });
    expect(H.captureException).not.toHaveBeenCalled();
  });

  it('a changed amount is a different move: the warning goes and the main button is back on', async () => {
    H.rpc.mockResolvedValueOnce(repeatRefusal('$1,250.00 of customer prepay was already moved onto this order on 12/24/2026. If this really is a second one, confirm it.'));
    setup(UseCustomerPrepayDialog);
    fireEvent.click(screen.getByRole('button', { name: 'Move $1,250.00 to this order' }));
    await screen.findByRole('button', { name: 'Move anyway' });
    fireEvent.change(amount(), { target: { value: '500.00' } });
    expect(screen.queryByRole('button', { name: 'Move anyway' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Move $500.00 to this order' })).not.toHaveAttribute('aria-disabled');
  });

  it('sends nothing new while the figures are stale', () => {
    setup(UseCustomerPrepayDialog, summary, { fresh: false, stale: true });
    fireEvent.click(screen.getByRole('button', { name: 'Move $1,250.00 to this order' }));
    expect(moveCalls()).toHaveLength(0);
    expect(screen.getByText(/Could not refresh\. Figures may be out of date\./)).toBeInTheDocument();
  });

  it('while a save is in flight the amount is locked', async () => {
    H.rpc.mockReturnValue(new Promise(() => {}));
    setup(UseCustomerPrepayDialog);
    fireEvent.click(screen.getByRole('button', { name: 'Move $1,250.00 to this order' }));
    await screen.findByRole('button', { name: 'Saving…' });
    expect(amount()).toBeDisabled();
  });

  it("the database's refusal shows in the dialog", async () => {
    H.rpc.mockResolvedValue({ data: null, error: { code: 'P0001', message: 'PREPAY_NOT_ENOUGH: this customer has $900.00 of prepay free to use; $1,250.00 was asked for' } });
    const props = setup(UseCustomerPrepayDialog);
    fireEvent.click(screen.getByRole('button', { name: 'Move $1,250.00 to this order' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Nothing was saved. Only $900.00 of customer prepay is available. Enter $900.00 or less.');
    expect(props.onRefused).toHaveBeenCalledTimes(1);
  });
});

describe('ReleaseOrderDepositDialog (admin and office; the panel decides who gets it)', () => {
  const target: DepositRelease = { creditId: 'credit-1001', from: 'Check 1001', date: '2026-12-24', isCheck: true, creditAmountCents: 470159, stillHeldCents: 188064 };
  const released: OrderDepositSummary = { ...summary, held_cents: 0, balance_cents: 188064 };
  const releaseCalls = () => H.rpc.mock.calls.filter(([name]) => name === 'release_order_deposit').map(([, args]) => args);
  const reason = () => screen.getByLabelText(/^Reason/) as HTMLTextAreaElement;
  function open(over: Partial<Pay> = {}) {
    const idem = renderHook(() => useIdempotencyKey('release_order_deposit_test', 'user-1')).result.current;
    const { pay } = payOf(over);
    const props = { order, customerName: 'ZZ Test Farms (fake)', target, pay, userId: 'user-1', idem, onClose: vi.fn(), onSaved: vi.fn() };
    const dialogs = { release: ReleaseOrderDepositDialog, move: UseCustomerPrepayDialog };
    const all = { ...props, summary };
    const { rerender } = render(<Host dialogs={dialogs} first="release" props={all} />);
    return { ...props, onRefused: pay.reload, retarget: (next: DepositRelease) => rerender(<Host dialogs={dialogs} first="release" props={{ ...all, target: next }} />) };
  }

  it('a release already made asks to confirm a second one and resends with its token and the same key', async () => {
    const sentence = '$1,880.64 of this payment was already released from this order on 12/24/2026. If this really is a second one, confirm it.';
    H.rpc.mockResolvedValueOnce(repeatRefusal(sentence, 'tok-9')).mockResolvedValueOnce({ data: { released_cents: 188064, order_summary: released }, error: null });
    const props = open();
    fireEvent.change(reason(), { target: { value: 'wrong order' } });
    fireEvent.click(screen.getByRole('button', { name: 'Release $1,880.64' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(`${sentence} Nothing is saved yet.`);
    expect(screen.getByRole('button', { name: 'Release $1,880.64' })).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Release anyway' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm release anyway' }));
    await waitFor(() => expect(props.onSaved).toHaveBeenCalledWith(released, 188064));
    const [first, second] = releaseCalls();
    expect(second).toEqual({ ...first, p_confirm_duplicate_token: 'tok-9' });
  });

  it('sends nothing new while the figures are stale, and offers Retry', () => {
    const props = open({ fresh: false, stale: true });
    fireEvent.change(reason(), { target: { value: 'wrong order' } });
    fireEvent.click(screen.getByRole('button', { name: 'Release $1,880.64' }));
    expect(releaseCalls()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(props.pay.reload).toHaveBeenCalledTimes(1);
  });

  it('opens with where the money is from, the check amount, what is still held, and all of it to release', () => {
    open();
    expect(screen.getByRole('dialog', { name: 'Release to customer prepay' })).toHaveTextContent('ORD-2231 · ZZ Test Farms (fake)');
    expect(screen.getByText('From').nextSibling).toHaveTextContent('Check 1001 · Dec 24, 2026');
    expect(screen.getByText('Check amount').nextSibling).toHaveTextContent('$4,701.59');
    expect(screen.getByText('Still held on it').nextSibling).toHaveTextContent('$1,880.64');
    expect((screen.getByLabelText(/^Amount to release/) as HTMLInputElement).value).toBe('1880.64');
    expect(screen.getByLabelText(/^Amount to release/)).toHaveAttribute('inputmode', 'decimal');
    expect(screen.getByText('All that is still held on this check. Lower it to release only part.')).toBeInTheDocument();
    expect(screen.getByText('The money stays with the customer as prepay. It is no longer held for this order. To pay an invoice with it, apply it on the Prepay screen.')).toBeInTheDocument();
    expect(reason()).toHaveAttribute('placeholder', 'For example: to pay INV-3051');
    // The main action of this window: green primary.
    expect(screen.getByRole('button', { name: 'Release $1,880.64' })).toHaveClass('bg-crx-green');
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  });

  it('refuses more than is held and a missing reason before anything is sent', () => {
    open();
    fireEvent.change(screen.getByLabelText(/^Amount to release/), { target: { value: '2000' } });
    expect(screen.getByText('Only $1,880.64 is still held on this check. Enter $1,880.64 or less.')).toHaveAttribute('role', 'alert');
    expect(screen.getByLabelText(/^Amount to release/)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('button', { name: 'Release' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Release' })).toHaveAttribute('aria-describedby', 'release-amount-help');
    fireEvent.click(screen.getByRole('button', { name: 'Release' }));
    expect(screen.getByText('Say why, in a few words.')).toHaveAttribute('role', 'alert');
    expect(reason()).toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(screen.getByLabelText(/^Amount to release/), { target: { value: '0' } });
    expect(screen.getByText('Enter an amount above $0.00.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^Amount to release/), { target: { value: '500' } });
    fireEvent.change(reason(), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Release $500.00' }));
    expect(H.rpc).not.toHaveBeenCalled();
  });

  it('releases whole cents with the reason, says what was released and hands the new summary back', async () => {
    H.rpc.mockResolvedValue({ data: { released_cents: 50025, order_summary: released }, error: null });
    const props = open();
    fireEvent.change(screen.getByLabelText(/^Amount to release/), { target: { value: '500.25' } });
    fireEvent.change(reason(), { target: { value: '  taken on the wrong order ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Release $500.25' }));
    await waitFor(() => expect(props.onSaved).toHaveBeenCalledWith(released, 50025));
    expect(releaseCalls()).toEqual([{
      p_order_id: 'o1', p_prepay_credit_id: 'credit-1001', p_amount_cents: 50025, p_note: 'taken on the wrong order',
      p_performed_by: 'user-1', p_idempotency_key: expect.stringMatching(/\S/),
    }]);
    expect(H.toast).toHaveBeenCalledWith('success', 'Released $500.25 to customer prepay');
  });

  it('a lost reply freezes the amount and the reason: the retry resends them under the same key, whatever is still held', async () => {
    H.rpc.mockRejectedValueOnce(lost()).mockResolvedValueOnce({ data: { released_cents: 188064, order_summary: released }, error: null });
    const props = open();
    fireEvent.change(reason(), { target: { value: 'wrong order' } });
    fireEvent.click(screen.getByRole('button', { name: 'Release $1,880.64' }));
    expect(await screen.findByText(/may or may not have saved/)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Your last release of $1,880.64 got no answer.');
    expect(screen.queryByLabelText(/^Reason/)).not.toBeInTheDocument();
    // The re-read shows the release did save: nothing is held on the check any more. The held try is unchanged.
    props.retarget({ ...target, stillHeldCents: 0 });
    expect(screen.queryByText(/Only \$0\.00 is still held/)).not.toBeInTheDocument();
    // Nor can another dialog on the order enter a new one meanwhile.
    fireEvent.click(screen.getByRole('button', { name: 'Reopen move' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Your last release of $1,880.64 got no answer.');
    fireEvent.click(resend('release'));
    await waitFor(() => expect(props.onSaved).toHaveBeenCalledWith(null, 188064));
    expect(releaseCalls()[1]).toEqual(releaseCalls()[0]);
  });

  it('while a release is in flight the amount and the reason are locked', async () => {
    H.rpc.mockReturnValue(new Promise(() => {}));
    open();
    fireEvent.change(reason(), { target: { value: 'wrong order' } });
    fireEvent.click(screen.getByRole('button', { name: 'Release $1,880.64' }));
    await screen.findByRole('button', { name: 'Saving…' });
    expect(reason()).toBeDisabled();
    expect(screen.getByLabelText(/^Amount to release/)).toBeDisabled();
  });

  it('leaves the original amount out when the hold line does not carry it', () => {
    open().retarget({ ...target, creditAmountCents: null });
    expect(screen.queryByText('Check amount')).not.toBeInTheDocument();
    expect(screen.getByText('Still held on it')).toBeInTheDocument();
  });

  it('a try that got no answer, or a deadlock, keeps its key for the retry; a changed entry gets a new one', async () => {
    H.rpc.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({ data: null, error: { code: '40P01', message: 'deadlock detected' } })
      .mockResolvedValue({ data: null, error: { code: '40P01', message: 'deadlock detected' } });
    const props = open();
    fireEvent.change(reason(), { target: { value: 'wrong order' } });
    fireEvent.click(screen.getByRole('button', { name: 'Release $1,880.64' }));
    expect(await screen.findByText(/may or may not have saved/)).toBeInTheDocument();
    // A deadlock on the resend is not an answer for the first try: it stays held, under its key.
    fireEvent.click(resend('release'));
    expect(await screen.findByText('This try did not go through, so what happened to the first one is still not known. Someone else was saving this customer at the same moment. Try again.')).toBeInTheDocument();
    // The deadlock says what became of the resend only: the first try may have saved.
    expect(screen.getByRole('dialog')).not.toHaveTextContent(/nothing was saved/i);
    expect(screen.queryByLabelText(/^Reason/)).not.toBeInTheDocument();
    fireEvent.click(resend('release'));
    await waitFor(() => expect(releaseCalls()).toHaveLength(3));
    const keys = releaseCalls().map((c) => c.p_idempotency_key);
    expect(new Set(keys).size).toBe(1);
    expect(props.onRefused).toHaveBeenCalled();
    expect(props.onSaved).not.toHaveBeenCalled();
  });

  it('a first try refused by a deadlock keeps its key; a changed entry gets a new one', async () => {
    H.rpc.mockResolvedValue({ data: null, error: { code: '40P01', message: 'deadlock detected' } });
    open();
    fireEvent.change(reason(), { target: { value: 'wrong order' } });
    fireEvent.click(screen.getByRole('button', { name: 'Release $1,880.64' }));
    await screen.findByText(/Someone else was saving/);
    fireEvent.click(screen.getByRole('button', { name: 'Release $1,880.64' }));
    await waitFor(() => expect(releaseCalls()).toHaveLength(2));
    const keys = releaseCalls().map((c) => c.p_idempotency_key);
    expect(keys[1]).toBe(keys[0]);
    await screen.findByText(/Someone else was saving/);
    fireEvent.change(reason(), { target: { value: 'wrong amount' } });
    fireEvent.click(screen.getByRole('button', { name: 'Release $1,880.64' }));
    await waitFor(() => expect(releaseCalls()).toHaveLength(3));
    expect(releaseCalls()[2].p_idempotency_key).not.toBe(keys[0]);
  });

  it.each([
    ['RELEASE_MORE_THAN_HELD: $900.00 of this payment is held for order ORD-2231; $1,880.64 was asked for', 'Nothing was saved. Only $900.00 is still held on this payment. Enter $900.00 or less.'],
    ['NOTE_REQUIRED: say why this payment is being released from the order', 'Nothing was saved. Say why, in a few words.'],
    ['INSUFFICIENT_ROLE', 'Nothing was saved. Only an admin or Office user can release a payment from an order.'],
    ['Date 2026-12-24 falls in closed accounting period (2026-12-01 to 2026-12-31)', 'December 2026 is closed. Nothing was saved. An admin can reopen it under Month-End. Then release it again.'],
  ])("the database's refusal shows in the dialog: %s", async (message, shown) => {
    H.rpc.mockResolvedValue({ data: null, error: { code: 'P0001', message } });
    const props = open();
    fireEvent.change(reason(), { target: { value: 'wrong order' } });
    fireEvent.click(screen.getByRole('button', { name: 'Release $1,880.64' }));
    expect(await screen.findByText(shown)).toBeInTheDocument();
    expect(reason().value).toBe('wrong order');
    expect(props.onRefused).toHaveBeenCalledTimes(1);
  });

  it('prepay with no check number is named as customer prepay', () => {
    const idem = renderHook(() => useIdempotencyKey('release_order_deposit_test', 'user-1')).result.current;
    render(<ReleaseOrderDepositDialog order={order} customerName="ZZ Test Farms (fake)" userId="user-1" pay={payOf().pay} slot={{ pending: null, hold: vi.fn(), clear: vi.fn() }} idem={idem} onClose={vi.fn()} onSaved={vi.fn()}
      target={{ ...target, from: 'Customer prepay', isCheck: false }} />);
    expect(screen.getByText('From').nextSibling).toHaveTextContent('Customer prepay · Dec 24, 2026');
    expect(screen.getByText('Prepay amount').nextSibling).toHaveTextContent('$4,701.59');
  });
});

describe('a save that got no answer is held for the order, above the dialogs (Sol r3 HIGH 3, MED 11)', () => {
  const moved = { ...summary, held_cents: 125000, balance_cents: 345159, free_prepay_cents: 0 };
  const moveCalls = () => H.rpc.mock.calls.filter(([name]) => name === 'move_prepay_to_order').map(([, args]) => args);
  const pendingText = 'Your last move of $1,250.00 got no answer. Find out what happened before entering another.';

  it('Cancel and reopen shows it with one action that resends it under the same key; no other dialog can enter a new one', async () => {
    H.rpc.mockRejectedValueOnce(lost()).mockResolvedValueOnce({ data: { moved_cents: 125000, order_summary: moved }, error: null });
    const props = setup(UseCustomerPrepayDialog);
    fireEvent.click(screen.getByRole('button', { name: 'Move $1,250.00 to this order' }));
    expect(await screen.findByText(pendingText)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // The page re-read the payments meanwhile: the move may have saved.
    props.refresh({ ...summary, free_prepay_cents: 20000 });
    for (const other of ['take', 'move']) {
      fireEvent.click(screen.getByRole('button', { name: `Reopen ${other}` }));
      expect(screen.getByRole('dialog')).toHaveTextContent(pendingText);
      expect(screen.queryByLabelText(/^Amount/)).not.toBeInTheDocument();
      expect(screen.getAllByRole('button').filter((b) => b.closest('[role="dialog"]') && b.textContent && b.textContent !== 'Cancel').map((b) => b.textContent))
        .toEqual(['Send the same move again']);
    }
    fireEvent.click(resend('move'));
    await waitFor(() => expect(props.onSaved).toHaveBeenCalledWith(null, undefined));
    expect(moveCalls()).toHaveLength(2);
    expect(moveCalls()[1]).toEqual(moveCalls()[0]);
    expect(H.toast).toHaveBeenCalledWith('success', 'Moved $1,250.00 of customer prepay to ORD-2231');
  });

  it('a retry refused before the key is looked up (a lost session) does not decide it; a refusal after it does', async () => {
    H.rpc.mockRejectedValueOnce(lost())
      .mockResolvedValueOnce({ data: null, error: { code: 'PGRST301', message: 'JWT expired' } })
      .mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'AUTH_REQUIRED' } })
      .mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'PREPAY_NOT_ENOUGH: this customer has $200.00 of prepay free to use; $1,250.00 was asked for' } });
    setup(UseCustomerPrepayDialog);
    fireEvent.click(screen.getByRole('button', { name: 'Move $1,250.00 to this order' }));
    await screen.findByText(pendingText);
    for (const n of [2, 3]) {
      fireEvent.click(resend('move'));
      await waitFor(() => expect(moveCalls()).toHaveLength(n));
      await waitFor(() => expect(resend('move')).toBeEnabled());
      expect(screen.getByText(pendingText)).toBeInTheDocument();
      expect(screen.queryByLabelText(/^Amount/)).not.toBeInTheDocument();
    }
    fireEvent.click(resend('move'));
    expect(await screen.findByText(/Nothing was saved\. Only \$200\.00 of customer prepay is available/)).toBeInTheDocument();
    expect(screen.queryByText(pendingText)).not.toBeInTheDocument();
    expect(amount()).toBeEnabled();
    expect(new Set(moveCalls().map((c) => c.p_idempotency_key)).size).toBe(1);
  });
});

describe('follows the figures while nothing is typed (Sol r3 MED 12)', () => {
  it('an untouched amount follows a re-read; a typed one stays and is checked against the new limit', () => {
    const props = setup(UseCustomerPrepayDialog);
    expect(amount().value).toBe('1250.00');
    props.refresh({ ...summary, free_prepay_cents: 50000 });
    expect(amount().value).toBe('500.00');
    fireEvent.change(amount(), { target: { value: '400' } });
    props.refresh({ ...summary, free_prepay_cents: 30000 });
    expect(amount().value).toBe('400');
    expect(screen.getByRole('alert')).toHaveTextContent('Only $300.00 of customer prepay is available. Enter $300.00 or less.');
    fireEvent.click(screen.getByRole('button', { name: 'Move to this order' }));
    expect(H.rpc).not.toHaveBeenCalled();
  });
  it("Take's amount follows what is still to collect until it is typed", () => {
    const props = setup(TakeOrderPaymentDialog);
    props.refresh({ ...summary, balance_cents: 40000 });
    expect(amount().value).toBe('400.00');
  });
});

describe('Take payment: the check number and Record Anyway (round 6, Sol r3 MED 15, LOW 17)', () => {
  const details = JSON.stringify({ match_token: 'tok-9', match_count: 1,
    matches: [{ kind: 'prepay_check', payment_date: '2026-12-18', total_cents: 150000, matched_number: '1001', shown_number: '1001', shown_differs: false }] });
  const duplicate = { data: null, error: { code: 'P0001', message: 'DUPLICATE_CHECK_RECEIPT: same', details } };
  const saved = { data: { receipt_credit_id: 'c1', held_cents: 470159, extra_to_prepay_cents: 0, order_summary: after }, error: null };

  it('a check number with no letter or digit is refused on the page, in the database\'s words', () => {
    setup(TakeOrderPaymentDialog);
    fireEvent.change(checkNumber(), { target: { value: ' -- # ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Take $4,701.59' }));
    expect(screen.getByText('Enter the check number (letters or digits).')).toHaveAttribute('role', 'alert');
    expect(H.rpc).not.toHaveBeenCalled();
  });

  it('Record Anyway sends the warned try: the same notes, day and key', async () => {
    H.rpc.mockResolvedValueOnce(duplicate).mockResolvedValueOnce(saved);
    const props = setup(TakeOrderPaymentDialog);
    fireEvent.change(checkNumber(), { target: { value: '1001' } });
    fireEvent.change(screen.getByLabelText(/^Notes/), { target: { value: 'at the counter' } });
    fireEvent.click(screen.getByRole('button', { name: 'Take $4,701.59' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Record Anyway' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Record Anyway' }));
    await waitFor(() => expect(props.onSaved).toHaveBeenCalledWith(after, undefined));
    expect(takeCalls()[1]).toEqual({ ...takeCalls()[0], p_confirm_duplicate_token: 'tok-9' });
  });

  it('Record Anyway after midnight in Chicago is dated the new day: the database takes no other date, and asks again', async () => {
    const again = { data: null, error: { ...duplicate.error, details: details.replace('tok-9', 'tok-10') } };
    H.rpc.mockResolvedValueOnce(duplicate).mockResolvedValueOnce(again).mockResolvedValueOnce(saved);
    const props = setup(TakeOrderPaymentDialog);
    fireEvent.change(checkNumber(), { target: { value: '1001' } });
    fireEvent.click(screen.getByRole('button', { name: 'Take $4,701.59' }));
    await screen.findByRole('button', { name: 'Record Anyway' });
    H.today = '2026-12-25';
    for (const n of [2, 3]) {
      fireEvent.click(await screen.findByRole('button', { name: 'Record Anyway' }));
      fireEvent.click(screen.getByRole('button', { name: 'Confirm Record Anyway' }));
      await waitFor(() => expect(takeCalls()).toHaveLength(n));
    }
    await waitFor(() => expect(props.onSaved).toHaveBeenCalledWith(after, undefined));
    expect(takeCalls().map((c) => c.p_payment_date)).toEqual(['2026-12-24', '2026-12-25', '2026-12-25']);
    expect(takeCalls()[1].p_idempotency_key).not.toBe(takeCalls()[0].p_idempotency_key);
    expect(takeCalls()[2]).toEqual({ ...takeCalls()[1], p_confirm_duplicate_token: 'tok-10' });
  });

  it('editing away from the warning and back is a new try: the old warning does not return', async () => {
    H.rpc.mockResolvedValue(duplicate);
    setup(TakeOrderPaymentDialog);
    fireEvent.change(checkNumber(), { target: { value: '1001' } });
    fireEvent.click(screen.getByRole('button', { name: 'Take $4,701.59' }));
    await screen.findByRole('button', { name: 'Record Anyway' });
    fireEvent.change(screen.getByLabelText(/^Notes/), { target: { value: 'second check' } });
    fireEvent.change(screen.getByLabelText(/^Notes/), { target: { value: '' } });
    expect(screen.queryByRole('button', { name: 'Record Anyway' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Take $4,701.59' })).not.toHaveAttribute('aria-disabled');
  });

  it('editing the notes after the warning is a new try: the warning goes', async () => {
    H.rpc.mockResolvedValue(duplicate);
    setup(TakeOrderPaymentDialog);
    fireEvent.change(checkNumber(), { target: { value: '1001' } });
    fireEvent.click(screen.getByRole('button', { name: 'Take $4,701.59' }));
    await screen.findByRole('button', { name: 'Record Anyway' });
    fireEvent.change(screen.getByLabelText(/^Notes/), { target: { value: 'second check' } });
    expect(screen.queryByRole('button', { name: 'Record Anyway' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Take $4,701.59' })).not.toHaveAttribute('aria-disabled');
  });

  it('a save answered after the order was left says nothing: no toast on the next order', async () => {
    let answer!: (v: unknown) => void;
    H.rpc.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const props = setup(TakeOrderPaymentDialog);
    fireEvent.change(checkNumber(), { target: { value: '1001' } });
    fireEvent.click(screen.getByRole('button', { name: 'Take $4,701.59' }));
    await waitFor(() => expect(takeCalls()).toHaveLength(1));
    props.left();
    answer(saved);
    await new Promise((r) => setTimeout(r, 20));
    expect(H.toast).not.toHaveBeenCalled();
    expect(props.onSaved).not.toHaveBeenCalled();
  });
});

describe('screen polish (design board t13, revised fallback)', () => {
  const closed: OrderDepositSummary = { ...summary, order_state: 'closed', order_open: false, balance_cents: 0 };

  it('Take payment left open while the order closes: the closed-order sentence, its button off', () => {
    const props = setup(TakeOrderPaymentDialog);
    props.refresh(closed);
    expect(screen.getByRole('alert')).toHaveTextContent('This order is closed. Record payments on its invoice. Nothing was saved.');
    expect(checkNumber()).toBeDisabled();
    // The route line belongs to an order that can take the check.
    expect(screen.queryByText('The whole check goes to customer prepay.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Take payment' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Take payment' })).toHaveAttribute('aria-describedby', 'order-payment-refused');
    cleanup();
    setup(TakeOrderPaymentDialog).refresh({ ...closed, order_state: 'cancelled' });
    expect(screen.getByRole('alert')).toHaveTextContent('This order is cancelled. Nothing was saved.');
  });

  it('Use customer prepay left open while the order closes: the closed-order sentence, its button off', () => {
    const props = setup(UseCustomerPrepayDialog);
    props.refresh(closed);
    expect(screen.getByRole('alert')).toHaveTextContent('This order is closed. Record payments on its invoice. Nothing was saved.');
    expect(screen.queryByText(/This order only needs/)).not.toBeInTheDocument();
    expect(amount()).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move to this order' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('Take payment says first that the money is held until someone releases it', () => {
    setup(TakeOrderPaymentDialog);
    expect(screen.getByText(/^The money is held for this order until someone releases it\. Cash, ACH/)).toBeInTheDocument();
  });

  it('a closed month is said, and the entry can still be changed and sent again: an admin can reopen the month', async () => {
    H.rpc.mockResolvedValue({ data: null, error: { code: 'P0001', message: 'Date 2026-12-24 falls in closed accounting period (2026-12-01 to 2026-12-31)' } });
    setup(UseCustomerPrepayDialog);
    fireEvent.click(screen.getByRole('button', { name: 'Move $1,250.00 to this order' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('December 2026 is closed.');
    expect(amount()).toBeEnabled();
    fireEvent.change(amount(), { target: { value: '300' } });
    fireEvent.click(screen.getByRole('button', { name: 'Move $300.00 to this order' }));
    await waitFor(() => expect(H.rpc).toHaveBeenCalledTimes(2));
  });

  it('refused because the order closed, and the refresh failed: Retry can be pressed', async () => {
    H.rpc.mockResolvedValue({ data: null, error: { code: 'P0001', message: 'ORDER_NOT_OPEN: order ORD-2231 is closed and cannot take a payment' } });
    const props = setup(TakeOrderPaymentDialog);
    fireEvent.change(checkNumber(), { target: { value: '1001' } });
    fireEvent.click(screen.getByRole('button', { name: 'Take $4,701.59' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This order is closed.');
    props.refresh(summary, { fresh: false, stale: true });
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled();
    // Also once a read has said it is closed, and the next one failed.
    props.refresh({ ...summary, order_open: false, order_state: 'closed' }, { fresh: false, stale: true });
    expect(checkNumber()).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled();
  });
});

describe('a save with no answer past the server\'s 24-hour receipt window (outside review)', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('timed from the send, it can be sent again until an hour before the 24 hours; after, it says to check the order and Close clears it', async () => {
    const start = 1_800_000_000_000;
    const hour = 60 * 60 * 1000;
    const now = vi.spyOn(Date, 'now').mockReturnValue(start);
    let fail: (e: unknown) => void = () => {};
    H.rpc.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    const props = setup(TakeOrderPaymentDialog);
    fireEvent.change(checkNumber(), { target: { value: '1001' } });
    fireEvent.click(screen.getByRole('button', { name: 'Take $4,701.59' }));
    // The failure comes back an hour after the request went out: the clock started at the send.
    now.mockReturnValue(start + hour);
    fail(lost());
    await screen.findByRole('button', { name: 'Send the same payment again' });
    // Reopening (another dialog, then this one) draws it again at the new time.
    now.mockReturnValue(start + 23 * hour - 1);
    fireEvent.click(screen.getByRole('button', { name: 'Reopen move' }));
    expect(screen.getByRole('button', { name: 'Send the same payment again' })).toBeInTheDocument();
    now.mockReturnValue(start + 23 * hour + 1);
    fireEvent.click(screen.getByRole('button', { name: 'Reopen take' }));
    expect(screen.queryByRole('button', { name: 'Send the same payment again' })).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('This entry was sent about a day ago and got no answer. Check the list on the order and the customer\'s prepay before entering it again.');
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1) as HTMLElement);
    expect(props.onClose).toHaveBeenCalled();
    // The slot is clear: the form is back.
    fireEvent.click(screen.getByRole('button', { name: 'Reopen take' }));
    expect(checkNumber()).toBeInTheDocument();
    expect(H.rpc).toHaveBeenCalledTimes(1);
  });

  it('after Close, the same entry made again is a new one with its own key, not a replay of the old answer', async () => {
    const start = 1_800_000_000_000;
    const now = vi.spyOn(Date, 'now').mockReturnValue(start);
    H.rpc.mockRejectedValueOnce(lost()).mockResolvedValue({ data: { moved_cents: 125000, order_summary: after }, error: null });
    setup(UseCustomerPrepayDialog);
    fireEvent.click(screen.getByRole('button', { name: 'Move $1,250.00 to this order' }));
    await screen.findByRole('button', { name: 'Send the same move again' });
    now.mockReturnValue(start + 23.5 * 60 * 60 * 1000);
    fireEvent.click(screen.getByRole('button', { name: 'Reopen take' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1) as HTMLElement);
    fireEvent.click(screen.getByRole('button', { name: 'Reopen move' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move $1,250.00 to this order' }));
    await waitFor(() => expect(H.rpc).toHaveBeenCalledTimes(2));
    expect(H.rpc.mock.calls[1][1].p_idempotency_key).not.toBe(H.rpc.mock.calls[0][1].p_idempotency_key);
  });

  it('a window left open past the limit sends nothing when its resend is pressed', async () => {
    const start = 1_800_000_000_000;
    const now = vi.spyOn(Date, 'now').mockReturnValue(start);
    H.rpc.mockRejectedValueOnce(lost());
    setup(TakeOrderPaymentDialog);
    fireEvent.change(checkNumber(), { target: { value: '1001' } });
    fireEvent.click(screen.getByRole('button', { name: 'Take $4,701.59' }));
    const again = await screen.findByRole('button', { name: 'Send the same payment again' });
    now.mockReturnValue(start + 23 * 60 * 60 * 1000 + 1);
    fireEvent.click(again);
    expect(await screen.findByText(/^This entry was sent about a day ago and got no answer\./)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send the same payment again' })).not.toBeInTheDocument();
    expect(H.rpc).toHaveBeenCalledTimes(1);
  });
});

