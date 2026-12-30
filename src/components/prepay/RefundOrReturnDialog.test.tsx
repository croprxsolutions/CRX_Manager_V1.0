/**
 * RefundOrReturnDialog (M9 screens, design v73): one admin dialog with two choices, the refund form with its
 * errors and confirm, and the returned-check picker with its two dates and "what happens".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReturnableCheck } from '../../lib/m9Reversals';

const H = vi.hoisted(() => ({ rpc: vi.fn(), toast: vi.fn(), basics: vi.fn(), checks: vi.fn(), effect: vi.fn(), one: vi.fn(), held: vi.fn() }));

vi.mock('../../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../../lib/db')>('../../lib/db');
  return { ...actual, supabase: { rpc: H.rpc } };
});
vi.mock('../../lib/m9Reversals', async () => {
  const actual = await vi.importActual<typeof import('../../lib/m9Reversals')>('../../lib/m9Reversals');
  return { ...actual, loadDialogBasics: H.basics, loadReturnableChecks: H.checks, loadReturnEffect: H.effect, loadReturnableCheck: H.one };
});
vi.mock('../../lib/orderDeposits', async () => {
  const actual = await vi.importActual<typeof import('../../lib/orderDeposits')>('../../lib/orderDeposits');
  return { ...actual, loadOrderDepositsHeld: H.held };
});
vi.mock('../../lib/dateUtils', async () => {
  const actual = await vi.importActual<typeof import('../../lib/dateUtils')>('../../lib/dateUtils');
  return { ...actual, todayInBusinessTz: () => '2026-11-23' };
});
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'admin-1', role: 'admin' } }) }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));

import RefundOrReturnDialog from './RefundOrReturnDialog';

const check = (extra: Partial<ReturnableCheck>): ReturnableCheck => ({
  allocationSetId: 'set-6107', creditId: null, customerId: 'c1', number: '6107', date: '2026-09-15', amountCents: 170000,
  prepayCheck: false, meta: 'Paid INV-20290 $1,200.00 · created Fall 2026 prepay $500.00', closedMonth: true, disabledReason: null, ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  // T1.3: nothing held for orders unless a test says so.
  H.held.mockResolvedValue([]);
  H.basics.mockResolvedValue({
    credits: [
      { id: 'k-fall', label: 'Fall 2026 prepay', balance_cents: 30000, created_at: '2026-09-15T15:00:00Z' },
      { id: 'k-spring', label: 'Spring 2026 prepay', balance_cents: 20000, created_at: '2026-03-02T15:00:00Z' },
    ],
    closed: [{ period_start: '2026-10-01', period_end: '2026-10-31' }, { period_start: '2026-09-01', period_end: '2026-09-30' }],
    owesCents: 324000,
  });
  H.checks.mockResolvedValue([
    check({ allocationSetId: 'set-6311', number: '6311', date: '2026-11-10', amountCents: 90000, meta: 'Paid INV-20512 $900.00', closedMonth: false }),
    check({ allocationSetId: null, creditId: 'k-6230', number: '6230', date: '2026-10-14', amountCents: 40000, prepayCheck: true, meta: 'Fall 2026 prepay $400.00', disabledReason: 'Already returned Nov 3' }),
    check({}),
    check({ allocationSetId: null, creditId: 'k-5521', number: '5521', date: '2026-03-02', amountCents: 100000, prepayCheck: true, meta: 'Spring 2026 prepay $1,000.00 ($200.00 left)', closedMonth: false }),
  ]);
  H.effect.mockResolvedValue({
    invoices: [
      { id: 'i-290', number: 'INV-20290', cents: 120000, dueDate: '2026-10-15', overdue: true, viaPrepay: null, paidOn: null },
      { id: 'i-311', number: 'INV-20311', cents: 20000, dueDate: '2026-12-02', overdue: false, viaPrepay: 'Fall 2026 prepay', paidOn: '2026-10-02' },
    ],
    prepayRemovedCents: 30000, removedLabel: 'Fall 2026 prepay', totalCents: 170000,
  });
});
afterEach(cleanup);

const open = (props: Partial<Parameters<typeof RefundOrReturnDialog>[0]> = {}) => {
  const onRecorded = vi.fn();
  render(<RefundOrReturnDialog open onClose={vi.fn()} onRecorded={onRecorded} customerId="c1" farmName="Prairie Ridge Farms" {...props} />);
  return { onRecorded };
};

describe('RefundOrReturnDialog: the two choices', () => {
  it('opens on the two choices with no form and no Continue step', async () => {
    open();
    expect(await screen.findByText('Prairie Ridge Farms · prepay available $500.00')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Refund paid outside CRX/ })).not.toBeChecked();
    expect(screen.getByRole('radio', { name: /Check came back \(bounced\)/ })).not.toBeChecked();
    expect(screen.queryByLabelText(/^Amount/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Continue/ })).not.toBeInTheDocument();
    expect(screen.getByText('Pick what happened to see the form')).toBeInTheDocument();
  });

  it('picking a refund opens its form right below, today and oldest first by default', async () => {
    open();
    fireEvent.click(await screen.findByRole('radio', { name: /Refund paid outside CRX/ }));
    expect(screen.getByLabelText(/^Amount/)).toBeInTheDocument();
    expect(screen.getByText('Up to $500.00 available')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Oldest prepay first/ })).toBeChecked();
  });
});

describe('RefundOrReturnDialog: refund paid outside CRX', () => {
  it('refuses before saving: over the available prepay, and a reason is required', async () => {
    open();
    fireEvent.click(await screen.findByRole('radio', { name: /Refund paid outside CRX/ }));
    fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value: '650' } });
    fireEvent.change(screen.getByLabelText(/^Reference/), { target: { value: 'QuickBooks check 1057' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record refund…' }));
    expect(screen.getByText('More than the $500.00 available.')).toBeInTheDocument();
    expect(screen.getByText('Add a reason. It shows in the prepay history.')).toBeInTheDocument();
    expect(screen.getByText('Fix the 2 fields above to continue')).toBeInTheDocument();
    expect(screen.queryByText(/Record a .* refund\?/)).not.toBeInTheDocument();
    expect(H.rpc).not.toHaveBeenCalled();
  });

  it('refuses a negative amount with its own message and never reaches the confirm (#4048)', async () => {
    open();
    fireEvent.click(await screen.findByRole('radio', { name: /Refund paid outside CRX/ }));
    fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value: '-100' } });
    fireEvent.change(screen.getByLabelText(/^Reference/), { target: { value: 'QuickBooks check 1057' } });
    fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: 'Grower overpaid' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record refund…' }));
    expect(screen.getByText('Enter a positive amount, such as $125.00.')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(H.rpc).not.toHaveBeenCalled();
  });

  it('shows the oldest-first draw and the balance change, confirms, then records the refund', async () => {
    H.rpc.mockResolvedValue({ data: { reversal_id: 'r1', amount_cents: 30000, prepay_balance_cents: 20000 }, error: null });
    const { onRecorded } = open();
    fireEvent.click(await screen.findByRole('radio', { name: /Refund paid outside CRX/ }));
    fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value: '300' } });
    fireEvent.change(screen.getByLabelText(/^Reference/), { target: { value: 'QuickBooks check 1057' } });
    fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: 'Grower overpaid for spring' } });
    expect(screen.getByText('Spring 2026 prepay $200.00, then Fall 2026 prepay $100.00')).toBeInTheDocument();
    expect(screen.getByTestId('refund-summary')).toHaveTextContent('Prepay $500.00 → $200.00');

    fireEvent.click(screen.getByRole('button', { name: 'Record refund…' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(within(confirm).getByText('Record a $300.00 refund?')).toBeInTheDocument();
    expect(within(confirm).getByText('Nov 23, 2026')).toBeInTheDocument();
    expect(within(confirm).getByText('Check · QuickBooks check 1057')).toBeInTheDocument();
    fireEvent.click(within(confirm).getByRole('button', { name: 'Record refund' }));

    await waitFor(() => expect(H.rpc).toHaveBeenCalledWith('record_outside_refund', expect.objectContaining({
      p_customer_id: 'c1', p_amount_cents: 30000, p_paid_on: '2026-11-23', p_reference: 'QuickBooks check 1057',
      p_reason: 'Grower overpaid for spring (paid by Check)', p_performed_by: 'admin-1', p_allow_duplicate_reference: false,
    })));
    expect(H.rpc.mock.calls[0][1].p_credit_id).toBeUndefined();
    expect(H.rpc.mock.calls[0][1].p_idempotency_key).toEqual(expect.any(String));
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('success', 'Refund of $300.00 recorded. Prepay is now $200.00.'));
    expect(onRecorded).toHaveBeenCalled();
  });

  it('a refund of prepay held for an order is refused in the database\'s words, not a generic error (T1.3)', async () => {
    H.rpc.mockResolvedValue({ data: null, error: { code: '23514', message: 'ORDER_DEPOSIT_HELD: this prepay is held for order ORD-2231 ($300.00 held); $0.00 would be left on the credit. Release it on the order first, or pick another credit.' } });
    const { onRecorded } = open();
    fireEvent.click(await screen.findByRole('radio', { name: /Refund paid outside CRX/ }));
    fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value: '300' } });
    fireEvent.change(screen.getByLabelText(/^Reference/), { target: { value: 'QuickBooks check 1057' } });
    fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: 'Grower overpaid for spring' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record refund…' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Record refund' }));
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('error',
      'Nothing was saved. This prepay is held for order ORD-2231 ($300.00 held). Release it on the order first, or pick another credit.'));
    expect(onRecorded).not.toHaveBeenCalled();
  });

  it('"A credit I pick" with no credit picked is refused, never drawn oldest first (Sol r1 H1)', async () => {
    open();
    fireEvent.click(await screen.findByRole('radio', { name: /Refund paid outside CRX/ }));
    fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value: '100' } });
    fireEvent.change(screen.getByLabelText(/^Reference/), { target: { value: 'QB 1' } });
    fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: 'why' } });
    fireEvent.click(screen.getByRole('radio', { name: 'A credit I pick' }));
    fireEvent.click(screen.getByRole('button', { name: 'Record refund…' }));
    expect(screen.getByText('Pick the credit to take it from.')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('entering the same refund again, even after closing the dialog, sends the same retry key (Sol r3 H2)', async () => {
    H.rpc.mockResolvedValue({ data: null, error: { message: 'NETWORK: the reply was lost' } });
    const fill = async (amount: string) => {
      fireEvent.click(await screen.findByRole('radio', { name: /Refund paid outside CRX/ }));
      fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value: amount } });
      fireEvent.change(screen.getByLabelText(/^Reference/), { target: { value: 'QuickBooks check 1057' } });
      fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: 'Grower overpaid' } });
      fireEvent.click(screen.getByRole('button', { name: 'Record refund…' }));
      fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Record refund' }));
      await waitFor(() => expect(H.toast).toHaveBeenCalled());
      H.toast.mockClear();
    };
    const first = render(<RefundOrReturnDialog open onClose={vi.fn()} onRecorded={vi.fn()} customerId="c1" farmName="Prairie Ridge Farms" />);
    await fill('300');
    first.unmount();
    render(<RefundOrReturnDialog open onClose={vi.fn()} onRecorded={vi.fn()} customerId="c1" farmName="Prairie Ridge Farms" />);
    await fill('300');
    expect(H.rpc).toHaveBeenCalledTimes(2);
    const [a, b] = H.rpc.mock.calls.map((c) => c[1].p_idempotency_key);
    expect(b).toBe(a);
    expect(a).toMatch(/^record_outside_refund:admin-1:[0-9a-f]{16}$/);
    cleanup();
    render(<RefundOrReturnDialog open onClose={vi.fn()} onRecorded={vi.fn()} customerId="c1" farmName="Prairie Ridge Farms" />);
    await fill('301');
    expect(H.rpc.mock.calls[2][1].p_idempotency_key).not.toBe(a);
  });

  it('asks before recording a second refund with the same reference', async () => {
    H.rpc.mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'REFUND_DUPLICATE_REFERENCE: a refund with reference "x" is already recorded' } })
      .mockResolvedValueOnce({ data: { reversal_id: 'r2', amount_cents: 1000, prepay_balance_cents: 49000 }, error: null });
    open();
    fireEvent.click(await screen.findByRole('radio', { name: /Refund paid outside CRX/ }));
    fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText(/^Reference/), { target: { value: 'QB 1' } });
    fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: 'second check' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record refund…' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Record refund' }));
    const again = await screen.findByRole('button', { name: 'Record a second refund' });
    expect(screen.getByText(/already recorded for this customer/)).toBeInTheDocument();
    fireEvent.click(again);
    await waitFor(() => expect(H.rpc).toHaveBeenLastCalledWith('record_outside_refund', expect.objectContaining({ p_allow_duplicate_reference: true })));
    // A second refund the admin confirmed gets its own fresh key, never the first refund's (Sol r3 H2).
    expect(H.rpc.mock.calls[1][1].p_idempotency_key).not.toBe(H.rpc.mock.calls[0][1].p_idempotency_key);
  });

  it('the duplicate go-ahead is taken back when the refund changes (Sol r1 H3)', async () => {
    H.rpc.mockResolvedValue({ data: null, error: { code: 'P0001', message: 'REFUND_DUPLICATE_REFERENCE: already recorded' } });
    open();
    fireEvent.click(await screen.findByRole('radio', { name: /Refund paid outside CRX/ }));
    fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText(/^Reference/), { target: { value: 'QB 1' } });
    fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: 'second check' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record refund…' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Record refund' }));
    await screen.findByRole('button', { name: 'Record a second refund' });
    fireEvent.click(screen.getByRole('button', { name: 'Go back' }));
    fireEvent.change(await screen.findByLabelText(/^Reason/), { target: { value: 'a different reason' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record refund…' }));
    expect(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Record refund' })).toBeInTheDocument();
    expect(screen.queryByText(/already recorded for this customer/)).not.toBeInTheDocument();
  });
});

describe('RefundOrReturnDialog: check came back', () => {
  it('lists checks with returned ones disabled, tagged prepay check and closed month', async () => {
    open();
    fireEvent.click(await screen.findByRole('radio', { name: /Check came back/ }));
    const r6230 = await screen.findByRole('radio', { name: /Check 6230/ });
    expect(r6230).toBeDisabled();
    expect(screen.getByText('Already returned Nov 3')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Check 5521/ })).toBeEnabled();
    expect(screen.getAllByText('Prepay check')).toHaveLength(2);
    expect(screen.getAllByText('Sep · closed month').length).toBeGreaterThan(0);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Find a check by number' }), { target: { value: '63' } });
    expect(screen.queryByRole('radio', { name: /Check 6107/ })).not.toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Check 6311/ })).toBeInTheDocument();
  });

  it('shows what happens, keeps the entry date today and records with the bank date', async () => {
    H.rpc.mockResolvedValue({ data: { reversal_id: 'r3', amount_cents: 170000, prepay_balance_cents: 20000 }, error: null });
    open();
    fireEvent.click(await screen.findByRole('radio', { name: /Check came back/ }));
    fireEvent.click(await screen.findByRole('radio', { name: /Check 6107/ }));
    expect(await screen.findByText('INV-20290 goes back to unpaid')).toBeInTheDocument();
    expect(screen.getByText('INV-20311 goes back to unpaid')).toBeInTheDocument();
    expect(screen.getByText('Overdue')).toBeInTheDocument();
    expect(screen.getByText('Remaining Fall 2026 prepay is removed')).toBeInTheDocument();
    expect(screen.getByText(/\$1,200\.00 \+ \$200\.00 \+ \$300\.00 · customer owes \$3,240\.00 → \$4,640\.00/)).toBeInTheDocument();
    expect(screen.getByTestId('entry-date')).toHaveTextContent('Nov 23, 2026 (today)');
    expect(screen.getByText('Always today. September stays closed.')).toBeInTheDocument();
    expect(screen.getByText('2 invoices back to unpaid · prepay −$300.00')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Record returned check…' }));
    expect(screen.getByText('Add a reason. It shows in the prepay history.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: 'Bank returned it: insufficient funds' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record returned check…' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(within(confirm).getByText('Return check 6107 ($1,700.00)?')).toBeInTheDocument();
    expect(within(confirm).getByText('September stays closed. Nothing in a closed month changes.')).toBeInTheDocument();
    fireEvent.click(within(confirm).getByRole('button', { name: 'Record returned check' }));
    await waitFor(() => expect(H.rpc).toHaveBeenCalledWith('record_returned_check', expect.objectContaining({
      p_allocation_set_id: 'set-6107', p_returned_date: '2026-11-23', p_reason: 'Bank returned it: insufficient funds', p_performed_by: 'admin-1',
    })));
  });

  it('keeps the picked check in the list while searching, and a reason does not carry into the other choice (Sol LOW)', async () => {
    open();
    fireEvent.click(await screen.findByRole('radio', { name: /Check came back/ }));
    fireEvent.click(await screen.findByRole('radio', { name: /Check 6107/ }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Find a check by number' }), { target: { value: '6311' } });
    expect(screen.getByRole('radio', { name: /Check 6107/ })).toBeChecked();
    fireEvent.change(await screen.findByLabelText(/^Reason/), { target: { value: 'Insufficient funds' } });
    fireEvent.click(screen.getByRole('radio', { name: /Refund paid outside CRX/ }));
    expect(screen.getByLabelText(/^Reason/)).toHaveValue('');
  });

  it('keeps Record returned check… disabled while What happens loads', async () => {
    let release!: (v: unknown) => void;
    H.effect.mockReturnValue(new Promise((r) => { release = r; }));
    open();
    fireEvent.click(await screen.findByRole('radio', { name: /Check came back/ }));
    fireEvent.click(await screen.findByRole('radio', { name: /Check 6107/ }));
    expect(screen.getByRole('button', { name: /Record returned check/ })).toBeDisabled();
    release({ invoices: [], prepayRemovedCents: 0, removedLabel: 'prepay', totalCents: 170000 });
    await waitFor(() => expect(screen.getByRole('button', { name: /Record returned check/ })).toBeEnabled());
  });

  it('opened from a payment line: the check is already picked, with no choice step and no list', async () => {
    H.one.mockResolvedValue(check({}));
    open({ allocationSetId: 'set-6107', fromLabel: 'INV-20290' });
    expect(await screen.findByText('Mark check as returned')).toBeInTheDocument();
    expect(screen.getByText('Prairie Ridge Farms · from INV-20290')).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: /Refund paid outside CRX/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    expect(await screen.findByText('INV-20290 goes back to unpaid')).toBeInTheDocument();
  });
});

describe('RefundOrReturnDialog: prepay held for orders (T1.3, outside review)', () => {
  const heldLine = (cents: string) => `${cents} of this customer's prepay is held for orders and cannot be refunded until it is released on the order.`;
  const refund = async () => fireEvent.click(await screen.findByRole('radio', { name: /Refund paid outside CRX/ }));
  const primary = () => screen.getByRole('button', { name: 'Record refund…' });

  it('all of it held: $0.00 can be refunded and the action is off, described by the held line', async () => {
    H.held.mockResolvedValue([{ order_id: 'o1', order_number: 'ORD-2231', held_cents: 50000, credits: [{ credit_id: 'k-fall', held_cents: 30000 }, { credit_id: 'k-spring', held_cents: 20000 }] }]);
    open();
    await refund();
    const line = (await screen.findByText(heldLine('$500.00'))).closest('p') as HTMLElement;
    expect(screen.getByText('Up to $0.00 available')).toBeInTheDocument();
    expect(primary()).toHaveAttribute('aria-disabled', 'true');
    expect(primary()).toHaveAttribute('aria-describedby', line.id);
    fireEvent.click(primary());
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('part held: the cap is the free total and the line says what is held', async () => {
    H.held.mockResolvedValue([{ order_id: 'o1', order_number: 'ORD-2231', held_cents: 20000, credits: [{ credit_id: 'k-fall', held_cents: 20000 }] }]);
    open();
    await refund();
    expect(await screen.findByText(heldLine('$200.00'))).toBeInTheDocument();
    expect(screen.getByText('Up to $300.00 available')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toHaveTextContent('prepay available $300.00');
    fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value: '400' } });
    fireEvent.click(primary());
    expect(screen.getByText('More than the $300.00 available.')).toBeInTheDocument();
    expect(primary()).not.toHaveAttribute('aria-disabled');
  });

  it('the draw hint uses the same capped figure as "Up to … available"', async () => {
    H.held.mockResolvedValue([{ order_id: 'o1', order_number: 'ORD-2231', held_cents: 20000, credits: [{ credit_id: 'k-fall', held_cents: 20000 }] }]);
    open();
    await refund();
    await screen.findByText(heldLine('$200.00'));
    expect(screen.getByText('Shows which credits are used once the amount is $300.00 or less')).toBeInTheDocument();
  });

  const fill = (amount: string) => {
    fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value: amount } });
    fireEvent.change(screen.getByLabelText(/^Reference/), { target: { value: 'QuickBooks check 1057' } });
    fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: 'Grower overpaid for spring' } });
  };

  it('until the held read answers no amount is called available and nothing can be recorded', async () => {
    let answer: (rows: unknown) => void = () => {};
    H.held.mockReturnValue(new Promise((r) => { answer = r; }));
    open();
    await refund();
    await waitFor(() => expect(H.basics).toHaveBeenCalled());
    fill('400');
    expect(screen.getByText('Checking what is held for orders…')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).not.toHaveTextContent('$500.00');
    expect(primary()).toBeDisabled();
    fireEvent.click(primary());
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    answer([{ order_id: 'o1', order_number: 'ORD-2231', held_cents: 20000, credits: [{ credit_id: 'k-fall', held_cents: 20000 }] }]);
    expect(await screen.findByText('Up to $300.00 available')).toBeInTheDocument();
    expect(primary()).not.toBeDisabled();
  });

  it('the oldest credit is held and a newer one is free: oldest first is refused before anything is sent, a picked free credit is not', async () => {
    H.held.mockResolvedValue([{ order_id: 'o1', order_number: 'ORD-2231', held_cents: 20000, credits: [{ credit_id: 'k-spring', held_cents: 20000 }] }]);
    H.rpc.mockResolvedValue({ data: { reversal_id: 'r1', amount_cents: 30000, prepay_balance_cents: 20000 }, error: null });
    open();
    await refund();
    await screen.findByText(heldLine('$200.00'));
    fill('300');
    expect(screen.queryByTestId('refund-summary')).not.toBeInTheDocument();
    expect(screen.queryByText(/Spring 2026 prepay \$200\.00/)).not.toBeInTheDocument();
    fireEvent.click(primary());
    expect(screen.getByText('Oldest first would take prepay that is held for orders. Pick a credit that is free, or release it on the order first.')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'A credit I pick' }));
    expect(screen.getByRole('option', { name: 'Spring 2026 prepay · $0.00 free, $200.00 held' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Credit to take it from'), { target: { value: 'k-fall' } });
    fireEvent.click(primary());
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Record refund' }));
    await waitFor(() => expect(H.rpc).toHaveBeenCalledWith('record_outside_refund', expect.objectContaining({ p_credit_id: 'k-fall', p_amount_cents: 30000 })));
  });

  it('oldest first can still use the free part of a credit that is partly held', async () => {
    H.held.mockResolvedValue([{ order_id: 'o1', order_number: 'ORD-2231', held_cents: 5000, credits: [{ credit_id: 'k-spring', held_cents: 5000 }] }]);
    open();
    await refund();
    await screen.findByText(heldLine('$50.00'));
    fill('150');
    expect(screen.getByText('Spring 2026 prepay $150.00')).toBeInTheDocument();
    fill('150.01');
    fireEvent.click(primary());
    expect(screen.getByText(/^Oldest first would take prepay that is held/)).toBeInTheDocument();
  });

  it('a picked credit is capped at what is free on it', async () => {
    H.held.mockResolvedValue([{ order_id: 'o1', order_number: 'ORD-2231', held_cents: 20000, credits: [{ credit_id: 'k-fall', held_cents: 20000 }] }]);
    open();
    await refund();
    await screen.findByText(heldLine('$200.00'));
    fireEvent.click(screen.getByRole('radio', { name: 'A credit I pick' }));
    fireEvent.change(screen.getByLabelText('Credit to take it from'), { target: { value: 'k-fall' } });
    fill('200');
    fireEvent.click(primary());
    expect(screen.getByText('More than the $100.00 available.')).toBeInTheDocument();
  });

  it('a refund that got no answer can be sent again after more was held: the same key finds out what happened', async () => {
    H.rpc.mockResolvedValueOnce({ data: null, error: { code: '', message: 'TypeError: Failed to fetch' } })
      // The first resend meets someone else's save: that says nothing about the first try either.
      .mockResolvedValueOnce({ data: null, error: { code: '40P01', message: 'deadlock detected' } })
      .mockResolvedValue({ data: { reversal_id: 'r1', amount_cents: 30000, prepay_balance_cents: 20000 }, error: null });
    const onRecorded = vi.fn();
    const dialog = (isOpen: boolean) => <RefundOrReturnDialog open={isOpen} onClose={vi.fn()} onRecorded={onRecorded} customerId="c1" farmName="ZZ Test Farms (fake)" />;
    const { rerender } = render(dialog(true));
    const enter = async () => {
      fireEvent.click(await screen.findByRole('radio', { name: /Refund paid outside CRX/ }));
      fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value: '300' } });
      fireEvent.change(screen.getByLabelText(/^Reference/), { target: { value: 'QuickBooks check 1057' } });
      fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: 'Grower overpaid' } });
    };
    await enter();
    fireEvent.click(screen.getByRole('button', { name: 'Record refund…' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Record refund' }));
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('error', expect.anything()));
    fireEvent.click(screen.getByRole('button', { name: 'Go back' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    rerender(dialog(false));
    // It had saved: $200.00 is left, and Office has held all of it for an order.
    H.basics.mockResolvedValue({ credits: [{ id: 'k-fall', label: 'Fall 2026 prepay', balance_cents: 20000, created_at: '2026-09-15T15:00:00Z' }], closed: [], owesCents: 0 });
    H.held.mockResolvedValue([{ order_id: 'o1', order_number: 'ORD-2231', held_cents: 20000, credits: [{ credit_id: 'k-fall', held_cents: 20000 }] }]);
    rerender(dialog(true));
    await enter();
    fireEvent.click(screen.getByRole('button', { name: 'Record refund…' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveTextContent('This refund was sent before and got no answer. Sending it again shows whether it saved; it is never saved twice.');
    expect(confirm).not.toHaveTextContent('-$');
    fireEvent.click(within(confirm).getByRole('button', { name: 'Record refund' }));
    await waitFor(() => expect(H.toast).toHaveBeenCalledTimes(2));
    // Another amount is a new refund: capped as before, and the unanswered one is still known.
    fireEvent.click(screen.getByRole('button', { name: 'Go back' }));
    fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value: '250' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record refund…' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value: '300' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record refund…' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Record refund' }));
    await waitFor(() => expect(onRecorded).toHaveBeenCalled());
    expect(H.rpc.mock.calls[1][1]).toEqual(H.rpc.mock.calls[0][1]);
    expect(H.rpc.mock.calls[2][1]).toEqual(H.rpc.mock.calls[0][1]);
  });

  it.each([
    ['the request itself failed', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['the answer came back empty', () => Promise.resolve({ data: null, error: null })],
  ])('a second refund confirmed on purpose, then no answer (%s): sent again after reopening it is the same second refund, not the first one\'s receipt', async (_what, noAnswer) => {
    H.rpc.mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'REFUND_DUPLICATE_REFERENCE: same reference' } })
      .mockImplementationOnce(noAnswer)
      .mockResolvedValue({ data: { reversal_id: 'r2', amount_cents: 30000, prepay_balance_cents: 20000 }, error: null });
    const onRecorded = vi.fn();
    const dialog = (isOpen: boolean) => <RefundOrReturnDialog open={isOpen} onClose={vi.fn()} onRecorded={onRecorded} customerId="c1" farmName="ZZ Test Farms (fake)" />;
    const { rerender } = render(dialog(true));
    const enter = async () => {
      fireEvent.click(await screen.findByRole('radio', { name: /Refund paid outside CRX/ }));
      fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value: '300' } });
      fireEvent.change(screen.getByLabelText(/^Reference/), { target: { value: 'QuickBooks check 1057' } });
      fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: 'Grower overpaid' } });
      fireEvent.click(screen.getByRole('button', { name: 'Record refund…' }));
    };
    const send = async (n: number) => {
      const confirm = await screen.findByRole('alertdialog');
      fireEvent.click(within(confirm).getAllByRole('button').at(-1)!);
      await waitFor(() => expect(H.rpc).toHaveBeenCalledTimes(n));
    };
    await enter(); await send(1); await send(2);
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('error', expect.anything()));
    fireEvent.click(screen.getByRole('button', { name: 'Go back' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    rerender(dialog(false));
    rerender(dialog(true));
    await enter();
    const again = await screen.findByRole('alertdialog');
    expect(again).toHaveTextContent('This refund was sent before and got no answer.');
    // It settles the refund already sent: it is not asked about as one more.
    expect(again).not.toHaveTextContent('Record it only if this is a second payment');
    await send(3);
    await waitFor(() => expect(onRecorded).toHaveBeenCalled());
    expect(H.rpc.mock.calls[1][1]).toMatchObject({ p_allow_duplicate_reference: true });
    expect(H.rpc.mock.calls[2][1]).toEqual(H.rpc.mock.calls[1][1]);
  });

  it('a confirmed second refund with no answer is not sent again a day later: the server has forgotten it, so it asks first', async () => {
    const asks = { data: null, error: { code: 'P0001', message: 'REFUND_DUPLICATE_REFERENCE: same reference' } };
    H.rpc.mockResolvedValueOnce(asks).mockResolvedValueOnce({ data: null, error: { code: '', message: 'TypeError: Failed to fetch' } }).mockResolvedValue(asks);
    render(<RefundOrReturnDialog open onClose={vi.fn()} onRecorded={vi.fn()} customerId="c1" farmName="ZZ Test Farms (fake)" />);
    fireEvent.click(await screen.findByRole('radio', { name: /Refund paid outside CRX/ }));
    fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value: '300' } });
    fireEvent.change(screen.getByLabelText(/^Reference/), { target: { value: 'QuickBooks check 1057' } });
    fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: 'Grower overpaid' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record refund…' }));
    const press = () => fireEvent.click(within(screen.getByRole('alertdialog')).getAllByRole('button').at(-1)!);
    await screen.findByRole('alertdialog');
    press(); await waitFor(() => expect(H.rpc).toHaveBeenCalledTimes(1));
    await screen.findByText(/Record it only if this is a second payment/);
    press(); await waitFor(() => expect(H.rpc).toHaveBeenCalledTimes(2));
    await screen.findByText(/This refund was sent before and got no answer/);
    const later = Date.now() + 23.5 * 60 * 60 * 1000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
    try {
      press();
      await waitFor(() => expect(H.toast).toHaveBeenCalledWith('warning', 'This refund was sent about a day ago and got no answer. Check the prepay history before recording it again.'));
      expect(H.rpc).toHaveBeenCalledTimes(2);
      // Recorded again after that check, it is a new one: the server is asked about the reference first.
      press(); await waitFor(() => expect(H.rpc).toHaveBeenCalledTimes(3));
      expect(H.rpc.mock.calls[2][1]).toMatchObject({ p_allow_duplicate_reference: false });
      await screen.findByText(/Record it only if this is a second payment/);
      press(); await waitFor(() => expect(H.rpc).toHaveBeenCalledTimes(4));
      expect(H.rpc.mock.calls[3][1]).toMatchObject({ p_allow_duplicate_reference: true });
      expect(H.rpc.mock.calls[3][1].p_idempotency_key).not.toBe(H.rpc.mock.calls[1][1].p_idempotency_key);
    } finally { clock.mockRestore(); }
  });

  it('a refund from a picked credit that got no answer can be sent again although all that is left on it is held', async () => {
    H.rpc.mockResolvedValueOnce({ data: null, error: { code: '', message: 'TypeError: Failed to fetch' } })
      .mockResolvedValue({ data: { amount_cents: 20000, prepay_balance_cents: 10000 }, error: null });
    const onRecorded = vi.fn();
    const dialog = (isOpen: boolean) => <RefundOrReturnDialog open={isOpen} onClose={vi.fn()} onRecorded={onRecorded} customerId="c1" farmName="ZZ Test Farms (fake)" />;
    const { rerender } = render(dialog(true));
    const send = async () => {
      await refund();
      fireEvent.click(await screen.findByRole('radio', { name: 'A credit I pick' }));
      const list = screen.getByLabelText('Credit to take it from') as HTMLSelectElement;
      expect([...list.options].filter((o) => o.disabled)).toEqual([]);
      fireEvent.change(list, { target: { value: 'k-fall' } });
      fill('200');
      fireEvent.click(primary());
      fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Record refund' }));
    };
    await send();
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('error', expect.anything()));
    fireEvent.click(screen.getByRole('button', { name: 'Go back' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    rerender(dialog(false));
    // It had saved: $100.00 is left on the credit, all of it held for an order.
    H.basics.mockResolvedValue({ credits: [{ id: 'k-fall', label: 'Fall 2026 prepay', balance_cents: 10000, created_at: '2026-09-15T15:00:00Z' }], closed: [], owesCents: 0 });
    H.held.mockResolvedValue([{ order_id: 'o1', order_number: 'ORD-2231', held_cents: 10000, credits: [{ credit_id: 'k-fall', held_cents: 10000 }] }]);
    rerender(dialog(true));
    await screen.findByRole('radio', { name: /Refund paid outside CRX/ });
    await send();
    await waitFor(() => expect(onRecorded).toHaveBeenCalled());
    expect(H.rpc.mock.calls[1][1].p_idempotency_key).toBe(H.rpc.mock.calls[0][1].p_idempotency_key);
  });

  it('a new refund from a credit with nothing free is refused at its $0.00', async () => {
    H.held.mockResolvedValue([{ order_id: 'o1', order_number: 'ORD-2231', held_cents: 30000, credits: [{ credit_id: 'k-fall', held_cents: 30000 }] }]);
    open();
    await refund();
    fireEvent.click(await screen.findByRole('radio', { name: 'A credit I pick' }));
    fireEvent.change(screen.getByLabelText('Credit to take it from'), { target: { value: 'k-fall' } });
    fill('10');
    fireEvent.click(primary());
    expect(screen.getByText('More than the $0.00 available.')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('while the credits themselves are not known, no $0.00 is called available', async () => {
    H.basics.mockRejectedValue(new Error('network'));
    open();
    await refund();
    await waitFor(() => expect(H.held).toHaveBeenCalled());
    await screen.findByText("This customer's prepay could not be loaded.", { exact: false });
    expect(screen.getByRole('dialog')).not.toHaveTextContent('$0.00');
  });

  it('nothing held: as before', async () => {
    open();
    await refund();
    await waitFor(() => expect(H.held).toHaveBeenCalledWith('c1'));
    expect(screen.getByText('Up to $500.00 available')).toBeInTheDocument();
    expect(screen.queryByText(/held for orders/)).not.toBeInTheDocument();
  });

  it('the held read fails: nothing is called available, no refund can be recorded, and Try again reads it again', async () => {
    H.held.mockRejectedValueOnce(new Error('network'));
    open();
    await refund();
    const line = await screen.findByText("Couldn't check what is held for orders, so a refund can't be recorded yet.");
    expect(screen.getByRole('dialog')).not.toHaveTextContent('$500.00');
    fill('400');
    expect(primary()).toHaveAttribute('aria-disabled', 'true');
    expect(primary()).toHaveAttribute('aria-describedby', (line.closest('[id]') as HTMLElement).id);
    fireEvent.click(primary());
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Up to $500.00 available')).toBeInTheDocument();
    expect(primary()).not.toHaveAttribute('aria-disabled');
  });

  it('nothing the clerk typed is lost while the check fails, fails again and then works: the refund is saved as typed', async () => {
    H.held.mockRejectedValueOnce(new Error('network')).mockRejectedValueOnce(new Error('network'));
    H.rpc.mockResolvedValue({ data: { amount_cents: 40000, prepay_balance_cents: 10000 }, error: null });
    const { onRecorded } = open();
    await refund();
    await screen.findByText(/Couldn't check what is held for orders/);
    fill('400');
    const typed = () => ['Amount', 'Reference', 'Reason'].map((l) => (screen.getByLabelText(new RegExp(`^${l}`)) as HTMLInputElement).value);
    const before = typed();
    expect(before.slice(1)).toEqual(['QuickBooks check 1057', 'Grower overpaid for spring']);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(H.held).toHaveBeenCalledTimes(2));
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Up to $500.00 available')).toBeInTheDocument();
    expect(typed()).toEqual(before);
    fireEvent.click(primary());
    fireEvent.click(await screen.findByRole('button', { name: 'Record refund' }));
    await waitFor(() => expect(onRecorded).toHaveBeenCalled());
    expect(H.rpc.mock.calls[0][1]).toMatchObject({ p_amount_cents: 40000, p_reference: 'QuickBooks check 1057' });
  });

  it('nothing held for orders: an admin records a refund with no extra step or line', async () => {
    H.rpc.mockResolvedValue({ data: { amount_cents: 40000, prepay_balance_cents: 10000 }, error: null });
    const { onRecorded } = open();
    await refund();
    await screen.findByText('Up to $500.00 available');
    fill('400');
    expect(screen.queryByText(/held for orders/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    fireEvent.click(primary());
    fireEvent.click(await screen.findByRole('button', { name: 'Record refund' }));
    await waitFor(() => expect(onRecorded).toHaveBeenCalled());
    expect(H.rpc).toHaveBeenCalledTimes(1);
  });

  it('a returned check is not capped by what is held', async () => {
    H.held.mockResolvedValue([{ order_id: 'o1', order_number: 'ORD-2231', held_cents: 50000, credits: [{ credit_id: 'k-fall', held_cents: 30000 }, { credit_id: 'k-spring', held_cents: 20000 }] }]);
    open();
    fireEvent.click(await screen.findByRole('radio', { name: /Check came back/ }));
    expect(await screen.findByText(/6311/)).toBeInTheDocument();
    expect(screen.queryByText(/held for orders/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Record returned check…' })).not.toHaveAttribute('aria-disabled');
  });

  it('a returned check is recorded through its confirm while all the prepay is held', async () => {
    H.held.mockResolvedValue([{ order_id: 'o1', order_number: 'ORD-2231', held_cents: 50000, credits: [{ credit_id: 'k-fall', held_cents: 30000 }, { credit_id: 'k-spring', held_cents: 20000 }] }]);
    H.rpc.mockResolvedValue({ data: { reversal_id: 'r3', amount_cents: 170000, prepay_balance_cents: 20000 }, error: null });
    open();
    fireEvent.click(await screen.findByRole('radio', { name: /Check came back/ }));
    fireEvent.click(await screen.findByRole('radio', { name: /Check 6107/ }));
    await screen.findByText('INV-20290 goes back to unpaid');
    fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: 'Bank returned it' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record returned check…' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Record returned check' }));
    await waitFor(() => expect(H.rpc).toHaveBeenCalledWith('record_returned_check', expect.objectContaining({ p_allocation_set_id: 'set-6107' })));
  });
});

