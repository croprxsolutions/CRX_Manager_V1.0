/**
 * Payment History (M9 design v73): each payment's ⋯ menu holds "Mark check as returned" and, as its red last item,
 * "Void payment". X3/X7 (Mason 1 Dec): the totals come from the database list Month-End sums, so a returned check
 * stays counted on the day it was paid and comes off as its own negative "Returned check" row on the day it was
 * recorded. Office sees admin's numbers, without the ⋯ menu.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { buildInMemoryQuery, pagedRpcReply } from '../test-utils/inMemoryQuery';
import type { ReceivedRow } from '../lib/paymentsReceived';

type Row = Record<string, unknown>;
const H = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>, received: [] as unknown[], rpc: vi.fn(), toast: vi.fn(), dialog: vi.fn(),
  role: 'admin', csv: vi.fn(),
}));

vi.mock('../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../lib/db')>('../lib/db');
  return { ...actual, supabase: { from: (t: string) => buildInMemoryQuery(H.tables[t] ?? []), rpc: H.rpc } };
});
vi.mock('../lib/csvExport', async (original) => ({ ...(await original<typeof import('../lib/csvExport')>()), exportToCSV: H.csv }));
vi.mock('../components/prepay/RefundOrReturnDialog', () => ({
  default: (p: { open: boolean; allocationSetId?: string; onRecorded: () => void; onClose: () => void }) => {
    H.dialog(p);
    return p.open ? <div role="dialog">Mark check as returned {p.allocationSetId}
      <button onClick={() => { p.onRecorded(); p.onClose(); }}>Complete return</button>
    </div> : null;
  },
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'user-1', role: H.role } }) }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));

import PaymentHistory from './PaymentHistory';
import AccountsReceivable from './AccountsReceivable';
import { pendingVoids } from '../lib/pendingVoids';

const set = (id: string, method: string, ref: string, day: string, cents: number, extra: Row = {}) => ({
  id, entity_type: 'payment', customer_id: 'c1', total_payment_cents: cents, total_allocated_cents: cents, payment_method: method, check_number: method === 'check' ? ref : null,
  reference_number: ref, payment_date: day, season: 2026, is_active: true, notes: null, created_at: `${day}T15:00:00Z`,
  customers: { farm_name: 'Prairie Ridge Farms' }, ...extra,
});
const row = (r: Partial<ReceivedRow>): ReceivedRow => ({
  kind: 'payment', day: '2026-11-10', customer_id: 'c1', farm_name: 'Prairie Ridge Farms', reference: null, cents: 0, counts: true,
  payment_id: null, credit_id: null, paid_on: null, bank_returned_on: null, ...r,
});

beforeEach(() => {
  vi.clearAllMocks();
  pendingVoids.clear();
  H.role = 'admin';
  // October: check 1001 ($1,000) paid Oct 5, returned (recorded) Nov 3. November: check 6311 and an ACH, and check
  // 6107 ($1,700) paid Nov 6 and returned Nov 20; a $400 Prepay Credits check entered Nov 4 and returned Nov 24.
  H.tables = {
    allocation_sets: [
      set('s-1001', 'check', '1001', '2026-10-05', 100000, { customers: { farm_name: 'Hilltop Farms' }, customer_id: 'c2' }),
      set('s-6311', 'check', '6311', '2026-11-10', 90000), set('s-ach', 'ach', 'REF-7781', '2026-11-12', 90000),
      set('s-6107', 'check', '6107', '2026-11-06', 170000),
    ],
  };
  H.received = [
    row({ day: '2026-10-05', customer_id: 'c2', farm_name: 'Hilltop Farms', reference: '1001', cents: 100000, payment_id: 's-1001', paid_on: '2026-10-05' }),
    row({ kind: 'returned_check', day: '2026-11-03', customer_id: 'c2', farm_name: 'Hilltop Farms', reference: '1001', cents: -100000, counts: false,
      payment_id: 's-1001', paid_on: '2026-10-05', bank_returned_on: '2026-10-30' }),
    row({ day: '2026-11-10', reference: '6311', cents: 90000, payment_id: 's-6311', paid_on: '2026-11-10' }),
    row({ day: '2026-11-12', reference: 'REF-7781', cents: 90000, payment_id: 's-ach', paid_on: '2026-11-12' }),
    row({ day: '2026-11-06', reference: '6107', cents: 170000, payment_id: 's-6107', paid_on: '2026-11-06' }),
    row({ kind: 'returned_check', day: '2026-11-20', reference: '6107', cents: -170000, counts: false, payment_id: 's-6107',
      paid_on: '2026-11-06', bank_returned_on: '2026-11-18' }),
    row({ kind: 'prepay_check', day: '2026-11-04', reference: '6230', cents: 40000, paid_on: '2026-11-04' }),
    row({ kind: 'returned_check', day: '2026-11-24', reference: '6230', cents: -40000, counts: false, credit_id: 'k1',
      paid_on: '2026-11-04', bank_returned_on: '2026-11-23' }),
  ];
  H.rpc.mockImplementation(async (name: string) => (name === 'get_payments_received' ? { data: H.received, error: null } : { data: null, error: null }));
});
afterEach(cleanup);

const menu = async (name: string) => {
  fireEvent.click(await screen.findByRole('button', { name }));
  return screen.getAllByRole('menuitem');
};
const card = () => screen.getByText('Payments Received').closest('div')!.parentElement!;
const renderAt = (from: string, to: string) => render(
  <MemoryRouter initialEntries={[`/payment-history?from=${from}&to=${to}`]}><PaymentHistory /></MemoryRouter>,
);

describe('Payment History inside Accounts Receivable', () => {
  const money = (label: string) => screen.getByText(label).parentElement!;
  const historyReads = () => H.rpc.mock.calls.filter(([name]) => name === 'get_payments_received');
  const aging = (total: number) => ({ data: [{ customer_id: 'c1', total_outstanding: total }], error: null });

  async function openHistory(nextSummary: () => unknown, voidSuccess = true) {
    let initial = true;
    H.rpc.mockImplementation((name: string) => {
      if (name === 'get_ar_aging') {
        const reply = initial ? aging(100) : nextSummary();
        initial = false;
        return pagedRpcReply(reply);
      }
      if (name === 'void_payment') return { data: { success: voidSuccess }, error: null };
      return { data: name === 'get_payments_received' ? H.received : null, error: null };
    });
    render(<MemoryRouter initialEntries={['/accounts-receivable?tab=payments']}><AccountsReceivable /></MemoryRouter>);
    await screen.findByText('Total Owed');
    expect(money('Net Position')).toHaveTextContent('$100.00');
    expect(historyReads()).toHaveLength(1);
  }

  async function voidCheck() {
    fireEvent.click((await menu('More actions for check 6311'))[1]);
    fireEvent.change(await screen.findByPlaceholderText('Why is this payment being voided?'), { target: { value: 'Wrong entry' } });
    fireEvent.click(screen.getByRole('button', { name: 'Void Payment' }));
  }

  it('hides old amounts during the post-void read and restores the new balance without a page reload', async () => {
    let finish!: () => void;
    const pending = new Promise((resolve) => { finish = () => resolve(aging(1000)); });
    await openHistory(() => pending);
    await voidCheck();
    await screen.findByText('Loading the money summary…');
    expect(screen.queryByText('Net Position')).not.toBeInTheDocument();
    finish();
    await screen.findByText('Total Owed');
    expect(money('Total Owed')).toHaveTextContent('$1,000.00');
    expect(money('Net Position')).toHaveTextContent('$1,000.00');
    expect(historyReads()).toHaveLength(2);
  });

  it('reports a failed summary after a returned check and retries only the read', async () => {
    const reload = vi.fn().mockReturnValueOnce({ data: null, error: { message: 'Offline' } }).mockReturnValue(aging(1000));
    await openHistory(reload);
    fireEvent.click((await menu('More actions for check 6311'))[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Complete return' }));
    await screen.findByText('The money summary could not be loaded');
    expect(screen.queryByText('Net Position')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByText('Total Owed');
    expect(money('Net Position')).toHaveTextContent('$1,000.00');
    expect(historyReads()).toHaveLength(2);
  });

  it('keeps the summary on a refused void and rechecks it on explicit Refresh', async () => {
    const reload = vi.fn(() => aging(200));
    await openHistory(reload, false);
    await voidCheck();
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('error', expect.any(String)));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(money('Net Position')).toHaveTextContent('$200.00'));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(H.rpc.mock.calls.filter(([name]) => name === 'void_payment')).toHaveLength(1);
  });

  it('ignores an earlier summary that arrives after the void has refreshed both panels', async () => {
    let release!: () => void;
    const slow = new Promise((resolve) => { release = () => resolve(aging(100)); });
    await openHistory(vi.fn().mockReturnValueOnce(slow).mockReturnValue(aging(1000)));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByText('Loading the money summary…');
    await voidCheck();
    await screen.findByText('Total Owed');
    await act(async () => { release(); });
    expect(money('Net Position')).toHaveTextContent('$1,000.00');
    expect(historyReads()).toHaveLength(3);
  });

  // The void commits before its reply comes back, or the reply is lost on the way.
  it.each([
    ['tab', 'success'], ['workspace', 'success'], ['default tab', 'success'], ['Refresh', 'success'],
    ['tab', 'lost'], ['workspace', 'lost'], ['default tab', 'lost'], ['Refresh', 'lost'],
  ])('shows post-void totals after %s mid-void (%s reply)', async (what, outcome) => {
    let voided = false;
    let settle!: () => void;
    const reply = new Promise((resolve, reject) => {
      settle = () => { voided = true; if (outcome === 'lost') reject(new Error('Failed to fetch')); else resolve({ data: { success: true }, error: null }); };
    });
    H.rpc.mockImplementation((name: string) => {
      if (name === 'get_ar_aging') return pagedRpcReply(aging(voided ? 1000 : 100));
      if (name === 'void_payment') return reply;
      return { data: name === 'get_payments_received' ? H.received : null, error: null };
    });
    const open = (at: string) => render(<MemoryRouter initialEntries={[at]}><AccountsReceivable /></MemoryRouter>);
    const first = open('/accounts-receivable?tab=payments');
    await screen.findByText('Total Owed');
    await voidCheck();
    fireEvent.keyDown(document, { key: 'Escape' });
    if (what === 'tab') {
      fireEvent.click(screen.getByRole('button', { name: 'Transactions' }));
      fireEvent.click(screen.getByRole('button', { name: 'Payment History' }));
    } else if (what === 'Refresh') {
      fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    } else {
      first.unmount();
      open(what === 'workspace' ? '/accounts-receivable?tab=payments' : '/accounts-receivable');
    }
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 20); }); });
    // Say what it is waiting for rather than show the old amounts.
    expect(screen.getByText('Waiting for the void to finish before loading the money summary…')).toBeInTheDocument();
    expect(screen.queryByText('Net Position')).not.toBeInTheDocument();
    const summaryReads = () => H.rpc.mock.calls.filter(([name]) => name === 'get_ar_aging').length;
    const before = summaryReads();
    await act(async () => { settle(); });
    await waitFor(() => expect(money('Net Position')).toHaveTextContent('$1,000.00'));
    expect(summaryReads()).toBe(before + 1);
    expect(H.rpc.mock.calls.filter(([name]) => name === 'void_payment')).toHaveLength(1);
  });

  it('rereads both panels when a failed history is retried', async () => {
    const reload = vi.fn(() => aging(300));
    await openHistory(reload);
    const working = H.rpc.getMockImplementation()!;
    H.rpc.mockImplementation((name: string) => (name === 'get_payments_received' ? { data: null, error: { message: 'Offline' } } : working(name)));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    const retry = await screen.findByRole('button', { name: 'Try again' });
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    H.rpc.mockImplementation(working);
    fireEvent.click(retry);
    await screen.findByText('6311');
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(money('Net Position')).toHaveTextContent('$300.00'));
  });
});

describe('Payment History: returned checks and Void in the ⋯ menu', () => {
  it('moves Void into the menu as the last item, after Mark check as returned', async () => {
    render(<MemoryRouter><PaymentHistory /></MemoryRouter>);
    expect(await screen.findByText('View payments, mark returned checks and void incorrect entries')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Void$/ })).not.toBeInTheDocument();
    const items = await menu('More actions for check 6311');
    expect(items.map((i) => i.textContent)).toEqual([
      'Mark check as returnedReturns all of check 6311 ($900.00). Opens with the check picked.', 'Void payment',
    ]);
    fireEvent.click(items[0]);
    await waitFor(() => expect(screen.getByRole('dialog')).toHaveTextContent('Mark check as returned s-6311'));
  });

  it('a non-check payment says why it cannot come back; Void stays', async () => {
    render(<MemoryRouter><PaymentHistory /></MemoryRouter>);
    const items = await menu('More actions for ach REF-7781');
    expect(items[0]).toHaveAttribute('aria-disabled', 'true');
    expect(items[0]).toHaveTextContent('Not a check (ACH). Only checks can come back.');
    expect(items[1]).toHaveTextContent('Void payment');
  });

  it('a returned check keeps its paid row (Returned Nov 20, $0.00 allocated, no Void) and says where it comes off', async () => {
    render(<MemoryRouter><PaymentHistory /></MemoryRouter>);
    const badge = await screen.findByText('Returned Nov 20');
    const tr = badge.closest('tr')!;
    expect(tr).toHaveTextContent('$1,700.00');
    expect(tr).toHaveTextContent('$0.00');
    expect(tr).toHaveTextContent('Counted 11/6 · taken off 11/20 (Returned check row)');
    const items = await menu('More actions for check 6107');
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveAttribute('aria-disabled', 'true');
    expect(items[0]).toHaveTextContent('Already returned Nov 20');
  });
});

describe('Payment History counts payments the way Month-End does (X3/X7)', () => {
  it('October keeps the returned check: 1 payment, $1,000.00 (Month-End October)', async () => {
    renderAt('2026-10-01', '2026-10-31');
    expect(await screen.findByText('1001')).toBeInTheDocument();
    expect(card()).toHaveTextContent('$1,000.00');
    expect(card()).toHaveTextContent('1 payment');
    expect(card()).not.toHaveTextContent('returned');
    expect(screen.getByText('Returned Nov 3').closest('tr')).toHaveTextContent(
      'Counted in October · taken off 11/3 (Returned check row in November)',
    );
  });

  it('November: counted payments less the returned checks, with each return as a negative row (Month-End November)', async () => {
    renderAt('2026-11-01', '2026-11-30');
    expect(await screen.findByText('6311')).toBeInTheDocument();
    // $900 + $900 + $1,700 + $400 received = $3,900, less $1,000 + $1,700 + $400 returned = $800.
    expect(card()).toHaveTextContent('$800.00');
    expect(card()).toHaveTextContent('4 payments, less 3 returned checks ($3,100.00)');
    const returns = screen.getAllByText('Returned check');
    expect(returns).toHaveLength(3);
    const r1001 = within(screen.getByText('Paid 10/5/2026 · bank returned 10/30/2026').closest('tr')!);
    expect(r1001.getByText('−$1,000.00')).toHaveClass('text-red-700');
    expect(r1001.getByText('—')).toBeInTheDocument();
    expect(r1001.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByText('Prepay Credits check · entered 11/4/2026 · bank returned 11/23/2026')).toBeInTheDocument();
    expect(screen.getByText(/Totals include 1 check\(s\) entered on Prepay Credits \(\$400\.00\), not listed below\. One came back: its Returned check row is listed\./)).toBeInTheDocument();
  });

  it('one customer, November: the card goes negative in red with a true minus', async () => {
    render(<MemoryRouter initialEntries={['/payment-history?from=2026-11-01&to=2026-11-30&customer=c2']}><PaymentHistory /></MemoryRouter>);
    await screen.findByText('Paid 10/5/2026 · bank returned 10/30/2026');
    const amount = within(card()).getByText('−$1,000.00');
    expect(amount).toHaveClass('text-red-700');
    expect(card()).toHaveTextContent('0 payments, less 1 returned check ($1,000.00)');
  });

  it('Office sees the same numbers and rows as admin, with no ⋯ menu', async () => {
    renderAt('2026-11-01', '2026-11-30');
    await screen.findByText('6311');
    const adminCard = card().textContent;
    const adminRows = screen.getAllByRole('row').length;
    cleanup();
    H.role = 'office';
    renderAt('2026-11-01', '2026-11-30');
    await screen.findByText('6311');
    expect(card().textContent).toBe(adminCard);
    expect(screen.getAllByRole('row')).toHaveLength(adminRows);
    expect(screen.queryByRole('button', { name: /More actions/ })).not.toBeInTheDocument();
    expect(H.rpc).toHaveBeenCalledWith('get_payments_received', {});
  });

  it('the CSV adds a negative "Returned" line per returned check; its Active and Returned lines add up to the card, in exact cents', async () => {
    renderAt('2026-11-01', '2026-11-30');
    await screen.findByText('6311');
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    const [rows, columns] = H.csv.mock.calls[0] as [Row[], { key: string; format?: (v: unknown, r: Row) => string }[]];
    const counted = rows.filter((r) => r.is_active === true || r.is_active === 'Returned');
    expect(counted.reduce((s, r) => s + Number(r.total_payment_cents), 0)).toBe(80000);
    const returns = rows.filter((r) => r.source === 'Returned check');
    expect(returns.map((r) => r.total_payment_cents)).toEqual([-100000, -170000, -40000]);
    expect(returns.every((r) => r.is_active === 'Returned')).toBe(true);
    // Money is written from whole cents, never through floating-point dollars (Sol r3 HIGH 3).
    const total = columns.find((c) => c.key === 'total_payment_cents')!.format!;
    expect(total(-100000, returns[0])).toBe('-1000.00');
    expect(total(9007199254740987, {})).toBe('90071992547409.87');
    expect(total(5, {})).toBe('0.05');
  });

  it('adds totals exactly beyond a browser number, with no all-history limit (Sol r4 HIGH 2)', async () => {
    const big = 9007199254740000;
    H.received = [...H.received, row({ kind: 'prepay_check', day: '2026-11-05', reference: 'BIG', cents: big, paid_on: '2026-11-05' }),
      row({ kind: 'prepay_check', day: '2026-11-06', reference: 'BIG2', cents: big, paid_on: '2026-11-06' })];
    renderAt('2026-11-01', '2026-11-30');
    await screen.findByText('6311');
    // $800.00 + 2 x $90,071,992,547,400.00, exact to the cent.
    expect(card()).toHaveTextContent('$180,143,985,095,600.00');
    expect(card()).toHaveTextContent('6 payments, less 3 returned checks ($3,100.00)');
  });

  it('fails the load with a clear message on an amount a browser number cannot hold, never a wrong total', async () => {
    H.received = [...H.received, row({ kind: 'prepay_check', day: '2026-11-05', reference: 'HUGE', cents: 9007199254740994, paid_on: '2026-11-05' })];
    render(<MemoryRouter><PaymentHistory /></MemoryRouter>);
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('error', 'Failed to load payment history: an amount is too large to add exactly'));
    expect(screen.queryByText('Payments Received')).not.toBeInTheDocument();
  });

  it('the CSV writes exact cents from a whole-cents number, bigint or digit string, never a silent 0.00 (Sol r4 MED 4)', async () => {
    renderAt('2026-11-01', '2026-11-30');
    await screen.findByText('6311');
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    const [, columns] = H.csv.mock.calls[0] as [Row[], { key: string; format?: (v: unknown, r: Row) => string }[]];
    const allocated = columns.find((c) => c.key === 'total_allocated_cents')!.format!;
    expect(allocated('12345', {})).toBe('123.45');
    expect(allocated(12345n, {})).toBe('123.45');
    expect(allocated(null, {})).toBe('0.00');
    // A blank cell is 0.00, as before (Sol r5 LOW 6).
    expect(allocated('', {})).toBe('0.00');
  });

  it('reads again when another payment lands between its two reads, so the card and the rows agree (Sol r1 HIGH 1)', async () => {
    const extra = row({ day: '2026-11-15', reference: '9999', cents: 50000, payment_id: 's-new', paid_on: '2026-11-15' });
    H.rpc.mockResolvedValueOnce({ data: [...H.received, extra], error: null });
    renderAt('2026-11-01', '2026-11-30');
    await screen.findByText('6311');
    await waitFor(() => expect(H.rpc).toHaveBeenCalledTimes(2));
    expect(card()).toHaveTextContent('$800.00');
    expect(card()).toHaveTextContent('4 payments, less 3 returned checks ($3,100.00)');
  });

  it('reads again when a listed payment is missing from the received rows (a void or payment between the reads)', async () => {
    H.rpc.mockResolvedValueOnce({ data: (H.received as ReceivedRow[]).filter((r) => r.payment_id !== 's-6311' || r.kind !== 'payment'), error: null });
    renderAt('2026-11-01', '2026-11-30');
    await screen.findByText('6311');
    await waitFor(() => expect(H.rpc).toHaveBeenCalledTimes(2));
    expect(card()).toHaveTextContent('$800.00');
  });

  it('gives up after three reads that never agree, rather than showing totals that do not match the rows', async () => {
    H.rpc.mockResolvedValue({ data: [], error: null });
    render(<MemoryRouter><PaymentHistory /></MemoryRouter>);
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('error', 'Failed to load payment history'));
    expect(H.rpc).toHaveBeenCalledTimes(3);
    expect(screen.queryByText('Payments Received')).not.toBeInTheDocument();
  });

  it('a payment saved with no total shows the allocated amount it counts with', async () => {
    H.tables.allocation_sets[1] = { ...H.tables.allocation_sets[1], total_payment_cents: null };
    renderAt('2026-11-01', '2026-11-30');
    expect((await screen.findByText('6311')).closest('tr')).toHaveTextContent('$900.00$900.00');
  });

  async function startVoid() {
    fireEvent.click((await menu('More actions for check 6311'))[1]);
    const reason = await screen.findByPlaceholderText('Why is this payment being voided?');
    fireEvent.change(reason, { target: { value: 'Wrong payment' } });
    let finish!: (success: boolean) => void;
    H.rpc.mockReturnValueOnce(new Promise((resolve) => {
      finish = (success) => resolve({ data: { success }, error: null });
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Void Payment' }));
    return { finish, reason };
  }

  it.each(['open', 'dismissed', 'remounted'])('refreshes once after a pending void succeeds (%s)', async (view) => {
    const first = render(<MemoryRouter><PaymentHistory /></MemoryRouter>);
    const { finish } = await startVoid();
    try {
      if (view !== 'open') {
        fireEvent.keyDown(document, { key: 'Escape' });
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Refresh' })).toHaveFocus();
      }
      expect(screen.queryByRole('button', { name: 'More actions for ach REF-7781' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Export CSV' })).toBeDisabled();
      if (view === 'remounted') {
        first.unmount();
        render(<MemoryRouter><PaymentHistory /></MemoryRouter>);
        fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
        expect(await screen.findByText(/Waiting for the void/)).toBeInTheDocument();
        expect(screen.queryByText('6311')).not.toBeInTheDocument();
      }
      H.tables.allocation_sets[1].is_active = false;
      H.received = H.received.filter((r) => (r as ReceivedRow).payment_id !== 's-6311');
    } finally {
      finish(true);
    }
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    // Focus returns just after the dialog leaves the page, so wait for it.
    if (view === 'open') await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh' })).toHaveFocus());
    expect((await screen.findByText('6311')).closest('tr')).toHaveTextContent('Voided');
    expect(screen.queryByRole('button', { name: 'More actions for check 6311' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'More actions for ach REF-7781' })).toBeEnabled();
    expect(H.rpc.mock.calls.filter(([name]) => name === 'void_payment')).toHaveLength(1);
    // Initial list plus one read from the current screen.
    expect(H.rpc.mock.calls.filter(([name]) => name === 'get_payments_received')).toHaveLength(2);
  });

  it.each(['dismissed', 'remounted'])('restores payment actions after a refused void (%s)', async (view) => {
    const first = render(<MemoryRouter><PaymentHistory /></MemoryRouter>);
    const { finish } = await startVoid();
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }));
      if (view === 'remounted') {
        first.unmount();
        render(<MemoryRouter><PaymentHistory /></MemoryRouter>);
      }
      expect(await screen.findByText(/Waiting for the void/)).toBeVisible();
    } finally {
      finish(false);
    }
    expect(await screen.findByRole('button', { name: 'More actions for check 6311' })).toBeEnabled();
    expect(screen.queryByText(/Waiting for the void/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeEnabled();
    expect(H.rpc.mock.calls.filter(([name]) => name === 'void_payment')).toHaveLength(1);
  });

  it('keeps a pending void reason read-only and allows correction or cancel after refusal', async () => {
    render(<MemoryRouter><PaymentHistory /></MemoryRouter>);
    const { finish, reason } = await startVoid();
    try {
      expect(reason).toHaveAttribute('readonly');
      expect(screen.getByRole('button', { name: 'Void Payment' })).toBeDisabled();
      expect(screen.getByText(/Closing does not cancel/)).toBeVisible();
    } finally {
      finish(false);
    }
    await waitFor(() => expect(reason).not.toHaveAttribute('readonly'));
    expect(reason).toHaveValue('Wrong payment');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'More actions for check 6311' })).toBeEnabled();
  });

  it('a failed list read fails the page rather than showing totals without returned checks', async () => {
    H.rpc.mockResolvedValue({ data: null, error: { message: 'boom' } });
    render(<MemoryRouter><PaymentHistory /></MemoryRouter>);
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('error', 'Failed to load payment history'));
    expect(screen.queryByText('Payments Received')).not.toBeInTheDocument();
  });
});
