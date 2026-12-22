/**
 * Record Payment on an invoice after a lost confirmation (#4264). The retry key hook, the shared
 * warning and both payment screens are real here; only the database, sign-in and toasts are stood in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';

const { mockFrom, mockRpc, mockToast, mockSession, auth } = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  mockToast: vi.fn(),
  mockSession: vi.fn(),
  auth: { id: 'user-1', role: 'admin', signedOut: false },
}));

vi.mock('../lib/db', async () => {
  const { sanitizeError } = await import('../lib/errorSanitizer');
  const client = {
    from: (table: string) => mockFrom(table === 'invoices_postable' ? 'invoices' : table),
    rpc: mockRpc,
    auth: { getSession: mockSession },
  };
  return {
    supabase: client,
    supabaseUntyped: client,
    checkMutationResult: vi.fn(),
    assertRpcResult: (data: unknown, name: string) => {
      if (data === null || data === undefined) throw new Error(`${name} returned no data`);
      return data;
    },
    sanitizeError,
    describePostInvoiceBlock: () => null,
    hasRpcCode: (e: unknown, code: string) => String((e as { message?: unknown } | null)?.message ?? '').startsWith(code),
    rpcAuthErrorMessage: () => null,
    RpcErrorCodes: new Proxy({}, { get: (_target, name) => name }),
  };
});
vi.mock('../lib/costFields', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/costFields')>()),
  withAdminCost: async (_table: string, row: unknown) => row,
  withAdminCosts: async (_table: string, rows: readonly unknown[]) => [...rows],
  withAdminNestedCosts: async (_table: string, rows: readonly unknown[]) => [...rows],
}));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    profile: { id: auth.id, role: auth.role, full_name: 'Test Clerk' }, role: auth.role, deniedPages: [],
    isSignedInAs: (id: string) => !auth.signedOut && id === auth.id,
  }),
}));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));
// useBlocker needs a data router; MemoryRouter is not one.
vi.mock('../hooks/useUnsavedChanges', () => ({ useUnsavedChanges: () => ({ state: 'unblocked', reset: vi.fn(), proceed: vi.fn() }) }));

import '../test-utils/paymentLocks';
import InvoiceDetail from './InvoiceDetail';
import PaymentAllocation from './PaymentAllocation';
import { BelowCostApprovalProvider } from '../contexts/BelowCostApprovalContext';

const STORE = 'crx:pending-payment:user-1';
const receipt = (allocated = 50000, prepay = 0) => ({
  data: { success: true, allocation_set_id: '4b0d7369-cfd7-4d91-84cf-7fa419162e21', total_allocated_cents: allocated, prepay_created_cents: prepay, invoices_paid: 1 },
  error: null,
});
const lost = { data: null, error: { message: 'Failed to fetch' } };
const refused = { data: null, error: { code: 'P0001', message: 'Allocation exceeds balance' } };
const duplicate = {
  data: null,
  error: {
    code: 'P0001', message: 'DUPLICATE_CHECK_RECEIPT: this customer already has a receipt', details: JSON.stringify({
      kind: 'payment', payment_date: '2026-10-05', match_count: 1, match_token: 'tok-1',
      matches: [{ kind: 'payment', payment_date: '2026-10-05', total_cents: 50000, matched_number: '1234', shown_number: '1234', shown_differs: false }],
    }),
  },
};

const invoiceA = {
  id: 'inv-a', invoice_number: 'INV-A', invoice_type: 'chemical_sale', status: 'posted', customer_id: 'cust-1',
  invoice_date: '2026-09-13', payment_terms: 'Net 30', due_date: null, total_amount_cents: 50000, balance_cents: 50000,
  discount_earned_cents: 0, discount_date: '2099-01-01',
  created_at: '2026-09-13T00:00:00Z',
};
// The same farm and the same balance: only the invoice differs.
const invoiceB = { ...invoiceA, id: 'inv-b', invoice_number: 'INV-B' };
const customer = { id: 'cust-1', farm_name: 'Big Farm', account_number: '77', prepay_balance_cents: 0 };
let invoices = [invoiceA, invoiceB];

function chainFor(table: string) {
  const filters: Record<string, unknown> = {};
  const rows = () => {
    if (table === 'customers') return [customer];
    if (table === 'invoices') return filters.id ? invoices.filter(i => i.id === filters.id) : invoices;
    return [];
  };
  const chain: Record<string, unknown> = {};
  for (const name of ['select', 'neq', 'gt', 'gte', 'lt', 'lte', 'like', 'ilike', 'is', 'in', 'range', 'filter', 'not', 'or', 'match', 'order', 'limit', 'abortSignal', 'returns']) {
    chain[name] = () => chain;
  }
  chain.eq = (column: string, value: unknown) => { filters[column] = value; return chain; };
  const one = () => Promise.resolve({ data: rows()[0] ?? null, error: null });
  chain.single = one;
  chain.maybeSingle = one;
  chain.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve({ data: rows(), error: null, count: rows().length }).then(ok, bad);
  return chain;
}

const payCalls = () => mockRpc.mock.calls.filter(([name]) => name === 'allocate_payment').map(([, args]) => args);
/** Each allocate_payment gets the next reply; every other database call is empty. */
function replies(...list: unknown[]) {
  mockRpc.mockImplementation((name: string) => Promise.resolve(
    name === 'allocate_payment' ? (list.length ? list.shift() : receipt()) : { data: name === 'get_invoice_early_pay' ? [] : null, error: null },
  ));
}
function held() {
  let finish!: (value: unknown) => void;
  const reply = new Promise(resolve => { finish = resolve; });
  return { reply, finish: (value: unknown) => act(async () => { finish(value); await reply; }) };
}

function open(path = '/invoices/inv-a') {
  return render(
    <BelowCostApprovalProvider>
      <MemoryRouter initialEntries={[path]}>
        <Link to="/invoices/inv-a">Go A</Link><Link to="/invoices/inv-b">Go B</Link><Link to="/payments">Go Payments</Link><Link to="/other">Go Other</Link>
        <Routes>
          <Route path="/invoices/:id" element={<InvoiceDetail />} />
          <Route path="/payments" element={<PaymentAllocation />} />
          <Route path="/other" element={<p>Somewhere else</p>} />
        </Routes>
      </MemoryRouter>
    </BelowCostApprovalProvider>,
  );
}
async function go(name: string, shows: string) {
  fireEvent.click(screen.getByRole('link', { name }));
  await waitFor(() => expect(screen.getAllByText(shows).length).toBeGreaterThan(0));
}
async function clickRecord() {
  const button = await screen.findByRole('button', { name: 'Record payment' });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
}
async function form() {
  await clickRecord();
  return screen.findByRole('dialog', { name: 'Record Payment' });
}
const send = (dialog: HTMLElement) => fireEvent.click(within(dialog).getByRole('button', { name: /Record Payment/ }));
const sent = (times: number) => waitFor(() => expect(payCalls()).toHaveLength(times));
const notice = () => screen.findByRole('dialog', { name: 'Check the previous payment' });
const errorShown = () => waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.any(String)));
const successShown = () => waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Payment of $500.00 recorded'));
const stored = () => JSON.parse(localStorage.getItem(STORE) ?? 'null');

async function loseFirstPayment(amount?: string) {
  const dialog = await form();
  if (amount) fireEvent.change(within(dialog).getByLabelText('Amount ($)'), { target: { value: amount } });
  send(dialog);
  await errorShown();
  mockToast.mockClear();
}
async function confirmChecked() {
  const tick = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 16_000);
  try {
    fireEvent.click(screen.getByRole('button', { name: /I checked the outcome/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  } finally { tick.mockRestore(); }
}

describe('InvoiceDetail: Record Payment after a lost confirmation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(auth, { id: 'user-1', role: 'admin', signedOut: false });
    invoices = [invoiceA, invoiceB];
    mockFrom.mockImplementation(chainFor);
    mockSession.mockImplementation(async () => ({ data: { session: { user: { id: 'user-1' } } }, error: null }));
    replies();
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it('after a reload, asks for a check before a new payment, which then uses a new key', async () => {
    replies(lost, receipt(10000));
    const first = open();
    await loseFirstPayment('100');
    expect(stored()).toMatchObject({ customerId: 'cust-1', cents: 10000, invoiceId: 'inv-a', saved: false });
    first.unmount();

    open();
    await clickRecord();
    const dialog = await notice();
    expect(await within(dialog).findByText(/Big Farm #77/)).toHaveTextContent('$100.00');
    expect(await within(dialog).findByText(/INV-A/)).toBeVisible();
    expect(within(dialog).queryByLabelText('Amount ($)')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: /I checked the outcome/ }));
    expect(await within(dialog).findByText(/Wait 15 seconds/)).toBeVisible();
    expect(payCalls()).toHaveLength(1);

    const reads = mockFrom.mock.calls.length;
    await confirmChecked();
    expect(mockFrom.mock.calls.length).toBeGreaterThan(reads);
    expect(stored()).toBeNull();
    const again = await form();
    fireEvent.change(within(again).getByLabelText('Amount ($)'), { target: { value: '100' } });
    send(again);
    await sent(2);
    expect(payCalls()[1].p_idempotency_key).not.toBe(payCalls()[0].p_idempotency_key);
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Payment of $100.00 recorded'));
    expect(stored()).toBeNull();
  });

  it('never sends a lost payment against another invoice of the same farm and amount', async () => {
    replies(lost);
    open();
    await loseFirstPayment();
    await go('Go B', 'INV-B');
    await clickRecord();
    const dialog = await notice();
    expect(await within(dialog).findByText(/INV-A/)).toBeVisible();
    expect(within(dialog).queryByRole('button', { name: /Record Payment/ })).toBeNull();
    expect(payCalls()).toHaveLength(1);

    await confirmChecked();
    send(await form());
    await sent(2);
    expect(payCalls()[1].p_allocations).toEqual([{ invoice_id: 'inv-b', amount_cents: 50000 }]);
    expect(payCalls()[1].p_idempotency_key).not.toBe(payCalls()[0].p_idempotency_key);
  });

  it('coming back to the invoice needs the check too, and the next payment there is a new one', async () => {
    replies(lost);
    open();
    await loseFirstPayment();
    await go('Go B', 'INV-B');
    await go('Go A', 'INV-A');
    await clickRecord();
    await notice();
    await confirmChecked();
    send(await form());
    await sent(2);
    expect(payCalls()[1].p_allocations).toEqual(payCalls()[0].p_allocations);
    // The old key would have returned the old receipt and recorded nothing.
    expect(payCalls()[1].p_idempotency_key).not.toBe(payCalls()[0].p_idempotency_key);
  });

  it('locks the details after a lost reply and resends exactly the same payment, even after closing the form', async () => {
    replies(lost, receipt(10000));
    open();
    const dialog = await form();
    fireEvent.change(within(dialog).getByLabelText('Amount ($)'), { target: { value: '100' } });
    fireEvent.change(within(dialog).getByLabelText('Reference # (optional)'), { target: { value: '55' } });
    send(dialog);
    await errorShown();
    expect(await within(dialog).findByText(/may already be saved/)).toBeVisible();
    fireEvent.click(within(dialog).getByRole('button', { name: /^Cancel/ }));

    const reopened = await form();
    const amount = within(reopened).getByLabelText('Amount ($)');
    expect(amount).toBeDisabled();
    expect(amount).toHaveValue('100');
    expect(within(reopened).getByLabelText('Reference # (optional)')).toBeDisabled();
    send(reopened);
    await sent(2);
    expect(payCalls()[1]).toEqual(payCalls()[0]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(stored()).toBeNull();
    expect(within(await form()).getByLabelText('Amount ($)')).toBeEnabled();
  });

  it('a confirmed payment needs no extra click, and the next one goes straight through', async () => {
    replies(receipt(), receipt());
    open();
    send(await form());
    await successShown();
    expect(stored()).toBeNull();
    send(await form());
    await sent(2);
    expect(payCalls()[1].p_idempotency_key).not.toBe(payCalls()[0].p_idempotency_key);
  });

  it.each([
    ['no reply data', { data: null, error: null }],
    ['no receipt ID', { data: { ...receipt().data, allocation_set_id: '' }, error: null }],
    ['a total that does not match', receipt(40000)],
    ['part of it in prepay', receipt(40000, 10000)],
  ])('does not accept %s as a receipt', async (_name, reply) => {
    replies(reply);
    open();
    await loseFirstPayment();
    expect(mockToast).not.toHaveBeenCalledWith('success', expect.anything());
    expect(stored()).toMatchObject({ saved: false });
  });

  it('clears the warning after a definite refusal, and the corrected payment can be sent', async () => {
    replies(refused, receipt(10000));
    open();
    const dialog = await form();
    send(dialog);
    await errorShown();
    expect(stored()).toBeNull();
    const amount = within(dialog).getByLabelText('Amount ($)');
    await waitFor(() => expect(amount).toBeEnabled());
    fireEvent.change(amount, { target: { value: '100' } });
    send(dialog);
    await sent(2);
    expect(payCalls()[1].p_idempotency_key).toBe(payCalls()[0].p_idempotency_key);
  });

  it('resends an amount typed with a dollar sign and commas as the same whole cents', async () => {
    replies(lost, receipt(50000, 50000));
    open();
    await loseFirstPayment('$1,000.00');
    expect(stored()).toMatchObject({ cents: 100000, saved: false });
    send(screen.getByRole('dialog', { name: 'Record Payment' }));
    await sent(2);
    expect(payCalls()[0].p_total_cents).toBe(100000);
    expect(payCalls()[1]).toEqual(payCalls()[0]);
    await waitFor(() => expect(stored()).toBeNull());
  });

  it('after a refusal, a malformed correction sends nothing and leaves no warning; a valid one then goes through', async () => {
    replies(refused, receipt(10000));
    open();
    const dialog = await form();
    send(dialog);
    await errorShown();
    const amount = within(dialog).getByLabelText('Amount ($)');
    await waitFor(() => expect(amount).toBeEnabled());
    mockToast.mockClear();
    fireEvent.change(amount, { target: { value: '-100' } });
    send(dialog);
    await errorShown();
    expect(payCalls()).toHaveLength(1);
    expect(stored()).toBeNull();
    fireEvent.change(amount, { target: { value: '100' } });
    send(dialog);
    await sent(2);
    expect(payCalls()[1].p_total_cents).toBe(10000);
  });

  it('a refused retry does not clear an earlier attempt that may have saved', async () => {
    replies(lost, refused);
    open();
    await loseFirstPayment();
    send(screen.getByRole('dialog', { name: 'Record Payment' }));
    await sent(2);
    await errorShown();
    expect(stored()).toMatchObject({ saved: false });
    expect(screen.getByLabelText('Amount ($)')).toBeDisabled();
  });

  it('a retry refused after the form was closed still says the first attempt may have saved', async () => {
    const retry = held();
    replies(lost, retry.reply);
    open();
    await loseFirstPayment();
    const dialog = screen.getByRole('dialog', { name: 'Record Payment' });
    send(dialog);
    await sent(2);
    fireEvent.click(within(dialog).getByRole('button', { name: /^Cancel/ }));
    await retry.finish(refused);
    await errorShown();
    expect(mockToast).toHaveBeenCalledWith('error', expect.stringContaining('may already be saved'));
    expect(stored()).toMatchObject({ saved: false });
  });

  it('keeps the key and day of a Record Anyway whose reply was lost, and says so after a reload', async () => {
    replies(duplicate, lost, lost);
    const view = open();
    send(await form());
    fireEvent.click(await screen.findByRole('button', { name: /Record Anyway/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Confirm Record Anyway/ }));
    await errorShown();
    expect(stored()).toMatchObject({ override: true });
    send(await screen.findByRole('dialog', { name: 'Record Payment' }));
    await sent(3);
    expect(payCalls()[1].p_idempotency_key).toBe(payCalls()[0].p_idempotency_key);
    expect(payCalls()[2].p_idempotency_key).toBe(payCalls()[0].p_idempotency_key);
    expect(payCalls()[2].p_payment_date).toBe(payCalls()[1].p_payment_date);
    view.unmount();
    open();
    await clickRecord();
    expect(within(await notice()).getByText(/You chose Record Anyway/)).toBeVisible();
  });

  it('shows a payment lost on an invoice when Payments is opened', async () => {
    replies(lost);
    open();
    await loseFirstPayment();
    await go('Go Payments', 'Check the previous payment');
    expect(await screen.findByText(/INV-A/)).toBeVisible();
    expect(screen.queryByRole('combobox', { name: 'Customer' })).toBeNull();
  });

  it('shows a payment lost on Payments, saved by the earlier version, on an invoice', async () => {
    localStorage.setItem(STORE, JSON.stringify({
      customerId: 'cust-1', cents: 2500, paymentDate: '2026-12-20', override: false, id: 'old', started: Date.now(), sentAt: Date.now(), saved: false,
    }));
    open();
    await clickRecord();
    const dialog = await notice();
    expect(await within(dialog).findByText(/Big Farm #77/)).toHaveTextContent('$25.00');
    expect(within(dialog).queryByText(/invoice INV/i)).toBeNull();
    expect(payCalls()).toHaveLength(0);
  });

  it('a second tab sends nothing while the first is waiting', async () => {
    const wait = held();
    mockRpc.mockImplementation((name: string) => (name === 'allocate_payment' ? wait.reply : Promise.resolve({ data: null, error: null })));
    const one = open();
    const two = open('/invoices/inv-b');
    fireEvent.click(await within(two.container).findByRole('button', { name: 'Record payment' }));
    const second = await screen.findByRole('dialog', { name: 'Record Payment' });
    fireEvent.click(await within(one.container).findByRole('button', { name: 'Record payment' }));
    await waitFor(() => expect(screen.getAllByRole('dialog', { name: 'Record Payment' })).toHaveLength(2));
    const first = screen.getAllByRole('dialog', { name: 'Record Payment' }).find(d => d !== second)!;
    send(first);
    await sent(1);
    send(second);
    expect(await within(second).findByText(/another tab is handling/)).toBeVisible();
    expect(payCalls()).toHaveLength(1);
    await wait.finish(receipt());
  });

  it('a form left open while another tab settled a payment cannot send; reopening it reloads the invoice first', async () => {
    open();
    const dialog = await form();
    localStorage.setItem(`${STORE}:resolved`, 'settled-elsewhere');
    send(dialog);
    expect(await within(dialog).findByText(/handled in another tab/)).toBeVisible();
    expect(within(dialog).getByRole('button', { name: /Record Payment/ })).toBeDisabled();
    expect(payCalls()).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: /^Cancel/ }));

    invoices = [{ ...invoiceA, balance_cents: 40000 }, invoiceB];
    await clickRecord();
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('info', expect.stringContaining('another tab')));
    expect(screen.queryByRole('dialog')).toBeNull();
    const fresh = await form();
    expect(within(fresh).getByLabelText('Amount ($)')).toHaveValue('400.00');
  });

  it('a payment lost while moving to another invoice shows there once the wait ends', async () => {
    const wait = held();
    mockRpc.mockImplementation((name: string) => (name === 'allocate_payment' ? wait.reply : Promise.resolve({ data: null, error: null })));
    open();
    send(await form());
    await sent(1);
    await go('Go B', 'INV-B');
    expect(screen.getByRole('button', { name: 'Record payment' })).toBeDisabled();
    await wait.finish(lost);
    await clickRecord();
    await notice();
    await confirmChecked();
    expect(stored()).toBeNull();
  });

  it('a payment confirmed after moving to another invoice leaves no warning behind', async () => {
    const wait = held();
    mockRpc.mockImplementation((name: string) => (name === 'allocate_payment' ? wait.reply : Promise.resolve({ data: null, error: null })));
    open();
    send(await form());
    await sent(1);
    await go('Go B', 'INV-B');
    await wait.finish(receipt());
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Payment of $500.00 recorded on invoice INV-A'));
    expect(stored()).toBeNull();
    await form();
  });

  it('a payment confirmed after leaving the page is shown as already saved, with no late message', async () => {
    const wait = held();
    mockRpc.mockImplementation((name: string) => (name === 'allocate_payment' ? wait.reply : Promise.resolve({ data: null, error: null })));
    open();
    send(await form());
    await sent(1);
    await go('Go Other', 'Somewhere else');
    await wait.finish(receipt());
    expect(mockToast).not.toHaveBeenCalledWith('success', expect.anything());
    await go('Go B', 'INV-B');
    await clickRecord();
    const dialog = await screen.findByRole('dialog', { name: 'Payment already saved' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(stored()).toBeNull());
    await form();
  });

  it.each([['confirmed', receipt()], ['lost', lost], ['refused', refused]])('a reply (%s) that lands after leaving and coming back does not touch the new visit', async (outcome, reply) => {
    const wait = held();
    mockRpc.mockImplementation((name: string) => (name === 'allocate_payment' ? wait.reply : Promise.resolve({ data: null, error: null })));
    open();
    send(await form());
    await sent(1);
    await go('Go B', 'INV-B');
    await go('Go A', 'INV-A');
    expect(await screen.findByRole('button', { name: 'Record payment' })).toBeDisabled();
    await wait.finish(reply);
    replies();
    await clickRecord();
    if (outcome === 'lost') {
      await notice();
      await confirmChecked();
      await clickRecord();
    }
    expect(stored()).toBeNull();
    const dialog = await screen.findByRole('dialog', { name: 'Record Payment' });
    expect(within(dialog).getByLabelText('Amount ($)')).toBeEnabled();
    send(dialog);
    await sent(2);
    expect(payCalls()[1].p_idempotency_key).not.toBe(payCalls()[0].p_idempotency_key);
  });

  it.each([['still signed in', false], ['signed out', true]])('a payment refused after leaving the page (%s)', async (_name, signedOut) => {
    const wait = held();
    mockRpc.mockImplementation((name: string) => (name === 'allocate_payment' ? wait.reply : Promise.resolve({ data: null, error: null })));
    open();
    send(await form());
    await sent(1);
    await go('Go Other', 'Somewhere else');
    auth.signedOut = signedOut;
    await wait.finish(refused);
    expect(stored()).toBeNull();
    if (signedOut) expect(mockToast).not.toHaveBeenCalled();
    else await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/\$500\.00.*INV-A.*was refused\. It was not saved/), { sticky: true }));
  });

  it('a double click sends once', async () => {
    open();
    const button = within(await form()).getByRole('button', { name: /Record Payment/ });
    act(() => { button.click(); button.click(); });
    await successShown();
    expect(payCalls()).toHaveLength(1);
  });

  it.each(['storage', 'lock'])('sends nothing when the browser cannot protect the payment (%s)', async missing => {
    open();
    const dialog = await form();
    if (missing === 'lock') Reflect.deleteProperty(navigator, 'locks');
    else vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
    send(dialog);
    expect(await within(dialog).findByText(/Cannot protect this payment/)).toBeVisible();
    expect(payCalls()).toHaveLength(0);
    await waitFor(() => expect(within(dialog).getByRole('button', { name: /Record Payment/ })).toBeEnabled());
  });

  it.each([['credit memo', -20000], ['zero balance', 0]])('confirms a payment on a %s, which all goes to prepay', async (_name, balance) => {
    invoices = [{ ...invoiceA, balance_cents: balance, invoice_type: balance < 0 ? 'credit_memo' : 'chemical_sale' }];
    replies(receipt(0, 10000));
    open();
    const dialog = await form();
    fireEvent.change(within(dialog).getByLabelText('Amount ($)'), { target: { value: '100' } });
    send(dialog);
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Payment of $100.00 recorded. $100.00 added as prepay credit'));
    expect(payCalls()[0].p_allocations).toEqual([]);
    expect(stored()).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([
    ['lost', lost, /^The \$500\.00 payment on invoice INV-A was not confirmed\. It may already be saved/],
    ['refused', refused, /^The \$500\.00 payment on invoice INV-A was refused\. It was not saved\./],
    ['a duplicate', duplicate, /^The \$500\.00 payment on invoice INV-A was refused as a possible duplicate\. It was not saved/],
  ])('names the invoice when a reply lands after moving to another one (%s)', async (_name, reply, text) => {
    const wait = held();
    mockRpc.mockImplementation((name: string) => (name === 'allocate_payment' ? wait.reply : Promise.resolve({ data: null, error: null })));
    open();
    send(await form());
    await sent(1);
    await go('Go B', 'INV-B');
    await wait.finish(reply);
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(text), { sticky: true }));
  });

  it('says a payment was not confirmed in plain words when the reply is empty', async () => {
    replies({ data: null, error: null });
    open();
    send(await form());
    await errorShown();
    expect(mockToast).toHaveBeenCalledWith('error', 'The $500.00 payment on invoice INV-A was not confirmed. It may already be saved.');
  });

  it('refuses a retry after 23 hours, before the database can forget the first attempt', async () => {
    replies(lost);
    open();
    await loseFirstPayment();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 23 * 60 * 60 * 1000 });
    try {
      const dialog = screen.getByRole('dialog', { name: 'Record Payment' });
      send(dialog);
      expect(await within(dialog).findByText(/Finish checking the earlier payment first/)).toBeVisible();
      expect(within(dialog).queryByText(/Click Record Payment/)).toBeNull();
      expect(payCalls()).toHaveLength(1);
      expect(stored()).toMatchObject({ saved: false });
    } finally { vi.useRealTimers(); }
  });

  it('retries a payment filled for the early-pay discount with the same split', async () => {
    const offer = { invoice_id: 'inv-a', offer_cents: 1000, discount_date: '2099-01-01', base_cents: 50000, rate_pct: 2, taken_cents: 0, paid_on: null, taken_on: null, blocked: null };
    invoices = [{ ...invoiceA, discount_earned_cents: 1000 }];
    const answers: unknown[] = [lost, receipt(49000, 6000)];
    mockRpc.mockImplementation((name: string) => Promise.resolve(
      name === 'allocate_payment' ? answers.shift() : { data: name === 'get_invoice_early_pay' ? [offer] : null, error: null }));
    open();
    const dialog = await form();
    fireEvent.change(within(dialog).getByLabelText('Amount ($)'), { target: { value: '550' } });
    fireEvent.click(await within(dialog).findByRole('button', { name: /^Fill \$490\.00/ }));
    send(dialog);
    await errorShown();
    expect(await within(dialog).findByText(/\(\$490\.00 to this invoice, \$60\.00 to prepay\)/)).toBeVisible();
    fireEvent.click(within(dialog).getByRole('button', { name: /^Cancel/ }));
    send(await form());
    await sent(2);
    expect(payCalls()[0].p_allocations).toEqual([{ invoice_id: 'inv-a', amount_cents: 49000 }]);
    expect(payCalls()[1]).toEqual(payCalls()[0]);
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Payment of $550.00 recorded. $60.00 added as prepay credit'));
  });

  it('keeps a saved payment from being entered again when its warning cannot be removed', async () => {
    const view = open();
    const dialog = await form();
    const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('blocked'); });
    send(dialog);
    await successShown();
    remove.mockRestore();
    expect(stored()).toMatchObject({ saved: true });
    const again = await form();
    send(again);
    expect(await within(again).findByText(/Finish checking the earlier payment first/)).toBeVisible();
    expect(payCalls()).toHaveLength(1);
    view.unmount();
    open();
    await clickRecord();
    expect(await screen.findByRole('dialog', { name: 'Payment already saved' })).toBeVisible();
  });

  it('does not send Record Anyway after another tab settled a payment', async () => {
    replies(duplicate);
    open();
    send(await form());
    fireEvent.click(await screen.findByRole('button', { name: /Record Anyway/ }));
    localStorage.setItem(`${STORE}:resolved`, 'settled-elsewhere');
    fireEvent.click(await screen.findByRole('button', { name: /Confirm Record Anyway/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Record Payment' });
    expect(await within(dialog).findByText(/handled in another tab/)).toBeVisible();
    expect(screen.queryByText('Possible Duplicate Payment')).toBeNull();
    expect(payCalls()).toHaveLength(1);
  });

  it('never treats a confirmed payment as unconfirmed, even if showing it fails', async () => {
    replies(lost, receipt());
    open();
    await loseFirstPayment();
    mockToast.mockImplementation((type: string) => { if (type === 'success') throw new Error('toast failed'); });
    try {
      send(screen.getByRole('dialog', { name: 'Record Payment' }));
      await sent(2);
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(stored()).toBeNull();
      expect(mockToast).not.toHaveBeenCalledWith('error', expect.anything());
      expect(within(await form()).getByLabelText('Amount ($)')).toBeEnabled();
    } finally { mockToast.mockReset(); }
  });

  it('the office can check too, and another login on this computer sees nothing of it', async () => {
    replies(lost);
    auth.role = 'office';
    const view = open();
    await loseFirstPayment();
    view.unmount();
    auth.id = 'user-2';
    const other = open();
    expect(within(await form()).getByLabelText('Amount ($)')).toBeEnabled();
    other.unmount();
    auth.id = 'user-1';
    open();
    await clickRecord();
    const dialog = await notice();
    await waitFor(() => expect(document.activeElement).toHaveTextContent(/Confirmation was lost/));
    expect(within(dialog).getAllByRole('heading')).toHaveLength(1);
  });
});
