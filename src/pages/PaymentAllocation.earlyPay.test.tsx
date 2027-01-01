/**
 * PaymentAllocation.earlyPay.test.tsx — M5: the early-pay discount line on Record Payment (approved mockup, 1 Dec):
 * the offer with Fill, the filled line with Undo, a near miss, an offer ended by the payment date, the check-matches
 * hint, the discount in the totals bar and in the success card (read back from get_invoice_early_pay).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
// One router package for the page and the test, as useUnsavedChanges' useBlocker comes from
// 'react-router' (the same setup as QuoteBuilder.saveNavigation.test.tsx).
import { createMemoryRouter, RouterProvider } from 'react-router';
vi.mock('react-router-dom', async () => vi.importActual('react-router'));

const { mockFrom, mockRpc, mockToast, mockAuth, idemKeyGeneration } = vi.hoisted(() => ({
  mockAuth: { role: 'admin', deniedPages: [] as string[] },
  idemKeyGeneration: { n: 0 },
  mockFrom: vi.fn(),
  mockRpc: vi.fn().mockImplementation(() => Promise.resolve({ data: null, error: null })),
  mockToast: vi.fn(),
}));

function buildChain(result: { data: unknown; error: unknown }): Record<string, unknown> {
  const self: Record<string, unknown> = {};
  const method = (..._args: unknown[]) => self;
  const methods = ['select', 'insert', 'update', 'upsert', 'delete', 'eq', 'neq',
    'gt', 'gte', 'lt', 'lte', 'like', 'ilike', 'is', 'in', 'contains',
    'containedBy', 'range', 'filter', 'not', 'or', 'and', 'match',
    'order', 'limit', 'offset', 'single', 'maybeSingle', 'csv',
    'rollback', 'returns', 'textSearch', 'overlaps', 'abortSignal'];
  for (const m of methods) self[m] = method;
  // The open credit memo read is its own list: none here.
  self.eq = (column: unknown, value: unknown) => (column === 'invoice_type' && value === 'credit_memo' ? buildChain({ data: [], error: null, count: 0 } as { data: unknown; error: unknown }) : self);
  const promise = Promise.resolve(result);
  self.then = promise.then.bind(promise);
  self.catch = promise.catch.bind(promise);
  self.finally = promise.finally.bind(promise);
  return self;
}

vi.mock('../lib/db', () => ({
  supabase: { from: mockFrom, rpc: mockRpc },
  checkMutationResult: vi.fn(),
  assertRpcResult: vi.fn((d) => d),
  sanitizeError: vi.fn((e: unknown) => (e as Error)?.message || 'Error'),
  hasRpcCode: (e: unknown, code: string) => String((e as { message?: unknown } | null)?.message ?? '').startsWith(code),
  rpcAuthErrorMessage: (e: unknown) => (String((e as { message?: unknown } | null)?.message ?? '').startsWith('ACTOR_MISMATCH') ? 'Your sign-in could not be verified.' : null),
  RpcErrorCodes: new Proxy({}, { get: (_target, name) => name }),
}));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: 'user-1', role: mockAuth.role, full_name: 'Test User' }, role: mockAuth.role, deniedPages: mockAuth.deniedPages }),
}));

vi.mock('../components/ui/Toast', () => ({
  useToast: () => ({ toast: mockToast }),
}));

vi.mock('../hooks/useIdempotencyKey', () => ({
  // A reset hands out a new key, so a test that expects one key across retries fails if one is reset.
  useIdempotencyKey: () => ({
    getKey: () => `test-idem-key-${idemKeyGeneration.n}`,
    resetKey: () => { idemKeyGeneration.n += 1; },
    getKeyFor: () => 'test-idem-key',
    resetKeyFor: vi.fn(),
  }),
}));

// parseCents is deliberately NOT mocked: the real parser refuses more than two
// decimals (null) and a rounding stand-in would let this page's refusal branches
// pass whether or not they work (2026-09-03).

import '../test-utils/paymentLocks';
import PaymentAllocation from './PaymentAllocation';

// A data router, as in the app, so the unsaved-changes guard (useBlocker) runs for real.
function renderPayments() {
  const router = createMemoryRouter(
    [
      { path: '/payments', element: <PaymentAllocation /> },
      { path: '/elsewhere', element: <p>Somewhere else</p> },
    ],
    { initialEntries: ['/payments'] },
  );
  return { router, ...render(<RouterProvider router={router} />) };
}

const customer = { id: 'cust-1', farm_name: 'Hartley Farms', account_number: '1042', prepay_balance_cents: 0 };
const inv = (id: string, number: string, balance: number, offer: number, date: string | null, invoiceDate = '2026-11-20') => ({
  id, invoice_number: number, invoice_date: invoiceDate, due_date: null, invoice_type: 'chemical_sale',
  total_amount_cents: balance, balance_cents: balance, discount_earned_cents: offer, discount_date: date,
});

// The invoices on screen, so the early-pay read answers with each one's offer and date unless a test says otherwise.
let listed: Array<{ id: string; discount_earned_cents: number; discount_date: string | null }> = [];
function tables(invoices: unknown[]) {
  listed = invoices as typeof listed;
  mockFrom.mockImplementation((table: string) => buildChain(
    table === 'customers' ? { data: [customer], error: null }
      : table === 'invoices' ? { data: invoices, error: null, count: invoices.length } as { data: unknown; error: unknown }
        : { data: [], error: null, count: 0 } as { data: unknown; error: unknown },
  ));
}

async function pickCustomer() {
  renderPayments();
  fireEvent.change(screen.getByPlaceholderText('Search by name or account #...'), { target: { value: 'Hart' } });
  fireEvent.click(await screen.findByRole('option', { name: /Hartley Farms/ }));
}

// get_invoice_early_pay as the database answers it on load: offers still open unless a test says otherwise.
function earlyPayRead(overrides: Record<string, { blocked?: string | null; taken_cents?: number; offer_cents?: number; discount_date?: string | null }> = {}) {
  return (ids: string[]) => ({ data: ids.map((id) => {
    const row = listed.find((i) => i.id === id);
    return { invoice_id: id, offer_cents: row?.discount_earned_cents ?? 0, discount_date: row?.discount_date ?? null, blocked: null, taken_cents: 0, ...(overrides[id] ?? {}) };
  }), error: null });
}

describe('Record Payment: early-pay discount (M5)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const read = earlyPayRead();
    mockRpc.mockImplementation((name: string, args?: { p_invoice_ids?: string[] }) => Promise.resolve(name === 'get_invoice_early_pay'
      ? read(args?.p_invoice_ids ?? []) : { data: null, error: null }));
  });
  afterEach(() => cleanup());

  it.each([
    ['2026-03-09T05:00:00Z', '2026-02-06', '2025-12-08'],
    ['2026-11-02T06:00:00Z', '2026-10-02', '2026-08-03'],
  ])('ages every invoice on the Chicago date at %s without resetting the draft', async (midnight, day30, day90) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.parse(midnight) - 1);
      tables([
        inv('a', 'INV-30', 20000, 0, null, day30),
        inv('b', 'INV-90', 30000, 0, null, day90),
        inv('c', 'INV-FUTURE', 10000, 0, null, '2099-01-01'),
      ]);
      await pickCustomer();
      expect(await screen.findByText('30d')).toBeInTheDocument();
      expect(screen.getByText('90d')).toBeInTheDocument();
      const check = screen.getByLabelText('Check Amount');
      fireEvent.change(check, { target: { value: '25' } });
      const allocation = screen.getByLabelText('Allocate to INV-30');
      fireEvent.change(allocation, { target: { value: '12' } });
      vi.setSystemTime(Date.parse(midnight));
      fireEvent.change(check, { target: { value: '26' } });
      expect(screen.getByText('31d')).toBeInTheDocument();
      expect(screen.getByText('91d')).toBeInTheDocument();
      expect(screen.getByText('0d')).toBeInTheDocument();
      expect(screen.getByLabelText('Allocate to INV-30')).toHaveValue('12.00');
    } finally {
      vi.useRealTimers();
    }
  });

  it('offers the discount, fills the discounted amount, shows it in the totals and moves focus to Undo', async () => {
    tables([inv('i-37', 'CS-2026-0037', 123700, 2474, '2099-12-11')]);
    await pickCustomer();
    expect(await screen.findByText(/Early-pay discount/)).toBeInTheDocument();
    expect(screen.getByText('$24.74')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '1212.26' } });
    fireEvent.click(screen.getByRole('button', { name: 'Fill $1,212.26 on CS-2026-0037 to take the $24.74 discount' }));
    expect(screen.getByLabelText('Allocate to CS-2026-0037')).toHaveValue('1212.26');
    expect(screen.getByText(/\$1,212\.26 filled: pays in full with the early-pay discount\./)).toBeInTheDocument();
    const undo = screen.getByRole('button', { name: 'Undo the fill on CS-2026-0037' });
    await waitFor(() => expect(undo).toHaveFocus());
    const totals = screen.getByRole('region', { name: 'Payment totals' });
    expect(within(totals).getByText('$24.74')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('CS-2026-0037: early-pay discount $24.74 will be taken.');
    fireEvent.click(undo);
    expect(screen.getByLabelText('Allocate to CS-2026-0037')).toHaveValue('');
  });

  it('focuses the restored partial payment after the matching check is undone', async () => {
    tables([inv('i-37', 'CS-2026-0037', 123700, 2474, '2099-12-11')]);
    await pickCustomer();
    await screen.findByText(/Early-pay discount/);
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '1212.26' } });
    const amount = screen.getByLabelText('Allocate to CS-2026-0037');
    fireEvent.change(amount, { target: { value: '25' } });
    fireEvent.click(screen.getByRole('button', { name: 'Fill CS-2026-0037' }));
    const undo = screen.getByRole('button', { name: 'Undo the fill on CS-2026-0037' });
    expect(undo).toHaveFocus();
    fireEvent.click(undo);
    expect(amount).toHaveValue('25.00');
    expect(amount).toHaveFocus();
  });

  it('Undo puts back what Fill replaced', async () => {
    tables([inv('i-37', 'CS-2026-0037', 123700, 2474, '2099-12-11')]);
    await pickCustomer();
    await screen.findByText(/Early-pay discount/);
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '1230' } });
    fireEvent.change(screen.getByLabelText('Allocate to CS-2026-0037'), { target: { value: '1230' } });
    fireEvent.click(screen.getByRole('button', { name: /^Fill \$1,212\.26/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Undo the fill on CS-2026-0037' }));
    expect(screen.getByLabelText('Allocate to CS-2026-0037')).toHaveValue('1230.00');
  });

  it('keeps match Fill and Clear unavailable during a failed invoice refresh and retry', async () => {
    const rows = [inv('a', 'A', 30000, 0, null), inv('b', 'B', 30000, 600, '2099-12-11')];
    tables(rows);
    await pickCustomer();
    await screen.findByText(/Early-pay discount/);
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '294' } });
    fireEvent.change(screen.getByLabelText('Allocate to A'), { target: { value: '25' } });
    expect(screen.getByRole('button', { name: 'Fill B' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Clear' })).toBeEnabled();

    mockFrom.mockImplementation((table: string) => buildChain(table === 'customers'
      ? { data: [customer], error: null } : { data: null, error: { message: 'network' } }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Customer' }), { target: { value: 'Hart' } });
    fireEvent.click(await screen.findByRole('option', { name: /Hartley Farms/ }));
    const retry = await screen.findByRole('button', { name: /Try again/ });
    const expectLocked = () => {
      expect(screen.queryByLabelText('Allocate to A')).not.toBeInTheDocument();
      expect(screen.queryByText(/This check matches/)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Fill B' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Clear' })).toBeDisabled();
      expect(screen.getByRole('button', { name: /Apply Payment/ })).toBeDisabled();
      expect(screen.getByText('Allocated:').parentElement!).toHaveTextContent('$25.00');
    };
    expectLocked();
    tables(rows);
    fireEvent.click(retry);
    expectLocked();

    expect(await screen.findByLabelText('Allocate to A')).toHaveValue('25.00');
    expect(screen.getByLabelText('Allocate to B')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Clear' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Fill B' }));
    expect(screen.getByLabelText('Allocate to A')).toHaveValue('');
    expect(screen.getByLabelText('Allocate to B')).toHaveValue('294.00');
    expect(mockRpc).not.toHaveBeenCalledWith('allocate_payment', expect.anything());
  });

  it('uses the offer and date from the database read, not the list (Sol H4)', async () => {
    tables([inv('i-37', 'CS-2026-0037', 123700, 2474, '2099-12-11')]);
    const read = earlyPayRead({ 'i-37': { offer_cents: 1000, discount_date: '2099-12-20' } });
    mockRpc.mockImplementation((name: string, args?: { p_invoice_ids?: string[] }) => Promise.resolve(name === 'get_invoice_early_pay'
      ? read(args?.p_invoice_ids ?? []) : { data: null, error: null }));
    await pickCustomer();
    expect(await screen.findByText('$10.00')).toBeInTheDocument();
    expect(screen.getByText('Dec 20, 2099')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Fill \$1,227\.00 on CS-2026-0037/ })).toBeInTheDocument();
  });

  it('Undo on one invoice puts back only what its own Fill changed (Sol H5)', async () => {
    tables([inv('i-37', 'CS-2026-0037', 123700, 2474, '2099-12-11'), inv('i-41', 'CS-2026-0041', 85620, 1712, '2099-12-11')]);
    await pickCustomer();
    await screen.findAllByText(/Early-pay discount/);
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '5000' } });
    fireEvent.click(screen.getByRole('button', { name: /^Fill \$1,212\.26 on CS-2026-0037/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Fill \$839\.08 on CS-2026-0041/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Undo the fill on CS-2026-0037' }));
    expect(screen.getByLabelText('Allocate to CS-2026-0037')).toHaveValue('');
    expect(screen.getByLabelText('Allocate to CS-2026-0041')).toHaveValue('839.08');
    expect(screen.getByRole('button', { name: /^Fill \$1,212\.26 on CS-2026-0037/ })).toHaveFocus();
  });

  it('never offers a discount the database has ruled out or already took (Sol r1)', async () => {
    tables([inv('i-37', 'CS-2026-0037', 71226, 2474, '2099-12-11'), inv('i-38', 'CS-2026-0038', 121226, 2474, '2099-12-11')]);
    const read = earlyPayRead({ 'i-37': { blocked: 'late' }, 'i-38': { taken_cents: 2474 } });
    mockRpc.mockImplementation((name: string, args?: { p_invoice_ids?: string[] }) => Promise.resolve(name === 'get_invoice_early_pay'
      ? read(args?.p_invoice_ids ?? []) : { data: null, error: null }));
    await pickCustomer();
    expect(await screen.findByText(/No early-pay discount: an earlier payment on this invoice was dated after Dec 11, 2099\./)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Fill/ })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Allocate to CS-2026-0038')).not.toHaveAttribute('aria-describedby');
  });

  it('shows exact payoff cents in the payment hint at the safe boundary', async () => {
    tables([inv('i-37', 'CS-2026-0037', Number.MAX_SAFE_INTEGER, 500, '2099-12-11')]);
    await pickCustomer();
    const fill = await screen.findByRole('button', { name: /^Fill .* on CS-2026-0037/ });
    expect(fill).toHaveTextContent('Fill $90,071,992,547,404.91');
    expect(fill).toHaveAccessibleName('Fill $90,071,992,547,404.91 on CS-2026-0037 to take the $5.00 discount');
  });

  it('shows no early-pay line when the read is missing (before the migration)', async () => {
    tables([inv('i-37', 'CS-2026-0037', 123700, 2474, '2099-12-11')]);
    mockRpc.mockImplementation(() => Promise.resolve({ data: null, error: { code: 'PGRST202', message: 'not found' } }));
    await pickCustomer();
    expect(await screen.findByLabelText('Allocate to CS-2026-0037')).not.toHaveAttribute('aria-describedby');
    expect(screen.queryByText(/Early-pay discount/)).not.toBeInTheDocument();
  });

  it('turns Fill off when the check is used up, and warns on a near miss with the discounted amount', async () => {
    tables([inv('i-37', 'CS-2026-0037', 123700, 2474, '2099-12-11')]);
    await pickCustomer();
    await screen.findByText(/Early-pay discount/);
    expect(screen.getByRole('button', { name: /^Fill \$1,212\.26 on CS-2026-0037/ })).toBeDisabled();
    expect(screen.getByText('Not enough left of this check')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '1230' } });
    fireEvent.change(screen.getByLabelText('Allocate to CS-2026-0037'), { target: { value: '1230' } });
    expect(screen.getByText('Leaves $7.00 owing, so no early-pay discount.')).toBeInTheDocument();
    expect(screen.getByText(/\(\$17\.74 of the check goes to prepay\)/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '9999999999.99' } });
    expect(screen.getByText(/\$9,999,998,787\.73 of the check goes to prepay/)).toBeVisible();
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '90071992547409.93' } });
    expect(screen.queryByText(/of the check goes to prepay/)).toBeNull();
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '1230' } });
    fireEvent.change(screen.getByLabelText('Allocate to CS-2026-0037'), { target: { value: '500' } });
    expect(screen.getByText(/Part payment: no discount yet\. It is taken if the rest \(\$712\.26\)/)).toBeInTheDocument();
  });

  it('says an offer ended when the payment date is past it, and shows nothing without an offer', async () => {
    tables([inv('i-29', 'CS-2026-0029', 64000, 1280, '2020-11-20'), inv('i-40', 'CS-2026-0040', 50000, 0, null)]);
    await pickCustomer();
    expect(await screen.findByText(/Early-pay discount ended Nov 20, 2020/)).toBeInTheDocument();
    expect(screen.getAllByText(/Early-pay discount/)).toHaveLength(1);
    expect(screen.getByLabelText('Allocate to CS-2026-0029')).toHaveAttribute('aria-describedby', 'early-pay-i-29');
    expect(screen.getByLabelText('Allocate to CS-2026-0040')).not.toHaveAttribute('aria-describedby');
  });

  it('returns focus to the same allocation when Undo leaves too little for Fill', async () => {
    tables([inv('i-29', 'CS-2026-0029', 64000, 0, null), inv('i-37', 'CS-2026-0037', 123700, 2474, '2099-12-11')]);
    await pickCustomer();
    await screen.findByText(/Early-pay discount/);
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '1212.26' } });
    const first = screen.getByLabelText('Allocate to CS-2026-0029');
    fireEvent.change(first, { target: { value: '25' } });
    fireEvent.click(screen.getByRole('button', { name: 'Fill CS-2026-0037' }));
    fireEvent.click(screen.getByRole('button', { name: 'Undo the fill on CS-2026-0037' }));
    expect(first).toHaveValue('25.00');
    expect(screen.getByRole('button', { name: /^Fill \$1,212\.26 on CS-2026-0037/ })).toBeDisabled();
    expect(screen.getByLabelText('Allocate to CS-2026-0037')).toHaveFocus();
  });

  it('hides the matching Fill during a customer search without changing the split', async () => {
    tables([inv('i-29', 'CS-2026-0029', 64000, 0, null, '2026-11-10'), inv('i-37', 'CS-2026-0037', 123700, 2474, '2099-12-11')]);
    await pickCustomer();
    await screen.findByText(/Early-pay discount/);
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '1212.26' } });
    const previous = screen.getByLabelText('Allocate to CS-2026-0029');
    fireEvent.change(previous, { target: { value: '25' } });
    const customerBox = screen.getByRole('combobox', { name: 'Customer' });
    const match = () => screen.queryByRole('button', { name: 'Fill CS-2026-0037' });
    expect(match()).toBeEnabled();
    fireEvent.change(customerBox, { target: { value: 'Other farm' } });
    expect(match()).toBeNull();
    fireEvent.blur(customerBox);
    expect(match()).toBeNull();
    expect(previous).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Clear' })).toBeDisabled();
    expect(screen.getByRole('button', { name: /^Fill .* on CS-2026-0037/ })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /keep Hartley Farms/i }));
    expect(previous).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Clear' })).toBeEnabled();
    expect(match()).toBeEnabled();
    expect(previous).toHaveValue('25.00');
    expect(screen.getByLabelText('Allocate to CS-2026-0037')).toHaveValue('');
    fireEvent.click(screen.getByRole('button', { name: 'Fill CS-2026-0037' }));
    fireEvent.change(customerBox, { target: { value: 'Other farm' } });
    expect(screen.getByRole('button', { name: 'Undo the fill on CS-2026-0037' })).toBeDisabled();
    fireEvent.keyDown(customerBox, { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'Undo the fill on CS-2026-0037' })).toBeEnabled();
  });

  it('names the invoice a check matches with its discount and fills only that one', async () => {
    tables([inv('i-29', 'CS-2026-0029', 64000, 0, null, '2026-11-10'), inv('i-37', 'CS-2026-0037', 123700, 2474, '2099-12-11')]);
    await pickCustomer();
    await screen.findByText(/Early-pay discount/);
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '1212.26' } });
    fireEvent.click(screen.getByRole('button', { name: /Auto-Allocate/ }));
    expect(screen.getByText(/This check matches/)).toHaveTextContent('This check matches CS-2026-0037 with its early-pay discount. It is allocated to other invoices now.');
    fireEvent.click(screen.getByRole('button', { name: 'Fill CS-2026-0037' }));
    expect(screen.getByLabelText('Allocate to CS-2026-0029')).toHaveValue('');
    expect(screen.getByLabelText('Allocate to CS-2026-0037')).toHaveValue('1212.26');
    expect(screen.queryByText(/This check matches/)).not.toBeInTheDocument();
  });

  describe('Undo after a split changes (#4052)', () => {
    const rows = [inv('b', 'B', 30000, 600, '2099-12-11', '2020-01-01'), inv('a', 'A', 30000, 0, null, '2020-01-02')];
    const edit = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
    const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
    const undo = () => click('Undo the fill on B');
    const expectEmpty = () => {
      expect(screen.getByLabelText('Allocate to A')).toHaveValue('');
      expect(screen.getByLabelText('Allocate to B')).toHaveValue('');
    };
    async function match() {
      tables(rows);
      await pickCustomer();
      await screen.findByText(/Early-pay discount/);
      edit('Check Amount', '294');
      edit('Allocate to A', '25');
      expect(screen.getByRole('button', { name: /^Fill \$294.00 on B/ })).toBeDisabled();
      click('Fill B');
      expect(screen.getByLabelText('Allocate to A')).toHaveValue('');
      expect(screen.getByLabelText('Allocate to B')).toHaveValue('294.00');
    }
    async function choose() {
      fireEvent.change(screen.getByRole('combobox', { name: 'Customer' }), { target: { value: 'Hart' } });
      fireEvent.click(await screen.findByRole('option', { name: /Hartley Farms/ }));
    }
    function manualUndo() {
      edit('Check Amount', '294');
      edit('Allocate to B', '294');
      undo();
      expectEmpty();
    }

    it('never brings back a discarded split after Clear and a manual discount entry', async () => {
      await match();
      click('Clear');
      expectEmpty();
      manualUndo();
      expect(screen.getByText('Allocated:').parentElement!).toHaveTextContent('$0.00');
      expect(mockRpc).not.toHaveBeenCalledWith('allocate_payment', expect.anything());
    });

    it('keeps an immediate Undo through a refused full payment, but retires it on Auto-Allocate', async () => {
      await match();
      click(/Pay full balance/);
      undo();
      expect(screen.getByLabelText('Allocate to A')).toHaveValue('25.00');
      click('Fill B');
      click(/Auto-Allocate/);
      undo();
      expectEmpty();
    });

    it('retires the match when its own row is retyped, even for the same cents', async () => {
      await match();
      edit('Allocate to B', '294');
      undo();
      expectEmpty();
    });

    it('keeps the match when the edit is refused for excess precision', async () => {
      await match();
      edit('Allocate to B', '294.005');
      undo();
      expect(screen.getByLabelText('Allocate to A')).toHaveValue('25.00');
      expect(screen.getByLabelText('Allocate to B')).toHaveValue('');
    });

    it('keeps a newer manual clear on a row the match had replaced', async () => {
      await match();
      edit('Allocate to A', '5');
      edit('Allocate to A', '');
      undo();
      expectEmpty();
    });

    it('restores the filled row without undoing a later edit on another invoice', async () => {
      tables(rows);
      await pickCustomer();
      await screen.findByText(/Early-pay discount/);
      edit('Check Amount', '600');
      edit('Allocate to B', '299');
      click(/^Fill \$294.00 on B/);
      edit('Allocate to A', '25');
      edit('Check Amount', '500');
      edit('Method', 'ach');
      edit('Reference #', 'test-ref');
      edit('Notes', 'Test transfer');
      const date = screen.getByRole('group', { name: 'Payment date' });
      const year = within(date).getAllByRole('spinbutton').find((part) => part.getAttribute('data-type') === 'year')!;
      fireEvent.keyDown(year, { key: 'ArrowDown' });
      undo();
      expect(screen.getByLabelText('Allocate to B')).toHaveValue('299.00');
      expect(screen.getByLabelText('Allocate to A')).toHaveValue('25.00');
    });

    it('forgets a row Fill after paying in full and clearing the split', async () => {
      tables(rows);
      await pickCustomer();
      await screen.findByText(/Early-pay discount/);
      edit('Check Amount', '600');
      edit('Allocate to B', '299');
      click(/^Fill \$294.00 on B/);
      click(/Pay full balance/);
      expect(screen.getByLabelText('Allocate to B')).toHaveValue('300.00');
      click('Clear');
      manualUndo();
    });

    it('keeps Undo when Retry retains the split and drops it when the list changes', async () => {
      await match();
      mockFrom.mockImplementation((table: string) => buildChain(table === 'customers'
        ? { data: [customer], error: null } : { data: null, error: { message: 'network' } }));
      await choose();
      const retry = await screen.findByRole('button', { name: /Try again/ });
      tables(rows);
      fireEvent.click(retry);
      fireEvent.click(await screen.findByRole('button', { name: 'Undo the fill on B' }));
      expect(screen.getByLabelText('Allocate to A')).toHaveValue('25.00');
      click('Fill B');
      tables([rows[0], { ...rows[1], balance_cents: 27000 }]);
      await choose();
      await waitFor(() => expectEmpty());
      manualUndo();
    });

    it.each(['Clear customer', 'Switch customer', 'Next Check', 'New Customer', 'Stale list'])(
      'starts without prior Undo after %s', async (action) => {
        await match();
        if (action === 'Clear customer') {
          click('Clear customer');
        } else if (action === 'Switch customer') {
          mockFrom.mockImplementation((table: string) => buildChain(table === 'customers'
            ? { data: [{ ...customer, id: 'other', farm_name: 'Other Farm' }], error: null }
            : { data: [], error: null }));
          fireEvent.change(screen.getByRole('combobox', { name: 'Customer' }), { target: { value: 'Other' } });
          fireEvent.click(await screen.findByRole('option', { name: /Other Farm/ }));
          tables(rows);
        } else {
          mockRpc.mockResolvedValueOnce(action === 'Stale list'
            ? { data: null, error: { message: 'STALE_INVOICE_LIST: list changed' } }
            : { data: { success: true, allocation_set_id: '4b0d7369-cfd7-4d91-84cf-7fa419162e21', total_allocated_cents: 29400, prepay_created_cents: 0, invoices_paid: 1 }, error: null });
          click(/Apply Payment/);
          if (action === 'Stale list') await waitFor(() => expect(mockToast).toHaveBeenCalledWith('warning', expect.stringContaining('open invoices changed')));
          else fireEvent.click(await screen.findByRole('button', { name: new RegExp(action) }));
        }
        if (action !== 'Next Check' && action !== 'Stale list') await choose();
        await waitFor(() => expectEmpty());
        manualUndo();
      },
    );
  });

  it.each(['stay', 'New Customer', 'Next Check'])('keeps a failed discount read on its saved receipt (%s)', async action => {
    tables([inv('i-37', 'CS-2026-0037', 123700, 2474, '2099-12-11')]);
    let fail!: (error: Error) => void;
    const pending = new Promise((_, reject) => { fail = reject; });
    let saved = false;
    mockRpc.mockImplementation(async (name: string) => {
      if (name === 'allocate_payment') {
        saved = true;
        return { data: { success: true, allocation_set_id: '601bc6b1-90c3-4526-919c-de9001b81059', total_allocated_cents: 121226, prepay_created_cents: 0, invoices_paid: 1 }, error: null };
      }
      if (name !== 'get_invoice_early_pay') return { data: null, error: null };
      if (saved && mockRpc.mock.calls.filter(([n]) => n === name).length === 2) return pending;
      return { data: [{ invoice_id: 'i-37', offer_cents: 2474, discount_date: '2099-12-11', taken_cents: 0, blocked: null }], error: null };
    });
    await pickCustomer();
    await screen.findByText(/Early-pay discount/);
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '1212.26' } });
    fireEvent.change(screen.getByLabelText('Check #'), { target: { value: '4473' } });
    fireEvent.click(screen.getByRole('button', { name: /^Fill \$1,212\.26/ }));
    fireEvent.click(screen.getByRole('button', { name: /Apply Payment/ }));
    expect(await screen.findByText(/Checking early-pay discounts/)).toBeVisible();
    if (action !== 'stay') fireEvent.click(screen.getByRole('button', { name: new RegExp(action) }));
    await act(async () => fail(new Error('Disconnected')));
    if (action === 'stay') {
      expect(screen.getByText('Payment Applied Successfully')).toBeVisible();
      expect(screen.getByText(/Payment saved\. Some early-pay discounts/)).toBeVisible();
    } else expect(screen.queryByText(/Some early-pay discounts/)).toBeNull();
    expect(mockRpc.mock.calls.filter(([n]) => n === 'allocate_payment')).toHaveLength(1);
  });

  it('prevents early-pay actions on invalid drafts and rejects a split restored over the ceiling', async () => {
    tables([inv('a', 'A', 600000000000, 0, null), inv('b', 'B', 400000000100, 100, '2099-12-11'), inv('c', 'C', 600000000000, 0, null)]);
    await pickCustomer();
    await screen.findByText(/Early-pay discount/);
    const set = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
    set('Check Amount', '4000000000');
    set('Allocate to A', '6000000000');
    set('Allocate to C', '10000000000');
    expect(screen.queryByRole('button', { name: /^Fill/ })).toBeNull();
    set('Allocate to C', '');
    fireEvent.click(screen.getByRole('button', { name: 'Fill B' }));
    set('Check Amount', '4000000000.001');
    expect(screen.queryByRole('button', { name: /Undo the fill/ })).toBeNull();
    set('Check Amount', '4000000000');
    set('Allocate to C', '10000000000');
    expect(screen.queryByRole('button', { name: /Undo the fill/ })).toBeNull();
    set('Allocate to C', '5000000000');
    fireEvent.click(screen.getByRole('button', { name: 'Undo the fill on B' }));
    expect(screen.getByText(/Combined allocations/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /Apply Payment/ })).toBeNull();
    expect(screen.getByLabelText('Allocate to A')).toHaveValue('6000000000.00');
    expect(mockRpc.mock.calls.some(([name]) => name === 'allocate_payment')).toBe(false);
  });

  it('keeps focus on the invoice when Undo restores a split over the ceiling, and never moves it later', async () => {
    tables([inv('a', 'A', 600000000000, 0, null), inv('b', 'B', 400000000100, 100, '2099-12-11'), inv('c', 'C', 600000000000, 0, null)]);
    await pickCustomer();
    await screen.findByText(/Early-pay discount/);
    const set = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
    set('Check Amount', '4000000000');
    set('Allocate to A', '6000000000');
    fireEvent.click(screen.getByRole('button', { name: 'Fill B' }));
    set('Allocate to C', '5000000000');
    fireEvent.click(screen.getByRole('button', { name: 'Undo the fill on B' }));
    expect(screen.getByText(/Combined allocations/)).toBeVisible();
    expect(screen.getByLabelText('Allocate to B')).toHaveFocus();
    // The clerk moves on to correct another invoice: the discount line coming back must not take the focus.
    const other = screen.getByLabelText('Allocate to C');
    act(() => other.focus());
    fireEvent.change(other, { target: { value: '' } });
    expect(screen.queryByText(/Combined allocations/)).toBeNull();
    expect(screen.getByText(/Early-pay discount/)).toBeVisible();
    expect(other).toHaveFocus();
  });

  it('forgets a split the match replaced once an over-limit amount is typed on that invoice', async () => {
    tables([inv('b', 'B', 30000, 600, '2099-12-11'), inv('a', 'A', 30000, 0, null)]);
    await pickCustomer();
    await screen.findByText(/Early-pay discount/);
    const set = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
    set('Check Amount', '294');
    set('Allocate to A', '25');
    fireEvent.click(screen.getByRole('button', { name: 'Fill B' }));
    set('Allocate to A', '10000000000');
    expect(screen.queryByRole('button', { name: /Undo the fill/ })).toBeNull();
    set('Allocate to A', '');
    fireEvent.click(screen.getByRole('button', { name: 'Undo the fill on B' }));
    expect(screen.getByLabelText('Allocate to A')).toHaveValue('');
    expect(screen.getByLabelText('Allocate to B')).toHaveValue('');
  });

  it('keeps Clear and the match Fill off after a failed refresh, through a customer search and Keep', async () => {
    const rows = [inv('b', 'B', 30000, 600, '2099-12-11'), inv('a', 'A', 30000, 0, null)];
    tables(rows);
    await pickCustomer();
    await screen.findByText(/Early-pay discount/);
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '294' } });
    fireEvent.change(screen.getByLabelText('Allocate to A'), { target: { value: '25' } });
    const box = screen.getByRole('combobox', { name: 'Customer' });
    const expectOff = () => {
      expect(screen.getByRole('button', { name: 'Clear' })).toBeDisabled();
      expect(screen.queryByRole('button', { name: 'Fill B' })).toBeNull();
    };
    mockFrom.mockImplementation((table: string) => buildChain(table === 'customers'
      ? { data: [customer], error: null } : { data: null, error: { message: 'network' } }));
    fireEvent.change(box, { target: { value: 'Hart' } });
    fireEvent.click(await screen.findByRole('option', { name: /Hartley Farms/ }));
    const retry = await screen.findByRole('button', { name: /Try again/ });
    expectOff();
    fireEvent.change(box, { target: { value: 'Other farm' } });
    expectOff();
    fireEvent.click(screen.getByRole('button', { name: /keep Hartley Farms/i }));
    expectOff();
    tables(rows);
    fireEvent.click(retry);
    expect(await screen.findByRole('button', { name: 'Fill B' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Clear' })).toBeEnabled();
    expect(screen.getByLabelText('Allocate to A')).toHaveValue('25.00');
  });

  it('names the discount taken in the success card, read back from the database', async () => {
    tables([inv('i-37', 'CS-2026-0037', 123700, 2474, '2099-12-11')]);
    mockRpc.mockImplementation((name: string) => Promise.resolve(name === 'allocate_payment'
      ? { data: { success: true, allocation_set_id: '4b0d7369-cfd7-4d91-84cf-7fa419162e21', total_allocated_cents: 121226, prepay_created_cents: 0, invoices_paid: 1 }, error: null }
      : name === 'get_invoice_early_pay' ? { data: [{ invoice_id: 'i-37', offer_cents: 2474, discount_date: '2099-12-11', taken_cents: mockRpc.mock.calls.some(([n]) => n === 'allocate_payment') ? 2474 : 0, blocked: null }], error: null }
        : { data: null, error: null }));
    await pickCustomer();
    await screen.findByText(/Early-pay discount/);
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '1212.26' } });
    fireEvent.change(screen.getByLabelText('Check #'), { target: { value: '4471' } });
    fireEvent.click(screen.getByRole('button', { name: /^Fill \$1,212\.26/ }));
    fireEvent.click(screen.getByRole('button', { name: /Apply Payment/ }));
    expect(await screen.findByText(/early-pay discount \$24\.74 taken on CS-2026-0037/)).toBeInTheDocument();
    expect(mockRpc).toHaveBeenCalledWith('get_invoice_early_pay', { p_invoice_ids: ['i-37'] });
  });

  it('says the offer was withdrawn and what is still owed when the save took no discount (S4, Taha 8 Dec)', async () => {
    tables([inv('i-37', 'CS-2026-0037', 123700, 2474, '2099-12-11')]);
    mockRpc.mockImplementation((name: string) => Promise.resolve(name === 'allocate_payment'
      ? { data: { success: true, allocation_set_id: '4b0d7369-cfd7-4d91-84cf-7fa419162e21', total_allocated_cents: 121226, prepay_created_cents: 0, invoices_paid: 0 }, error: null }
      : name === 'get_invoice_early_pay' ? { data: [{ invoice_id: 'i-37', offer_cents: mockRpc.mock.calls.some(([n]) => n === 'allocate_payment') ? 0 : 2474, discount_date: '2099-12-11', taken_cents: 0, blocked: null }], error: null }
        : { data: null, error: null }));
    await pickCustomer();
    await screen.findByText(/Early-pay discount/);
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '1212.26' } });
    fireEvent.change(screen.getByLabelText('Check #'), { target: { value: '4472' } });
    fireEvent.click(screen.getByRole('button', { name: /^Fill \$1,212\.26/ }));
    fireEvent.click(screen.getByRole('button', { name: /Apply Payment/ }));
    expect(await screen.findByText('CS-2026-0037: Offer withdrawn; $24.74 still owed')).toBeInTheDocument();
  });
});
