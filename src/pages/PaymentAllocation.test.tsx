/**
 * PaymentAllocation.test.tsx — Tests for the unified payment entry page
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
// One router package for the page and the test, as useUnsavedChanges' useBlocker comes from
// 'react-router' (the same setup as QuoteBuilder.saveNavigation.test.tsx).
import { createMemoryRouter, RouterProvider } from 'react-router';

vi.mock('react-router-dom', async () => vi.importActual('react-router'));

const { mockReport } = vi.hoisted(() => ({ mockReport: vi.fn() }));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: mockReport } }));

const mockCredits = vi.hoisted(() => ({ reply: { data: [], error: null, count: 0 } as { data: unknown; error: unknown; count?: number } }));
const { mockFrom, mockRpc, mockToast, mockAuth, mockSession, idemKeyGeneration } = vi.hoisted(() => ({
  mockSession: vi.fn((): Promise<unknown> => Promise.resolve({ data: { session: { user: { id: 'user-1' } } }, error: null })),
  mockAuth: { id: 'user-1', role: 'admin', deniedPages: [] as string[], signedOut: false },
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
  // The open credit memo read is its own list, empty unless a test fills it: never the open invoices.
  self.eq = (column: unknown, value: unknown) => (column === 'invoice_type' && value === 'credit_memo' ? buildChain(mockCredits.reply) : self);
  const promise = Promise.resolve(result);
  self.then = promise.then.bind(promise);
  self.catch = promise.catch.bind(promise);
  self.finally = promise.finally.bind(promise);
  return self;
}

vi.mock('../lib/db', () => ({
  supabase: { from: mockFrom, rpc: mockRpc, auth: { getSession: mockSession } },
  checkMutationResult: vi.fn(),
  assertRpcResult: vi.fn((d) => d),
  sanitizeError: vi.fn((e: unknown) => (e as Error)?.message || 'Error'),
  hasRpcCode: (e: unknown, code: string) => String((e as { message?: unknown } | null)?.message ?? '').startsWith(code),
  rpcAuthErrorMessage: (e: unknown) => (String((e as { message?: unknown } | null)?.message ?? '').startsWith('ACTOR_MISMATCH') ? 'Your sign-in could not be verified.' : null),
  RpcErrorCodes: new Proxy({}, { get: (_target, name) => name }),
}));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: mockAuth.id, role: mockAuth.role, full_name: 'Test User' }, role: mockAuth.role, deniedPages: mockAuth.deniedPages, isSignedInAs: (id: string) => !mockAuth.signedOut && id === mockAuth.id }),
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
import PaymentAllocation, { autoAllocate } from './PaymentAllocation';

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

describe('PaymentAllocation page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFrom.mockImplementation(() => buildChain({ data: [], error: null }));
  });

  it('renders the Payments heading', async () => {
    renderPayments();
    await waitFor(() => {
      expect(screen.getByText('Payments')).toBeInTheDocument();
    });
  });

  it('renders customer search input', async () => {
    renderPayments();
    await waitFor(() => {
      expect(screen.getByPlaceholderText(/search by name/i)).toBeInTheDocument();
    });
  });

  it('shows payment method selector', async () => {
    renderPayments();
    await waitFor(() => {
      expect(screen.getByText('Method')).toBeInTheDocument();
    });
  });

  it('names a refused check amount right under the field while the actions stay disabled', async () => {
    mockFrom.mockImplementation((table: string) => (table === 'customers'
      ? buildChain({ data: [{ id: 'cust-1', farm_name: 'Acme Farm', account_number: 'A-1', prepay_balance_cents: 0 }], error: null })
      : buildChain({ data: [], error: null })));
    renderPayments();
    fireEvent.change(await screen.findByPlaceholderText(/search by name/i), { target: { value: 'Ac' } });
    fireEvent.click(await screen.findByRole('option', { name: /Acme Farm/ }));

    const amount = await screen.findByPlaceholderText('0.00');
    fireEvent.change(amount, { target: { value: '12.345' } });
    // Before the fix the refusal was invisible: null became 0, both action buttons were
    // disabled, and the handler toasts could never fire (CodeRabbit on PR #588).
    expect(screen.getByText('Enter an amount with no more than two decimal places.')).toBeInTheDocument();
    expect(amount).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('button', { name: /Auto-Allocate/ })).toBeDisabled();
    expect(mockToast).not.toHaveBeenCalled();

    fireEvent.change(amount, { target: { value: '90071992547410.123' } });
    expect(screen.getByText('Enter an amount with no more than two decimal places.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Auto-Allocate/ })).toBeDisabled();

    fireEvent.change(amount, { target: { value: '12.34' } });
    expect(screen.queryByText('Enter an amount with no more than two decimal places.')).not.toBeInTheDocument();
    expect(amount).toHaveAttribute('aria-invalid', 'false');
  });
});

describe('PaymentAllocation duplicate and retry warnings', () => {
  const customer = { id: 'cust-1', farm_name: 'Big Farm', account_number: null, prepay_balance_cents: 0 };
  // What the database sends when this customer already has the check: a refusal whose DETAIL names the earlier receipts.
  const match = { kind: 'payment', payment_date: '2026-10-05', total_cents: 50000, matched_number: '1234', shown_number: '1234', shown_differs: false };
  const duplicateRefusal = (details: string = JSON.stringify({ kind: 'payment', payment_date: '2026-10-05', match_count: 1, matches: [match], match_token: 'tok-1' })) => ({
    data: null,
    error: { code: 'P0001', message: 'DUPLICATE_CHECK_RECEIPT: this customer already has a receipt with the same check number and amount', details },
  });
  const saved = { data: { success: true, allocation_set_id: '4b0d7369-cfd7-4d91-84cf-7fa419162e21', total_allocated_cents: 0, prepay_created_cents: 50000, invoices_paid: 0 }, error: null };
  // Refuses the first send; a send carrying the token saves.
  function refuseUntilToken(refusal = duplicateRefusal()) {
    mockRpc.mockImplementation((_name: string, args: Record<string, unknown>) => Promise.resolve(args.p_confirm_duplicate_token ? saved : refusal));
  }
  const rpcCalls = () => mockRpc.mock.calls.filter(([name]) => name === 'allocate_payment');

  function tables() {
    mockFrom.mockImplementation((table: string) => buildChain(
      table === 'customers' ? { data: [customer], error: null } : { data: [], error: null, count: 0 } as { data: unknown; error: unknown },
    ));
  }

  async function fillPayment(reference: string, method = 'check') {
    renderPayments();
    fireEvent.change(screen.getByPlaceholderText('Search by name or account #...'), { target: { value: 'Big' } });
    fireEvent.click(await screen.findByRole('option', { name: /Big Farm/ }));
    fireEvent.change(await screen.findByPlaceholderText('0.00'), { target: { value: '500.00' } });
    if (method !== 'check') fireEvent.change(screen.getByLabelText('Method'), { target: { value: method } });
    fireEvent.change(screen.getByLabelText(method === 'check' ? 'Check #' : 'Reference #'), { target: { value: reference } });
    await screen.findByText('No open invoices for this customer');
    fireEvent.click(await screen.findByRole('button', { name: /Apply Payment/ }));
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockRpc.mockImplementation(() => Promise.resolve({ data: { success: true, allocation_set_id: '4b0d7369-cfd7-4d91-84cf-7fa419162e21', total_allocated_cents: 0, prepay_created_cents: 50000, invoices_paid: 0 }, error: null }));
  });

  it('refuses Record Anyway if the draft is now out of range', async () => {
    tables();
    refuseUntilToken();
    await fillPayment('1234');
    fireEvent.click(await screen.findByRole('button', { name: /^Continue/ }));
    await screen.findByText('Possible Duplicate Payment');
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '10000000000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record Anyway' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm Record Anyway' }));
    expect(mockToast).toHaveBeenCalledWith('error', 'Enter $9,999,999,999.99 or less.');
    expect(rpcCalls()).toHaveLength(1);
    // Nothing was sent, so reopening Payments must not warn about a lost payment.
    expect(localStorage.getItem('crx:pending-payment:user-1')).toBeNull();
  });

  it('confirms an ACH using the payment day bound by the database, separate from the earlier receipt', async () => {
    tables();
    refuseUntilToken(duplicateRefusal(JSON.stringify({
      matches: [match], match_count: 1, match_token: 'ach-token', payment_date: '2026-10-05', effective_payment_date: '2026-10-06',
    })));
    await fillPayment('1234', 'ach');
    fireEvent.click(await screen.findByRole('button', { name: /^Continue/ }));

    await screen.findByText('Possible Duplicate Payment');
    expect(screen.getByText(/You entered reference number 1234/)).toHaveTextContent(/different payment/);
    expect(rpcCalls()[0][1].p_payment_date).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'Record Anyway' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm Record Anyway' }));
    await waitFor(() => expect(rpcCalls()).toHaveLength(2));
    expect(rpcCalls()[1][1]).toEqual({
      ...rpcCalls()[0][1], p_payment_method: 'ach', p_reference_number: '1234',
      p_confirm_duplicate_token: 'ach-token', p_payment_date: '2026-10-06',
    });
  });

  it('keeps protection through a refusal and updates the warning when a retry uses Record Anyway', async () => {
    tables();
    mockRpc.mockRejectedValueOnce(new Error('Failed to fetch'))
      .mockResolvedValueOnce(duplicateRefusal())
      .mockRejectedValueOnce(new Error('Failed to fetch'));
    await fillPayment('#1234');
    fireEvent.click(await screen.findByRole('button', { name: /^Continue/ }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'Failed to fetch'));
    const pending = () => JSON.parse(localStorage.getItem('crx:pending-payment:user-1')!);
    const first = pending();
    fireEvent.click(screen.getByRole('button', { name: /Apply Payment/ }));
    fireEvent.click(await screen.findByRole('button', { name: /^Continue/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Record Anyway' }));
    expect(pending()).toEqual({ ...first, sentAt: expect.any(Number) });
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm Record Anyway' }));
    await waitFor(() => expect(rpcCalls()).toHaveLength(3));
    expect(pending()).toMatchObject({ id: first.id, started: first.started, override: true, paymentDate: rpcCalls()[2][1].p_payment_date });
  });

  it('the database refuses a matching check; Record Anyway resends the same key with the token and the first attempt day (P20)', async () => {
    tables();
    refuseUntilToken();
    // A check with no open invoices goes 100% to prepay: that warning comes first, then the database's.
    await fillPayment('#1234');
    fireEvent.click(await screen.findByRole('button', { name: /^Continue/ }));

    expect(await screen.findByText('Possible Duplicate Payment')).toBeInTheDocument();
    expect(screen.getByText(/already has a receipt with this check number and amount/)).toBeInTheDocument();
    expect(screen.getByText(/You entered check number #1234\./)).toBeInTheDocument();
    expect(screen.getByText(/1\. A \$500\.00 payment dated 10\/5\/2026\./)).toBeInTheDocument();
    expect(rpcCalls()).toHaveLength(1);
    expect(rpcCalls()[0][1].p_confirm_duplicate_token).toBeUndefined();
    expect(rpcCalls()[0][1].p_payment_date).toBeUndefined();
    expect(mockToast).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Record Anyway/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Confirm Record Anyway/ }));
    await waitFor(() => expect(rpcCalls()).toHaveLength(2));
    expect(rpcCalls()[1][1]).toMatchObject({ p_customer_id: 'cust-1', p_total_cents: 50000, p_check_number: '#1234', p_payment_method: 'check', p_confirm_duplicate_token: 'tok-1' });
    expect(rpcCalls()[1][1].p_idempotency_key).toBe(rpcCalls()[0][1].p_idempotency_key);
    expect(rpcCalls()[1][1].p_payment_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(rpcCalls()[1][1].p_expected_open_invoices).toEqual([]);
    expect(rpcCalls()[1][1].p_reference_number).toBeUndefined();
  });

  it('a duplicate refusal names a different number Payment History shows, and shows no more than the matches sent', async () => {
    tables();
    const matches = [{ ...match, shown_number: 'A-1234', shown_differs: true }];
    refuseUntilToken(duplicateRefusal(JSON.stringify({ kind: 'payment', payment_date: '2026-10-05', match_count: 7, matches, match_token: 'tok-1' })));
    await fillPayment('1234');
    fireEvent.click(await screen.findByRole('button', { name: /^Continue/ }));
    expect(await screen.findByText(/Payment History shows its number as A-1234\./)).toBeInTheDocument();
    expect(screen.getByText(/And 6 more\./)).toBeInTheDocument();
  });

  it('a second refusal after Record Anyway (the match changed) shows the warning again; the next Record Anyway keeps the key and the first day', async () => {
    tables();
    mockRpc.mockImplementation((_name: string, args: Record<string, unknown>) => Promise.resolve(
      args.p_confirm_duplicate_token === 'tok-2' ? saved
        : duplicateRefusal(JSON.stringify({ kind: 'payment', payment_date: '2026-10-05', match_count: 1, matches: [match], match_token: args.p_confirm_duplicate_token ? 'tok-2' : 'tok-1' }))));
    await fillPayment('#1234');
    fireEvent.click(await screen.findByRole('button', { name: /^Continue/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Record Anyway/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Confirm Record Anyway/ }));
    await waitFor(() => expect(rpcCalls()).toHaveLength(2));
    expect(rpcCalls()[1][1].p_confirm_duplicate_token).toBe('tok-1');
    // The warning is back for the new token, enabled again.
    await waitFor(() => expect(screen.getByRole('button', { name: /Record Anyway/ })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /Record Anyway/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Confirm Record Anyway/ }));
    await waitFor(() => expect(rpcCalls()).toHaveLength(3));
    expect(rpcCalls()[2][1].p_confirm_duplicate_token).toBe('tok-2');
    expect(rpcCalls()[2][1].p_idempotency_key).toBe(rpcCalls()[0][1].p_idempotency_key);
    expect(rpcCalls()[2][1].p_payment_date).toBe(rpcCalls()[1][1].p_payment_date);
    await waitFor(() => expect(screen.queryByText('Possible Duplicate Payment')).not.toBeInTheDocument());
  });

  it('a retry after Record Anyway lost its reply resends the same key and day, so the database can return the saved receipt', async () => {
    tables();
    let sends = 0;
    mockRpc.mockImplementation((name: string) => {
      if (name !== 'allocate_payment') return Promise.resolve({ data: [], error: null });
      sends += 1;
      if (sends === 1) return Promise.resolve(duplicateRefusal());
      if (sends === 2) return Promise.resolve({ data: null, error: { message: 'Failed to fetch' } });
      return Promise.resolve(saved);
    });
    await fillPayment('#1234');
    fireEvent.click(await screen.findByRole('button', { name: /^Continue/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Record Anyway/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Confirm Record Anyway/ }));
    await waitFor(() => expect(rpcCalls()).toHaveLength(2));
    await waitFor(() => expect(screen.queryByText('Possible Duplicate Payment')).not.toBeInTheDocument());

    fireEvent.click(await screen.findByRole('button', { name: /Apply Payment/ }));
    fireEvent.click(await screen.findByRole('button', { name: /^Continue/ }));
    await waitFor(() => expect(rpcCalls()).toHaveLength(3));
    expect(rpcCalls()[2][1].p_idempotency_key).toBe(rpcCalls()[0][1].p_idempotency_key);
    expect(rpcCalls()[2][1].p_payment_date).toBe(rpcCalls()[1][1].p_payment_date);
    expect(rpcCalls()[2][1].p_payment_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('one tap on Record Anyway (a double tap on Continue landing on it) records nothing; only a second, separate tap sends it', async () => {
    tables();
    refuseUntilToken();
    await fillPayment('#1234');
    fireEvent.click(await screen.findByRole('button', { name: /^Continue/ }));
    fireEvent.click(await screen.findByRole('button', { name: /^Record Anyway$/ }));
    expect(await screen.findByRole('button', { name: /^Confirm Record Anyway$/ })).toBeInTheDocument();
    expect(rpcCalls()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: /^Confirm Record Anyway$/ }));
    await waitFor(() => expect(rpcCalls()).toHaveLength(2));
    expect(rpcCalls()[1][1].p_confirm_duplicate_token).toBe('tok-1');
  });

  it('a Record Anyway the database refused outright (nothing saved) no longer fixes the day of the next try', async () => {
    tables();
    let sends = 0;
    mockRpc.mockImplementation((name: string) => {
      if (name !== 'allocate_payment') return Promise.resolve({ data: [], error: null });
      sends += 1;
      if (sends === 1) return Promise.resolve(duplicateRefusal());
      if (sends === 2) return Promise.resolve({ data: null, error: { code: 'P0001', message: "STALE_INVOICE_LIST: this customer's open invoices changed after the payment was allocated; nothing was saved" } });
      return Promise.resolve(saved);
    });
    await fillPayment('#1234');
    fireEvent.click(await screen.findByRole('button', { name: /^Continue/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Record Anyway/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Confirm Record Anyway/ }));
    await waitFor(() => expect(rpcCalls()).toHaveLength(2));
    expect(rpcCalls()[1][1].p_payment_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await waitFor(() => expect(screen.queryByText('Possible Duplicate Payment')).not.toBeInTheDocument());

    fireEvent.click(await screen.findByRole('button', { name: /Apply Payment/ }));
    fireEvent.click(await screen.findByRole('button', { name: /^Continue/ }));
    await waitFor(() => expect(rpcCalls()).toHaveLength(3));
    expect(rpcCalls()[2][1].p_payment_date).toBeUndefined();
  });

  it('Record Anyway keeps the day the first attempt was made on when the clock passes midnight in between', async () => {
    tables();
    refuseUntilToken();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-10-06T04:30:00Z')); // 11:30 pm on Oct 5 in Chicago
      await fillPayment('#1234');
      fireEvent.click(await screen.findByRole('button', { name: /^Continue/ }));
      await screen.findByText('Possible Duplicate Payment');
      vi.setSystemTime(new Date('2026-10-06T06:00:00Z')); // after midnight
      fireEvent.click(screen.getByRole('button', { name: /Record Anyway/ }));
      fireEvent.click(await screen.findByRole('button', { name: /Confirm Record Anyway/ }));
      await waitFor(() => expect(rpcCalls()).toHaveLength(2));
      expect(rpcCalls()[1][1].p_payment_date).toBe('2026-10-05');
    } finally {
      vi.useRealTimers();
    }
  });

  it('Cancel on the duplicate warning leaves the payment unsaved and the key unused', async () => {
    tables();
    refuseUntilToken();
    await fillPayment('1234');
    fireEvent.click(await screen.findByRole('button', { name: /^Continue/ }));
    await screen.findByText('Possible Duplicate Payment');
    fireEvent.click(screen.getByRole('button', { name: /^Cancel/ }));
    await waitFor(() => expect(screen.queryByText('Possible Duplicate Payment')).not.toBeInTheDocument());
    expect(rpcCalls()).toHaveLength(1);
  });

  it('no earlier receipt goes straight through the usual flow', async () => {
    tables();
    await fillPayment('1234');
    fireEvent.click(await screen.findByRole('button', { name: /^Continue/ }));
    await waitFor(() => expect(rpcCalls()).toHaveLength(1));
    expect(screen.queryByText('Possible Duplicate Payment')).not.toBeInTheDocument();
  });

  it('a refusal with a missing or malformed detail shows a plain message and no Record Anyway (P32)', async () => {
    tables();
    refuseUntilToken(duplicateRefusal('{"matches": []}'));
    await fillPayment('1234');
    fireEvent.click(await screen.findByRole('button', { name: /^Continue/ }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringContaining('already has a receipt with this check number and amount')));
    expect(screen.queryByText('Possible Duplicate Payment')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Record Anyway/ })).not.toBeInTheDocument();
    expect(rpcCalls()).toHaveLength(1);
  });

  it('a refused edited retry stays on screen and points the user at Payment History', async () => {
    tables();
    mockRpc.mockImplementation(() => Promise.resolve({ data: null, error: { message: 'IDEMPOTENCY_ARGUMENT_MISMATCH: key k was already used for different allocate_payment arguments' } }));
    await fillPayment('1234');
    fireEvent.click(await screen.findByRole('button', { name: /^Continue/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Check Payment History, or ask an admin to check it');
    expect(mockToast).not.toHaveBeenCalled();
  });

  it('a forged-actor refusal shows the friendly sign-in message, not the raw token', async () => {
    tables();
    mockRpc.mockImplementation(() => Promise.resolve({ data: null, error: { message: 'ACTOR_MISMATCH: p_performed_by does not match authenticated user' } }));
    await fillPayment('1234');
    fireEvent.click(await screen.findByRole('button', { name: /^Continue/ }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'Your sign-in could not be verified.'));
  });
});

describe('Record Payments: faster entry', () => {
  const customer = { id: 'cust-1', farm_name: 'Big Farm', account_number: 'A-9', city: null, state: null, is_active: true, prepay_balance_cents: 2500 };
  const invoice = (id: string, number: string, date: string, balanceCents: number) => ({
    id, invoice_number: number, invoice_date: date, due_date: null, invoice_type: 'chemical_sale',
    total_amount_cents: balanceCents, balance_cents: balanceCents,
  });
  const openInvoices = [invoice('i1', 'INV-OLD', '2026-08-01', 5000), invoice('i2', 'INV-NEW', '2026-09-01', 3000)];

  beforeEach(() => {
    vi.clearAllMocks();
    mockFrom.mockImplementation((table: string) => buildChain(
      table === 'customers' ? { data: [customer], error: null }
        : table === 'invoices' ? { data: openInvoices, error: null, count: openInvoices.length } as { data: unknown; error: unknown }
          : { data: [], error: null },
    ));
  });

  // Chooses Big Farm from the keyboard only: type, arrow down, Enter.
  async function chooseByKeyboard(invoice = 'INV-OLD') {
    const box = screen.getByRole('combobox', { name: 'Customer' });
    box.focus();
    fireEvent.change(box, { target: { value: 'Big' } });
    await screen.findByRole('option', { name: /Big Farm/ });
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    fireEvent.keyDown(box, { key: 'Enter' });
    await screen.findByText(invoice);
  }

  it('a customer chosen with the keyboard moves the cursor to the check amount', async () => {
    renderPayments();
    await chooseByKeyboard();
    expect(screen.getByRole('combobox', { name: 'Customer' })).toHaveValue('Big Farm');
    await waitFor(() => expect(screen.getByLabelText('Check Amount')).toHaveFocus());
  });

  it('puts the check amount before Notes, in the page and in tab order', async () => {
    renderPayments();
    const amount = screen.getByLabelText('Check Amount');
    const notes = screen.getByLabelText('Notes');
    expect(amount.compareDocumentPosition(notes) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(amount).not.toHaveAttribute('tabindex');
    expect(notes).not.toHaveAttribute('tabindex');
  });

  it('refuses signed or malformed checks without changing an existing draft allocation', async () => {
    renderPayments();
    await chooseByKeyboard();
    const amount = screen.getByLabelText('Check Amount');
    const auto = screen.getByRole('button', { name: /Auto-Allocate/ });
    const full = screen.getByRole('button', { name: /Pay full balance/ });
    const allocated = screen.getByLabelText('Allocate to INV-OLD');
    fireEvent.change(amount, { target: { value: '12' } });
    fireEvent.click(auto);
    expect(allocated).toHaveValue('12.00');

    for (const value of [
      '-500', '−500', '－500', '–500', '+500', '500-', '-0', '(500)', '$ -500', '-$1,234.56',
      '-1.999', '1,2,3', '1e2', '$10 $20',
    ]) {
      fireEvent.change(amount, { target: { value } });
      expect(amount).toHaveValue(value);
      expect(amount).toHaveAttribute('aria-invalid', 'true');
      expect(screen.getByText('Enter a positive check amount, such as $125.00.')).toBeInTheDocument();
      expect(auto).toBeDisabled();
      expect(full).toBeDisabled();
      expect(screen.queryByRole('button', { name: /Apply Payment/ })).not.toBeInTheDocument();
      expect(allocated).toHaveValue('12.00');
    }
    // Beyond exact cents is refused the same way; since #4269 the reason named is the payment limit.
    fireEvent.change(amount, { target: { value: '90071992547409.93' } });
    expect(amount).toHaveValue('90071992547409.93');
    expect(amount).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('Enter $9,999,999,999.99 or less.')).toBeInTheDocument();
    expect(auto).toBeDisabled();
    expect(full).toBeDisabled();
    expect(screen.queryByRole('button', { name: /Apply Payment/ })).not.toBeInTheDocument();
    expect(allocated).toHaveValue('12.00');
    expect(mockRpc.mock.calls.filter(([name]) => name === 'allocate_payment')).toHaveLength(0);

    fireEvent.change(amount, { target: { value: ' $ 1,234.56 ' } });
    expect(amount).toHaveAttribute('aria-invalid', 'false');
    expect(screen.getByRole('region', { name: 'Payment totals' })).toHaveTextContent('Check Total: $1,234.56');
    expect(screen.getByRole('button', { name: /Apply Payment/ })).toBeEnabled();
    expect(full).toBeEnabled();
    fireEvent.change(amount, { target: { value: '.01' } });
    fireEvent.click(auto);
    expect(allocated).toHaveValue('0.01');
  });

  it.each([
    ['9999999999.99', '$9,999,999,999.99', '$9,999,999,949.99'],
    ['105.01', '$105.01', '$55.01'],
  ])('keeps the exact cents of %s in totals and the prepay preview', async (typed, total, balance) => {
    renderPayments();
    await chooseByKeyboard();
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: typed } });
    expect(screen.getByText('Check Total:').parentElement).toHaveTextContent(total);
    expect(screen.getByText('Remaining:').parentElement).toHaveTextContent(total);
    expect(screen.getByText(total + ' will become a prepay credit')).toBeVisible();
    fireEvent.change(screen.getByLabelText('Allocate to INV-OLD'), { target: { value: '50' } });
    expect(screen.getByText('Remaining:').parentElement).toHaveTextContent(balance);
    expect(screen.getByText(balance + ' will become a prepay credit')).toBeVisible();
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('preserves an oversized allocation for correction and formats the exact boundary', async () => {
    renderPayments();
    await chooseByKeyboard();
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '50' } });
    const box = screen.getByLabelText('Allocate to INV-OLD');
    fireEvent.change(box, { target: { value: '90071992547409.91' } });
    expect(box).toHaveValue('90071992547409.91');
    expect(screen.queryByText('Allocated:')).toBeNull();
    fireEvent.change(box, { target: { value: '90071992547409.93' } });
    expect(box).toHaveValue('90071992547409.93');
    expect(box).toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(box, { target: { value: '90071992547409.9' } });
    expect(box).toHaveValue('90071992547409.9');
    fireEvent.change(box, { target: { value: '25' } });
    expect(box).toHaveValue('25.00');
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('does not show an exact remainder from a check outside the safe cent range', async () => {
    renderPayments();
    await chooseByKeyboard();
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '90071992547409.93' } });
    fireEvent.change(screen.getByLabelText('Allocate to INV-OLD'), { target: { value: '50' } });
    expect(screen.queryByText('Check Total:')).toBeNull();
    expect(screen.queryByText('Remaining:')).toBeNull();
    expect(screen.queryByText(/will become a prepay/)).toBeNull();
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('blocks an oversized check without replacing the split, then accepts the database limit', async () => {
    renderPayments();
    await chooseByKeyboard();
    const check = screen.getByLabelText('Check Amount');
    const first = screen.getByLabelText('Allocate to INV-OLD');
    fireEvent.change(first, { target: { value: '25' } });
    for (const value of ['10000000000', '90071992547409.93', '9'.repeat(350)]) {
      fireEvent.change(check, { target: { value } });
      expect(check).toHaveValue(value);
      expect(check).toHaveAttribute('aria-invalid', 'true');
      expect(screen.getByText('Enter $9,999,999,999.99 or less.')).toBeVisible();
      expect(screen.getByRole('button', { name: /Auto-Allocate/ })).toBeDisabled();
      expect(screen.getByRole('button', { name: /Pay full balance/ })).toBeDisabled();
      expect(screen.queryByText(/will become a prepay/)).toBeNull();
      expect(screen.queryByRole('button', { name: /Apply Payment/ })).toBeNull();
      expect(first).toHaveValue('25.00');
    }
    fireEvent.change(check, { target: { value: '9999999999.99' } });
    expect(screen.getByRole('button', { name: /Apply Payment/ })).toBeEnabled();
    expect(first).toHaveValue('25.00');
    fireEvent.click(screen.getByRole('button', { name: /Auto-Allocate/ }));
    expect(first).toHaveValue('50.00');
    expect(screen.getByText('$9,999,999,919.99 will become a prepay credit')).toBeVisible();
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('keeps an oversized invoice editable across unchanged reload and lets Clear discard it', async () => {
    renderPayments();
    await chooseByKeyboard();
    const first = () => screen.getByLabelText('Allocate to INV-OLD');
    fireEvent.change(first(), { target: { value: '10000000000.00' } });
    expect(first()).toHaveAttribute('aria-invalid', 'true');
    await chooseByKeyboard();
    expect(first()).toHaveValue('10000000000.00');
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(first()).toHaveValue('');
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '80' } });
    fireEvent.change(screen.getByLabelText('Allocate to INV-NEW'), { target: { value: '20' } });
    fireEvent.change(first(), { target: { value: '10' } });
    fireEvent.change(first(), { target: { value: '90071992547409.93' } });
    expect(first()).toHaveValue('90071992547409.93');
    expect(screen.queryByRole('button', { name: /Apply Payment/ })).toBeNull();
    fireEvent.change(first(), { target: { value: '35' } });
    expect(screen.getByLabelText('Allocate to INV-NEW')).toHaveValue('20.00');
    expect(screen.getByText('$25.00 will become a prepay credit')).toBeVisible();
    expect(mockRpc).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '55' } });
    fireEvent.change(screen.getByLabelText('Check #'), { target: { value: '4251' } });
    mockRpc.mockResolvedValueOnce({ data: { success: true, allocation_set_id: '4b0d7369-cfd7-4d91-84cf-7fa419162e21', total_allocated_cents: 5500, prepay_created_cents: 0, invoices_paid: 0 }, error: null });
    fireEvent.click(screen.getByRole('button', { name: /Apply Payment/ }));
    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('allocate_payment', expect.objectContaining({
      p_total_cents: 5500,
      p_allocations: [{ invoice_id: 'i1', amount_cents: 3500 }, { invoice_id: 'i2', amount_cents: 2000 }],
    })));
    expect(mockRpc.mock.calls.filter(([name]) => name === 'allocate_payment')).toHaveLength(1);
  });

  it('rejects an excessive combined split and full balance while allowing a smaller automatic payment', async () => {
    const large = openInvoices.map(row => ({ ...row, balance_cents: 600000000000, total_amount_cents: 600000000000 }));
    mockFrom.mockImplementation((table: string) => buildChain(
      table === 'customers' ? { data: [customer], error: null }
        : table === 'invoices' ? { data: large, error: null, count: large.length } as { data: unknown; error: unknown }
          : { data: [], error: null },
    ));
    renderPayments();
    await chooseByKeyboard();
    const first = screen.getByLabelText('Allocate to INV-OLD');
    const second = screen.getByLabelText('Allocate to INV-NEW');
    for (const box of [first, second]) fireEvent.change(box, { target: { value: '5000000000' } });
    expect(screen.getByText(/Combined allocations/)).toBeVisible();
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '9999999999.99' } });
    expect(screen.queryByRole('button', { name: /Apply Payment/ })).toBeNull();
    fireEvent.change(second, { target: { value: '4999999999.99' } });
    expect(screen.getByRole('button', { name: /Apply Payment/ })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: /Pay full balance/ }));
    expect(first).toHaveValue('5000000000.00');
    fireEvent.click(screen.getByRole('button', { name: /Auto-Allocate/ }));
    expect(first).toHaveValue('6000000000.00');
    expect(second).toHaveValue('3999999999.99');
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('warns on leaving an invalid-only split and clears it with a warning on a changed reload', async () => {
    const { router } = renderPayments();
    await chooseByKeyboard();
    fireEvent.change(screen.getByLabelText('Allocate to INV-OLD'), { target: { value: '10000000000' } });
    await act(async () => { await router.navigate('/elsewhere'); });
    fireEvent.click(await screen.findByRole('button', { name: 'Keep editing' }));
    expect(screen.getByLabelText('Allocate to INV-OLD')).toHaveValue('10000000000');
    const changed = [openInvoices[0]];
    mockFrom.mockImplementation((table: string) => buildChain(
      table === 'customers' ? { data: [customer], error: null }
        : table === 'invoices' ? { data: changed, error: null, count: 1 } as { data: unknown; error: unknown }
          : { data: [], error: null },
    ));
    await chooseByKeyboard();
    await waitFor(() => expect(screen.queryByText('INV-NEW')).toBeNull());
    expect(screen.getByLabelText('Allocate to INV-OLD')).toHaveValue('');
    expect(mockToast).toHaveBeenCalledWith('warning', expect.stringMatching(/changed/i));
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('Pay full balance fills every open invoice with its balance from a typed check, saving nothing', async () => {
    renderPayments();
    await chooseByKeyboard();
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '80.00' } });
    fireEvent.click(screen.getByRole('button', { name: /Pay full balance/ }));

    expect(screen.getByLabelText('Check Amount')).toHaveValue('80.00');
    expect(screen.getAllByPlaceholderText('0.00').slice(1).map((el) => (el as HTMLInputElement).value)).toEqual(['50.00', '30.00']);
    expect(screen.getByText('Allocated:').parentElement!).toHaveTextContent('$80.00');
    expect(screen.getByText('Remaining:').parentElement!).toHaveTextContent('$0.00');
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('Pay full balance keeps a larger typed check and leaves the rest to prepay, as before', async () => {
    renderPayments();
    await chooseByKeyboard();
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '100.00' } });
    fireEvent.click(screen.getByRole('button', { name: /Pay full balance/ }));

    expect(screen.getByLabelText('Check Amount')).toHaveValue('100.00');
    expect(screen.getByText('Allocated:').parentElement!).toHaveTextContent('$80.00');
    expect(screen.getByText('$20.00 will become a prepay credit')).toBeInTheDocument();
  });

  it('keeps a typed leading point, formats on blur and selects the amount on return', async () => {
    renderPayments();
    await chooseByKeyboard();
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '30' } });
    const row = screen.getByLabelText<HTMLInputElement>('Allocate to INV-OLD');
    row.focus();
    const enter = (value: string) => fireEvent.input(row, { target: { value }, inputType: 'insertText' });
    enter('.');
    expect(row).toHaveValue('0.');
    enter('0.5');
    expect(screen.getByText('Allocated:').parentElement!).toHaveTextContent('$0.50');
    act(() => row.blur());
    expect(row).toHaveValue('0.50');
    row.focus();
    expect([row.selectionStart, row.selectionEnd]).toEqual([0, 4]);
    enter('2');
    enter('2-');
    expect(row).toHaveValue('2.00');
    enter('2.005');
    expect(row).toHaveValue('2.00');
    enter('25.');
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(row).toHaveValue('');
    enter('0.');
    fireEvent.click(screen.getByRole('button', { name: 'Clear customer' }));
    await chooseByKeyboard();
    expect(screen.getByLabelText('Allocate to INV-OLD')).toHaveValue('');
  });

  it('keeps the typed digits through the limit and back while the invoice box has focus', async () => {
    renderPayments();
    await chooseByKeyboard();
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '30' } });
    const row = screen.getByLabelText<HTMLInputElement>('Allocate to INV-OLD');
    row.focus();
    const enter = (value: string) => fireEvent.input(row, { target: { value }, inputType: 'insertText' });
    enter('9999999999');
    expect(row).toHaveValue('9999999999');
    enter('99999999999');
    expect(row).toHaveValue('99999999999');
    expect(row).toHaveAttribute('aria-invalid', 'true');
    // A refused keystroke leaves the over-limit digits, not the last accepted amount.
    enter('99999999999-');
    expect(row).toHaveValue('99999999999');
    act(() => row.blur());
    expect(row).toHaveValue('99999999999');
    act(() => row.focus());
    enter('25');
    expect(row).toHaveValue('25');
    expect(screen.getByText('Allocated:').parentElement!).toHaveTextContent('$25.00');
    act(() => row.blur());
    expect(row).toHaveValue('25.00');
  });

  it('holds a comma amount as it is typed and allocates it only once the group is complete', async () => {
    renderPayments();
    await chooseByKeyboard();
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '2000' } });
    const row = screen.getByLabelText<HTMLInputElement>('Allocate to INV-OLD');
    row.focus();
    const press = (value: string, inputType = 'insertText') => fireEvent.input(row, { target: { value }, inputType });
    const applyButton = () => screen.queryByRole('button', { name: /Apply Payment/ });
    press('1');
    expect(applyButton()).toBeEnabled();
    for (const partial of ['1,', '1,5', '1,50']) {
      press(partial);
      expect(row).toHaveValue(partial);
      expect(row).toHaveAccessibleDescription('Finish the amount, such as 1,500.00.');
      expect(applyButton()).toBeNull();
      expect(screen.queryByText('Allocated:')).toBeNull();
      expect(screen.getByRole('button', { name: /Auto-Allocate/ })).toBeDisabled();
    }
    press('1,500');
    expect(row).toHaveValue('1,500');
    expect(screen.getByText('Allocated:').parentElement!).toHaveTextContent('$1,500.00');
    for (const value of ['1,500.', '1,500.2', '1,500.25']) press(value);
    expect(row).toHaveValue('1,500.25');
    act(() => row.blur());
    expect(row).toHaveValue('1500.25');
    // Deleting back into a group is unfinished again, and stays so after leaving the box.
    act(() => row.focus());
    press('1,500');
    press('1,50', 'deleteContentBackward');
    act(() => row.blur());
    expect(row).toHaveValue('1,50');
    expect(applyButton()).toBeNull();
    // A sign is still refused and leaves the held text, with nothing to send.
    press('1,50-');
    expect(mockToast).toHaveBeenLastCalledWith('error', expect.stringContaining('Allocation unchanged'));
    expect(row).toHaveValue('1,50');
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(row).toHaveValue('');
    // A pasted partial group is a malformed amount, not typing in progress.
    press('1,50', 'insertFromPaste');
    expect(row).toHaveValue('');
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('describes an over-limit or over-balance invoice box by its own error', async () => {
    renderPayments();
    await chooseByKeyboard();
    const row = screen.getByLabelText('Allocate to INV-OLD');
    fireEvent.change(row, { target: { value: '10000000000' } });
    expect(row).toHaveAccessibleDescription('Enter $9,999,999,999.99 or less.');
    fireEvent.change(row, { target: { value: '51' } });
    expect(row).toHaveAccessibleDescription('Exceeds balance');
    fireEvent.change(row, { target: { value: '50' } });
    expect(row).toHaveAccessibleDescription('');
  });

  it('keeps digits and a decimal during entry, then sends the displayed cents', async () => {
    renderPayments();
    await chooseByKeyboard();
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '25.01' } });
    const row = screen.getByLabelText<HTMLInputElement>('Allocate to INV-OLD');
    row.focus();
    const type = (key: string) => fireEvent.input(row, { target: { value: row.value + key }, inputType: 'insertText' });
    type('2');
    expect(row).toHaveValue('2');
    expect(screen.getByText('Allocated:').parentElement!).toHaveTextContent('$2.00');
    type('5');
    type('.');
    type('0');
    expect(row).toHaveValue('25.0');
    type('1');
    type('9');
    expect(row).toHaveValue('25.01');
    expect(screen.getByText('Allocated:').parentElement!).toHaveTextContent('$25.01');
    fireEvent.click(screen.getByRole('button', { name: /Apply Payment/ }));
    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('allocate_payment', expect.objectContaining({
      p_total_cents: 2501,
      p_allocations: [{ invoice_id: 'i1', amount_cents: 2501 }],
    })));
  });

  it('Pay full balance refuses a typed check smaller than the balance and changes nothing', async () => {
    renderPayments();
    await chooseByKeyboard();
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '60.00' } });
    fireEvent.click(screen.getByRole('button', { name: /Pay full balance/ }));

    expect(mockToast).toHaveBeenCalledWith('error', expect.stringContaining('$20.00 short of the full balance of $80.00'));
    expect(screen.getByLabelText('Check Amount')).toHaveValue('60.00');
    expect(screen.getByText('Allocated:').parentElement!).toHaveTextContent('$0.00');
  });

  it('keeps signed and malformed invoice entries out of the allocation and the payment request', async () => {
    renderPayments();
    await chooseByKeyboard();
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '30' } });
    const row = screen.getByLabelText('Allocate to INV-OLD');
    const other = screen.getByLabelText('Allocate to INV-NEW');
    const enter = (value: string) => fireEvent.change(row, { target: { value } });
    fireEvent.change(other, { target: { value: '10' } });
    for (const prior of ['', '12.00']) {
      enter(prior);
      for (const value of ['-25', '(25.00)', '−25', '+25', '$ -25', '25.00-', '2-5', '25.00.', '1e5',
        '.', '$', '$ ', ' ', '25,50']) {
        mockToast.mockClear();
        enter(value);
        expect(row).toHaveValue(prior);
        expect(mockToast).toHaveBeenCalledWith('error', expect.stringContaining('Allocation unchanged'));
      }
      // Beyond exact cents: since #4269 the digits stay to be corrected and nothing can be sent meanwhile.
      enter('90071992547409.93');
      expect(row).toHaveValue('90071992547409.93');
      expect(row).toHaveAttribute('aria-invalid', 'true');
      expect(screen.queryByRole('button', { name: /Apply Payment/ })).not.toBeInTheDocument();
      enter(prior);
      expect(row).toHaveValue(prior);
    }
    enter('1.005');
    expect(mockToast).toHaveBeenLastCalledWith('error', 'Enter an amount with no more than two decimal places.');
    expect(row).toHaveValue('12.00');
    expect(other).toHaveValue('10.00');
    expect(screen.getByText('Allocated:').parentElement!).toHaveTextContent('$22.00');
    mockRpc.mockResolvedValueOnce({ data: { success: true, allocation_set_id: '4b0d7369-cfd7-4d91-84cf-7fa419162e21', total_allocated_cents: 2200, prepay_created_cents: 800, invoices_paid: 0 }, error: null });
    fireEvent.click(screen.getByRole('button', { name: /Apply Payment/ }));
    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('allocate_payment', expect.objectContaining({
      p_total_cents: 3000,
      p_allocations: [{ invoice_id: 'i1', amount_cents: 1200 }, { invoice_id: 'i2', amount_cents: 1000 }],
    })));
  });

  it('still accepts formatted positive invoice entries, one cent, zero and clearing', async () => {
    renderPayments();
    await chooseByKeyboard();
    const row = screen.getByLabelText('Allocate to INV-OLD');
    for (const [value, shown] of [[' $ 1,234.56 ', '1234.56'], ['0', ''], ['.01', '0.01'], ['', '']]) {
      fireEvent.change(row, { target: { value } });
      expect(row).toHaveValue(shown);
    }
  });

  it('keeps the totals bar pinned on screen while the invoice list scrolls', async () => {
    renderPayments();
    await chooseByKeyboard();
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '80.00' } });
    const totals = screen.getByRole('region', { name: 'Payment totals' });
    expect(totals).toHaveClass('sticky', 'md:bottom-0');
    expect(totals).toHaveTextContent('Check Total: $80.00');
  });

  it('shows the prepay balance with a link to where prepay is applied', async () => {
    renderPayments();
    await chooseByKeyboard();
    expect(screen.getByText(/^Prepay on account:/)).toHaveTextContent('$25.00');
    expect(screen.getByRole('link', { name: 'Apply prepay to invoices' })).toHaveAttribute('href', '/prepay?tab=workspace&customer=cust-1');
  });

  describe('money already on file', () => {
    const memo = (cents: number) => ({ id: `cm-${cents}`, balance_cents: -cents });
    const creditReply = (...cents: number[]) => ({ data: cents.map(memo), error: null, count: cents.length });
    const account = () => screen.findByRole('region', { name: 'Account balance' });
    afterEach(() => { mockCredits.reply = { data: [], error: null, count: 0 }; });

    it('shows an open credit and the net beside the invoices, and never applies it to the check', async () => {
      mockCredits.reply = creditReply(1500, 478);
      mockRpc.mockImplementation(() => Promise.resolve({ data: { success: true, allocation_set_id: '4b0d7369-cfd7-4d91-84cf-7fa419162e21', total_allocated_cents: 8000, prepay_created_cents: 0, invoices_paid: 2 }, error: null }));
      renderPayments();
      await chooseByKeyboard();
      expect(await account()).toHaveTextContent(/Open invoices:\$80\.00.*Unapplied prepay:\$25\.00.*Open credit memos:\$19\.78.*Net account balance:\$35\.22/);
      fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '80.00' } });
      fireEvent.click(screen.getByRole('button', { name: /Pay full balance/ }));
      expect(screen.getByText('Allocated:').parentElement!).toHaveTextContent('$80.00');
      fireEvent.click(screen.getByRole('button', { name: /Apply Payment/ }));
      await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('allocate_payment', expect.objectContaining({
        p_total_cents: 8000, p_allocations: [{ invoice_id: 'i1', amount_cents: 5000 }, { invoice_id: 'i2', amount_cents: 3000 }],
      })));
    });

    it('a failed credit read is said and can be tried again, and the check can still be allocated', async () => {
      mockCredits.reply = { data: null, error: { message: 'connection reset' } };
      renderPayments();
      await chooseByKeyboard();
      expect(await account()).toHaveTextContent('Open credit memos:Not loaded');
      fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '80.00' } });
      expect(screen.getByRole('button', { name: /Pay full balance/ })).toBeEnabled();
      mockCredits.reply = creditReply(1978);
      // Another clerk used $20.00 of credit on INV-OLD meanwhile: Try again reads the invoices too.
      const since = [{ ...openInvoices[0], balance_cents: 3000 }, openInvoices[1]];
      mockFrom.mockImplementation((table: string) => buildChain(table === 'customers' ? { data: { prepay_balance_cents: 2500 }, error: null }
        : { data: since, error: null, count: 2 } as { data: unknown; error: unknown }));
      fireEvent.click(within(await account()).getByRole('button', { name: 'Try again' }));
      await waitFor(async () => expect(await account()).toHaveTextContent('Net account balance:$15.22'));
    });

    it('counts for a sales rep only the memos Apply Credit would let them use', async () => {
      mockAuth.role = 'sales_rep';
      mockCredits.reply = { data: [
        { id: 'own', balance_cents: -700, salesman_id: 'user-1', created_by: 'x' },
        { id: 'moved', balance_cents: -1978, salesman_id: 'rep-2', created_by: 'user-1' },
      ], error: null, count: 2 };
      try {
        renderPayments();
        await chooseByKeyboard();
        expect(await account()).toHaveTextContent('Open credit memos:$7.00');
        expect(await account()).not.toHaveTextContent('Net account balance');
      } finally {
        mockAuth.role = 'admin';
      }
    });

    it("a late credit read for the first payer never shows on the second payer's account", async () => {
      const second = { ...customer, id: 'cust-2', farm_name: 'Small Farm', account_number: 'A-2', prepay_balance_cents: 0 };
      let finishFirst: (result: unknown) => void = () => {};
      const held = new Promise((resolve) => { finishFirst = resolve; });
      mockFrom.mockImplementation((table: string) => {
        if (table === 'customers') return buildChain({ data: [customer, second], error: null });
        const chain = buildChain({ data: openInvoices, error: null, count: 2 } as { data: unknown; error: unknown });
        let payer: unknown;
        chain.eq = (column: unknown, value: unknown) => {
          if (column === 'customer_id') payer = value;
          if (column !== 'invoice_type') return chain;
          const credits = buildChain(creditReply(700));
          if (payer === 'cust-1') credits.then = held.then.bind(held);
          return credits;
        };
        return chain;
      });
      renderPayments();
      const box = screen.getByRole('combobox', { name: 'Customer' });
      fireEvent.change(box, { target: { value: 'Big' } });
      fireEvent.click(await screen.findByRole('option', { name: /Big Farm/ }));
      expect(await screen.findByText('Checking for prepay and open credits…')).toBeInTheDocument();
      fireEvent.change(box, { target: { value: 'Small' } });
      fireEvent.click(await screen.findByRole('option', { name: /Small Farm/ }));
      expect(await account()).toHaveTextContent('Open credit memos:$7.00');
      await act(async () => { finishFirst(creditReply(1978)); });
      expect(await account()).toHaveTextContent('Open credit memos:$7.00');
      expect(await account()).toHaveTextContent('Net account balance:$73.00');
    });
  });

  it('asks before leaving with a typed amount, and Keep editing stays', async () => {
    const { router } = renderPayments();
    await chooseByKeyboard();
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '80.00' } });

    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);

    await act(async () => { await router.navigate('/elsewhere'); });
    expect(await screen.findByText('Leave without saving?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => expect(screen.queryByText('Leave without saving?')).not.toBeInTheDocument());
    expect(screen.getByLabelText('Check Amount')).toHaveValue('80.00');
    expect(screen.queryByText('Somewhere else')).not.toBeInTheDocument();
  });

  it('a stray keystroke keeps the customer and the typed allocations; Apply waits until the name is back', async () => {
    renderPayments();
    await chooseByKeyboard();
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '80.00' } });
    fireEvent.click(screen.getByRole('button', { name: /Pay full balance/ }));
    expect(screen.getByText('Allocated:').parentElement!).toHaveTextContent('$80.00');

    const box = screen.getByRole('combobox', { name: 'Customer' });
    fireEvent.change(box, { target: { value: 'Small' } });
    // While the box shows other text, nothing can post or refill allocations.
    expect(screen.getByRole('button', { name: /Apply Payment/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Pay full balance/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Auto-Allocate/ })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /Apply Payment/ }));
    expect(mockRpc).not.toHaveBeenCalled();

    fireEvent.keyDown(box, { key: 'Escape' });
    expect(box).toHaveValue('Big Farm');
    expect(screen.getByText('INV-OLD')).toBeInTheDocument();
    expect(screen.getByText('Allocated:').parentElement!).toHaveTextContent('$80.00');
    expect(screen.getByRole('button', { name: /Apply Payment/ })).toBeEnabled();
    expect(screen.getByLabelText('Check Amount')).toHaveValue('80.00');
  });

  it('shows the picked customer account number, so same-named farms can be told apart', async () => {
    renderPayments();
    await chooseByKeyboard();
    expect(screen.getByText('Account #A-9')).toBeInTheDocument();
  });

  it('leaving the box mid-search keeps posting blocked until a pick or "keep"', async () => {
    renderPayments();
    await chooseByKeyboard();
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '80.00' } });
    fireEvent.click(screen.getByRole('button', { name: /Pay full balance/ }));
    const box = screen.getByRole('combobox', { name: 'Customer' });
    fireEvent.change(box, { target: { value: 'Small' } });
    fireEvent.blur(box);
    // The box shows the old name again, but the unfinished search still blocks posting.
    expect(box).toHaveValue('Big Farm');
    expect(screen.getByText('INV-OLD')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Apply Payment/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Auto-Allocate/ })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /Apply Payment/ }));
    expect(mockRpc).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'keep Big Farm' }));
    expect(screen.getByRole('button', { name: /Apply Payment/ })).toBeEnabled();
    expect(screen.getByText('Allocated:').parentElement!).toHaveTextContent('$80.00');
  });

  it('emptying the customer box and clicking away keeps the typed check and allocations', async () => {
    renderPayments();
    await chooseByKeyboard();
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '80.00' } });
    fireEvent.change(screen.getByLabelText('Check #'), { target: { value: '301' } });
    fireEvent.click(screen.getByRole('button', { name: /Pay full balance/ }));
    const box = screen.getByRole('combobox', { name: 'Customer' });
    fireEvent.change(box, { target: { value: '' } });
    fireEvent.blur(box);

    expect(box).toHaveValue('Big Farm');
    expect(screen.getByLabelText('Check Amount')).toHaveValue('80.00');
    expect(screen.getByLabelText('Check #')).toHaveValue('301');
    expect(screen.getByText('INV-OLD')).toBeInTheDocument();
    // Posting waits until the user picks a customer or keeps this one.
    expect(screen.getByRole('button', { name: /Apply Payment/ })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'keep Big Farm' }));
    expect(screen.getByRole('button', { name: /Apply Payment/ })).toBeEnabled();
    expect(screen.getByText('Allocated:').parentElement!).toHaveTextContent('$80.00');
  });

  it('emptying the box with nothing typed still clears the customer', async () => {
    renderPayments();
    await chooseByKeyboard();
    const box = screen.getByRole('combobox', { name: 'Customer' });
    fireEvent.change(box, { target: { value: '' } });
    fireEvent.blur(box);
    await waitFor(() => expect(screen.queryByText('INV-OLD')).not.toBeInTheDocument());
    expect(box).toHaveValue('');
  });

  it('the X still clears the customer and the typed check (only an emptied box left by blur keeps them)', async () => {
    renderPayments();
    await chooseByKeyboard();
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '80.00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Clear customer' }));
    const box = screen.getByRole('combobox', { name: 'Customer' });
    await waitFor(() => expect(screen.queryByText('INV-OLD')).not.toBeInTheDocument());
    expect(box).toHaveValue('');
    expect(screen.getByLabelText('Check Amount')).toHaveValue('');
  });

  it('"keep" with nothing typed keeps the customer: pressing it does not blur the emptied box first', async () => {
    renderPayments();
    await chooseByKeyboard();
    const box = screen.getByRole('combobox', { name: 'Customer' });
    box.focus();
    fireEvent.change(box, { target: { value: '' } });
    const keep = screen.getByRole('button', { name: 'keep Big Farm' });
    // A browser blurs the focused box on mousedown unless the button prevents it.
    expect(fireEvent.mouseDown(keep)).toBe(false);
    fireEvent.click(keep);
    expect(box).toHaveValue('Big Farm');
    fireEvent.blur(box);
    expect(box).toHaveValue('Big Farm');
    expect(screen.getByText('INV-OLD')).toBeInTheDocument();
    expect(screen.queryByText(/You started a new customer search/)).not.toBeInTheDocument();
  });

  it('re-picking the customer reloads its invoices; a changed list clears the amounts and says so', async () => {
    renderPayments();
    await chooseByKeyboard();
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '80.00' } });
    fireEvent.click(screen.getByRole('button', { name: /Pay full balance/ }));
    expect(screen.getByText('Allocated:').parentElement!).toHaveTextContent('$80.00');
    const invoiceReads = mockFrom.mock.calls.filter(([t]) => t === 'invoices').length;
    // Someone posts an older invoice for this farm while the page is open.
    const posted = [invoice('i0', 'INV-POSTED', '2026-07-01', 1000), ...openInvoices];
    mockFrom.mockImplementation((table: string) => buildChain(
      table === 'customers' ? { data: [customer], error: null }
        : table === 'invoices' ? { data: posted, error: null, count: posted.length } as { data: unknown; error: unknown }
          : { data: [], error: null },
    ));

    const box = screen.getByRole('combobox', { name: 'Customer' });
    fireEvent.change(box, { target: { value: 'Big' } });
    fireEvent.click(await screen.findByRole('option', { name: /Big Farm/ }));

    expect(box).toHaveValue('Big Farm');
    // A fresh read, so an invoice posted since shows up (Sol, 2026-11-27).
    expect(mockFrom.mock.calls.filter(([t]) => t === 'invoices')).toHaveLength(invoiceReads + 2); // the open invoices and the open credit memos
    await screen.findByText('INV-POSTED');
    // The older invoice posted since: the old amounts would skip it, so they clear (Mason, 2026-11-27).
    expect(screen.getByText('Allocated:').parentElement!).toHaveTextContent('$0.00');
    expect(mockToast).toHaveBeenCalledWith('warning', expect.stringMatching(/open invoices changed since you allocated/));
    expect(screen.getByLabelText('Check Amount')).toHaveValue('80.00');
  });

  it('while the re-pick reload runs the allocation buttons are locked; the amounts come back when it lands', async () => {
    renderPayments();
    await chooseByKeyboard();
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '80.00' } });
    fireEvent.click(screen.getByRole('button', { name: /Pay full balance/ }));
    const allocated = () => screen.getByText('Allocated:').parentElement!;
    expect(allocated()).toHaveTextContent('$80.00');
    let release!: () => void;
    const held = new Promise<{ data: unknown; error: unknown; count: number }>((resolve) => {
      release = () => resolve({ data: openInvoices, error: null, count: openInvoices.length });
    });
    mockFrom.mockImplementation((table: string) => {
      if (table !== 'invoices') return buildChain(table === 'customers' ? { data: [customer], error: null } : { data: [], error: null });
      const chain = buildChain({ data: null, error: null });
      chain.then = held.then.bind(held);
      return chain;
    });

    const box = screen.getByRole('combobox', { name: 'Customer' });
    fireEvent.change(box, { target: { value: 'Big' } });
    fireEvent.click(await screen.findByRole('option', { name: /Big Farm/ }));
    // The old list must not be allocated against while the fresh one loads (Sol, 2026-11-27).
    expect(screen.getByRole('button', { name: /Auto-Allocate/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Pay full balance/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Clear' })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Apply Payment/ })).toBeDisabled();
    release();
    await waitFor(() => expect(screen.getByRole('button', { name: /Apply Payment/ })).toBeEnabled());
    expect(screen.getByRole('button', { name: /Auto-Allocate/ })).toBeEnabled();
    expect(allocated()).toHaveTextContent('$80.00');
  });

  it('a failed re-pick reload keeps the allocations, and Retry keeps them too', async () => {
    renderPayments();
    await chooseByKeyboard();
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '80.00' } });
    fireEvent.click(screen.getByRole('button', { name: /Pay full balance/ }));
    const allocated = () => screen.getByText('Allocated:').parentElement!;
    let failRead = true;
    mockFrom.mockImplementation((table: string) => buildChain(
      table === 'customers' ? { data: [customer], error: null }
        : table === 'invoices'
          ? (failRead ? { data: null, error: { message: 'network' } } : { data: openInvoices, error: null, count: openInvoices.length }) as { data: unknown; error: unknown }
          : { data: [], error: null },
    ));

    const box = screen.getByRole('combobox', { name: 'Customer' });
    fireEvent.change(box, { target: { value: 'Big' } });
    fireEvent.click(await screen.findByRole('option', { name: /Big Farm/ }));
    const retry = await screen.findByRole('button', { name: /Try again/ });
    expect(allocated()).toHaveTextContent('$80.00');
    failRead = false;
    fireEvent.click(retry);
    await waitFor(() => expect(screen.getByRole('button', { name: /Apply Payment/ })).toBeEnabled());
    expect(allocated()).toHaveTextContent('$80.00');
  });

  it('Pay full balance is admin-only: a sales rep sees only their own invoices, so the total could be short', async () => {
    mockAuth.role = 'sales_rep';
    try {
      renderPayments();
      await chooseByKeyboard();
      expect(screen.queryByRole('button', { name: /Pay full balance/ })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Auto-Allocate/ })).toBeInTheDocument();
    } finally {
      mockAuth.role = 'admin';
    }
  });

  // Mason, 2026-12-08: only an admin or Office takes a payment on an opening balance.
  describe('opening balance', () => {
    const withOpening = [{ ...invoice('ob', 'INV-OPEN', '2026-07-01', 9000), invoice_type: 'opening_balance' }, ...openInvoices];
    beforeEach(() => {
      mockRpc.mockResolvedValue({ data: { success: true, allocation_set_id: '4b0d7369-cfd7-4d91-84cf-7fa419162e21', total_allocated_cents: 8000, prepay_created_cents: 0, invoices_paid: 2 }, error: null });
      mockFrom.mockImplementation((table: string) => buildChain(table === 'customers' ? { data: [customer], error: null }
        : table === 'invoices' ? { data: withOpening, error: null, count: withOpening.length } as { data: unknown; error: unknown }
          : { data: [], error: null }));
    });
    afterEach(() => { mockAuth.role = 'admin'; });

    it('a sales rep gets no amount box and a notice; Auto-Allocate skips it and the full open list is still sent', async () => {
      mockAuth.role = 'sales_rep';
      renderPayments();
      await chooseByKeyboard();
      expect(screen.queryByLabelText('Allocate to INV-OPEN')).not.toBeInTheDocument();
      expect(screen.getByText('Send this payment to the office')).toBeInTheDocument();
      expect(screen.getByRole('note')).toHaveTextContent('opening balance of $90.00');
      fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '80' } });
      fireEvent.click(screen.getByRole('button', { name: /Auto-Allocate/ }));
      expect(screen.getByLabelText('Allocate to INV-OLD')).toHaveValue('50.00');
      expect(screen.getByLabelText('Allocate to INV-NEW')).toHaveValue('30.00');
      fireEvent.click(screen.getByRole('button', { name: /Apply Payment/ }));
      // Asked again at the save, where the notice above the list may be scrolled away.
      const dialog = await screen.findByRole('alertdialog', { name: 'Is any of this for the opening balance?' });
      expect(dialog).toHaveTextContent('send the whole payment to the office');
      expect(mockRpc).not.toHaveBeenCalledWith('allocate_payment', expect.anything());
      fireEvent.click(within(dialog).getByRole('button', { name: 'Record payment' }));
      await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('allocate_payment', expect.anything()));
      const args = mockRpc.mock.calls.find(([name]) => name === 'allocate_payment')![1];
      expect(args.p_allocations.map((a: { invoice_id: string }) => a.invoice_id)).toEqual(['i1', 'i2']);
      expect(args.p_expected_open_invoices.map((a: { invoice_id: string }) => a.invoice_id)).toContain('ob');
    });

    it('Auto-Allocate is off for a sales rep when the opening balance is the only open invoice', async () => {
      mockAuth.role = 'sales_rep';
      const only = withOpening.filter((row) => row.invoice_type === 'opening_balance');
      mockFrom.mockImplementation((table: string) => buildChain(table === 'customers' ? { data: [customer], error: null }
        : table === 'invoices' ? { data: only, error: null, count: only.length } as { data: unknown; error: unknown }
          : { data: [], error: null }));
      renderPayments();
      await chooseByKeyboard('INV-OPEN');
      expect(screen.getByRole('note')).toHaveTextContent('If one check covers both, send the whole check.');
      fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '80' } });
      expect(screen.getByRole('button', { name: /Auto-Allocate/ })).toBeDisabled();
      // Saving it all as prepay repeats the office handoff.
      fireEvent.click(screen.getByRole('button', { name: /Apply Payment/ }));
      const dialog = await screen.findByRole('alertdialog', { name: 'Is any of this for the opening balance?' });
      expect(dialog).toHaveTextContent('opening balance of $90.00');
      expect(dialog).toHaveTextContent('$80.00 will be added as prepay credit');
    });

    it('a part-prepay check names the prepay amount when a sales rep is asked', async () => {
      mockAuth.role = 'sales_rep';
      renderPayments();
      await chooseByKeyboard();
      fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '80' } });
      fireEvent.change(screen.getByLabelText('Allocate to INV-OLD'), { target: { value: '20' } });
      fireEvent.blur(screen.getByLabelText('Allocate to INV-OLD'));
      fireEvent.click(screen.getByRole('button', { name: /Apply Payment/ }));
      const dialog = await screen.findByRole('alertdialog', { name: 'Is any of this for the opening balance?' });
      expect(dialog).toHaveTextContent('Recording it adds $60.00 as prepay credit.');
    });

    const rep80 = async () => {
      mockAuth.role = 'sales_rep';
      renderPayments();
      await chooseByKeyboard();
      fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '80' } });
      fireEvent.click(screen.getByRole('button', { name: /Auto-Allocate/ }));
      fireEvent.click(screen.getByRole('button', { name: /Apply Payment/ }));
      return screen.findByRole('alertdialog', { name: 'Is any of this for the opening balance?' });
    };
    const sends = () => mockRpc.mock.calls.filter(([name]) => name === 'allocate_payment');

    it('a retry of a payment that may already be saved asks again and warns the office to check first', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        vi.setSystemTime(new Date('2026-10-06T04:30:00Z')); // 11:30 pm on Oct 5 in Chicago
        const dialog = await rep80();
        mockRpc.mockRejectedValueOnce(new Error('Failed to fetch'));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Record payment' }));
        expect(await screen.findByText(/may already be saved/)).toBeVisible();
        fireEvent.click(screen.getByRole('button', { name: /Apply Payment/ }));
        const again = await screen.findByRole('alertdialog', { name: 'Is any of this for the opening balance?' });
        expect(again).toHaveTextContent('Say it may already be saved, so they check before recording it.');
        expect(again).not.toHaveTextContent('send the whole payment');
        // Past midnight the retry still goes through: the same payment and retry key return the saved receipt.
        vi.setSystemTime(new Date('2026-10-06T06:00:00Z'));
        fireEvent.click(within(again).getByRole('button', { name: 'Record payment' }));
        await waitFor(() => expect(sends()).toHaveLength(2));
        expect(sends()[1][1]).toEqual(sends()[0][1]);
      } finally { vi.useRealTimers(); }
    });

    it('the database refusing an opening balance is shown but not reported as an app error', async () => {
      mockReport.mockClear();
      const dialog = await rep80();
      mockRpc.mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'OPENING_BALANCE_OFFICE_ONLY: refused' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Record payment' }));
      await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringContaining('OPENING_BALANCE_OFFICE_ONLY')));
      expect(mockReport).not.toHaveBeenCalled();
    });

    it('a question left open past midnight saves nothing', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        vi.setSystemTime(new Date('2026-10-06T04:30:00Z')); // 11:30 pm on Oct 5 in Chicago
        const dialog = await rep80();
        vi.setSystemTime(new Date('2026-10-06T06:00:00Z'));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Record payment' }));
        await waitFor(() => expect(screen.queryByRole('alertdialog', { name: 'Is any of this for the opening balance?' })).not.toBeInTheDocument());
        expect(sends()).toHaveLength(0);
      } finally { vi.useRealTimers(); }
    });

    it('a sales rep sees the rule even when no opening balance is listed (an earlier rep may hold it)', async () => {
      mockAuth.role = 'sales_rep';
      mockFrom.mockImplementation((table: string) => buildChain(table === 'customers' ? { data: [customer], error: null }
        : table === 'invoices' ? { data: openInvoices, error: null, count: openInvoices.length } as { data: unknown; error: unknown }
          : { data: [], error: null }));
      renderPayments();
      await chooseByKeyboard();
      expect(screen.getByRole('note')).toHaveTextContent('Only an admin or Office can record a payment on an opening balance.');
    });

    it.each(['admin', 'office'])('%s allocates to it as before', async (role) => {
      mockAuth.role = role;
      renderPayments();
      await chooseByKeyboard();
      expect(screen.queryByRole('note')).not.toBeInTheDocument();
      fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '80' } });
      fireEvent.click(screen.getByRole('button', { name: /Auto-Allocate/ }));
      expect(screen.getByLabelText('Allocate to INV-OPEN')).toHaveValue('80.00');
    });
  });

  it('Pay full balance never fills in the check amount: it waits for the amount on the paper check', async () => {
    // A filled-in balance could re-book a check already posted for a different amount (Sol, #2438).
    renderPayments();
    await chooseByKeyboard();
    const payFull = screen.getByRole('button', { name: /Pay full balance/ });
    expect(payFull).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '1e2' } });
    expect(payFull).toBeDisabled();
    fireEvent.click(payFull);

    expect(screen.getByLabelText('Check Amount')).toHaveValue('1e2');
    expect(screen.getAllByPlaceholderText('0.00').slice(1).map((el) => (el as HTMLInputElement).value)).not.toContain('50.00');
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '' } });
    expect((screen.getByLabelText('Check Amount') as HTMLInputElement).value).toBe('');
  });

  it('hides the Apply prepay link from a user without the Prepay Credits page (admin-only)', async () => {
    mockAuth.role = 'sales_rep';
    try {
      renderPayments();
      await chooseByKeyboard();
      expect(screen.getByText(/^Prepay on account:/)).toHaveTextContent('$25.00');
      expect(screen.queryByRole('link', { name: 'Apply prepay to invoices' })).not.toBeInTheDocument();
    } finally {
      mockAuth.role = 'admin';
    }
  });

  describe('switching to a second customer', () => {
    const small = { ...customer, id: 'cust-2', farm_name: 'Small Farm', account_number: 'A-2', prepay_balance_cents: 900 };
    let finishPrepayRead: (result: { data: unknown; error: unknown }) => void;

    beforeEach(() => {
      const held = new Promise<{ data: unknown; error: unknown }>((resolve) => { finishPrepayRead = resolve; });
      mockRpc.mockImplementation(() => Promise.resolve({ data: { success: true, allocation_set_id: '4b0d7369-cfd7-4d91-84cf-7fa419162e21', total_allocated_cents: 8000, prepay_created_cents: 0, invoices_paid: 2 }, error: null }));
      mockFrom.mockImplementation((table: string) => {
        if (table !== 'customers') {
          return buildChain(table === 'invoices'
            ? { data: openInvoices, error: null, count: openInvoices.length } as { data: unknown; error: unknown }
            : { data: [], error: null });
        }
        const chain = buildChain({ data: [customer, small], error: null });
        // The balance re-read after a save waits until the test lets it finish.
        chain.select = (columns: string) => {
          if (columns !== 'prepay_balance_cents') return chain;
          const read = buildChain({ data: null, error: null });
          read.then = held.then.bind(held);
          return read;
        };
        return chain;
      });
    });

    async function switchToSmallFarm() {
      const box = screen.getByRole('combobox', { name: 'Customer' });
      fireEvent.change(box, { target: { value: 'Small' } });
      fireEvent.click(await screen.findByRole('option', { name: /Small Farm/ }));
      await waitFor(() => expect(box).toHaveValue('Small Farm'));
      await screen.findByText('INV-OLD');
    }

    it('switching customers starts a fresh check: the first farm’s amount and check # never post to the second', async () => {
      renderPayments();
      // Pick Big Farm by name (the keyboard helper's ArrowDown lands on the second farm in this list).
      const box = screen.getByRole('combobox', { name: 'Customer' });
      fireEvent.change(box, { target: { value: 'Big' } });
      fireEvent.click(await screen.findByRole('option', { name: /Big Farm/ }));
      await screen.findByText('INV-OLD');
      fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '80.00' } });
      fireEvent.change(screen.getByLabelText('Check #'), { target: { value: '301' } });
      fireEvent.click(screen.getByRole('button', { name: /Pay full balance/ }));
      expect(screen.getByText('Allocated:').parentElement!).toHaveTextContent('$80.00');

      await switchToSmallFarm();
      expect((screen.getByLabelText('Check Amount') as HTMLInputElement).value).toBe('');
      expect((screen.getByLabelText('Check #') as HTMLInputElement).value).toBe('');

      // Small Farm's own check posts to Small Farm only.
      fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '80.00' } });
      expect(screen.getByText('Allocated:').parentElement!).toHaveTextContent('$0.00');
      fireEvent.click(screen.getByRole('button', { name: /Apply Payment/ }));
      fireEvent.click(await screen.findByRole('button', { name: /^Continue/ }));

      const calls = () => mockRpc.mock.calls.filter(([name]) => name === 'allocate_payment');
      await waitFor(() => expect(calls()).toHaveLength(1));
      expect(calls()[0][1]).toMatchObject({ p_customer_id: 'cust-2', p_total_cents: 8000 });
      expect(calls()[0][1].p_allocations).toEqual([]);
    });

    it('ignores a late prepay balance for the first customer once the second is chosen', async () => {
      renderPayments();
      // Pick Big Farm by name (the keyboard helper's ArrowDown lands on Small Farm in this list).
      const box = screen.getByRole('combobox', { name: 'Customer' });
      fireEvent.change(box, { target: { value: 'Big' } });
      fireEvent.click(await screen.findByRole('option', { name: /Big Farm/ }));
      await screen.findByText('INV-OLD');
      fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '80.00' } });
      fireEvent.click(screen.getByRole('button', { name: /Pay full balance/ }));
      fireEvent.click(screen.getByRole('button', { name: /Apply Payment/ }));
      fireEvent.click(await screen.findByRole('button', { name: /Next Check/ }));

      await switchToSmallFarm();
      expect(screen.getByText(/^Prepay on account:/)).toHaveTextContent('$9.00');
      await act(async () => { finishPrepayRead({ data: { prepay_balance_cents: 7777 }, error: null }); });
      expect(screen.getByText(/^Prepay on account:/)).toHaveTextContent('$9.00');
      expect(screen.queryByText('$77.77')).not.toBeInTheDocument();
    });
  });

  it('drops a late invoice error after leaving Payments', async () => {
    const { router } = renderPayments();
    let fail!: () => void;
    const pending = new Promise((resolve) => {
      fail = () => resolve({ data: null, error: { message: 'Offline' } });
    });
    const lookup = buildChain({ data: null, error: null });
    lookup.then = pending.then.bind(pending);
    mockFrom.mockImplementation((table: string) => table === 'invoices' ? lookup
      : buildChain({ data: table === 'customers' ? [customer] : [], error: null }));

    fireEvent.change(screen.getByRole('combobox', { name: 'Customer' }), { target: { value: 'Big' } });
    fireEvent.click(await screen.findByRole('option', { name: /Big Farm/ }));
    expect(mockFrom).toHaveBeenCalledWith('invoices');
    await act(async () => { await router.navigate('/elsewhere'); });
    expect(await screen.findByText('Somewhere else')).toBeInTheDocument();
    await act(async () => { fail(); });
    expect(mockToast).not.toHaveBeenCalledWith('error', 'Failed to load invoices');
  });

  it('drops a late changed-balance warning after discarding a payment during the offer read', async () => {
    const { router } = renderPayments();
    await chooseByKeyboard();
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '80.00' } });
    fireEvent.click(screen.getByRole('button', { name: /Pay full balance/ }));
    const changed = { ...openInvoices[0], balance_cents: 4000, discount_earned_cents: 100 };
    mockFrom.mockImplementation((table: string) => buildChain({
      data: table === 'customers' ? [customer] : table === 'invoices' ? [changed] : [], error: null,
    }));
    let release!: () => void;
    mockRpc.mockReturnValueOnce(new Promise((resolve) => {
      release = () => resolve({ data: [], error: null });
    }));

    fireEvent.change(screen.getByRole('combobox', { name: 'Customer' }), { target: { value: 'Big' } });
    fireEvent.click(await screen.findByRole('option', { name: /Big Farm/ }));
    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('get_invoice_early_pay', { p_invoice_ids: ['i1'] }));
    await act(async () => { await router.navigate('/elsewhere'); });
    fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
    expect(await screen.findByText('Somewhere else')).toBeInTheDocument();
    await act(async () => { release(); });
    expect(mockToast).not.toHaveBeenCalledWith('warning', expect.stringMatching(/open invoices changed since you allocated/));
  });

  it('leaves without asking when nothing is typed', async () => {
    const { router } = renderPayments();
    await chooseByKeyboard();
    await act(async () => { await router.navigate('/elsewhere'); });
    expect(await screen.findByText('Somewhere else')).toBeInTheDocument();
    expect(screen.queryByText('Leave without saving?')).not.toBeInTheDocument();
  });
});

describe('Record Payments: payment date and check number', () => {
  const customer = { id: 'cust-1', farm_name: 'Big Farm', account_number: null, prepay_balance_cents: 0 };
  const openInvoice = {
    id: 'i1', invoice_number: 'INV-1', invoice_date: '2026-09-01', due_date: null, invoice_type: 'chemical_sale',
    total_amount_cents: 50000, balance_cents: 50000,
  };
  const rpcCalls = () => mockRpc.mock.calls.filter(([name]) => name === 'allocate_payment');
  const saved = { data: { success: true, allocation_set_id: '4b0d7369-cfd7-4d91-84cf-7fa419162e21', total_allocated_cents: 50000, prepay_created_cents: 0, invoices_paid: 1 }, error: null };
  let closedPeriods: unknown[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    mockAuth.id = 'user-1';
    mockAuth.role = 'admin';
    mockAuth.signedOut = false;
    // 9:30 PM on Nov 24 in Chicago is already Nov 25 in UTC: the payment is still dated the 24th.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-25T03:30:00Z'));
    closedPeriods = [];
    mockFrom.mockImplementation((table: string) => buildChain(
      table === 'customers' ? { data: [customer], error: null }
        : table === 'invoices' ? { data: [openInvoice], error: null, count: 1 } as { data: unknown; error: unknown }
          : table === 'accounting_periods' ? { data: closedPeriods, error: null }
            : { data: [], error: null },
    ));
    mockRpc.mockImplementation(() => Promise.resolve(saved));
  });
  afterEach(() => { vi.useRealTimers(); });

  const dateField = () => screen.getByRole('group', { name: 'Payment date' });
  const segment = (type: 'month' | 'day' | 'year') =>
    within(dateField()).getAllByRole('spinbutton').find((el) => el.getAttribute('data-type') === type)!;
  const shownDate = () => ['month', 'day', 'year'].map((t) => segment(t as 'month').textContent).join('/');
  // Steps one part of the date with the arrow keys, as a person does in the field.
  const stepDate = (type: 'month' | 'day', key: 'ArrowUp' | 'ArrowDown', times = 1) => {
    for (let i = 0; i < times; i += 1) fireEvent.keyDown(segment(type), { key });
  };

  async function fillPayment(number = '1234') {
    const view = renderPayments();
    fireEvent.change(screen.getByPlaceholderText('Search by name or account #...'), { target: { value: 'Big' } });
    fireEvent.click(await screen.findByRole('option', { name: /Big Farm/ }));
    await screen.findByText('INV-1');
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '500.00' } });
    fireEvent.click(screen.getByRole('button', { name: /Auto-Allocate/ }));
    if (number) fireEvent.change(screen.getByLabelText('Check #'), { target: { value: number } });
    return view;
  }
  const apply = () => fireEvent.click(screen.getByRole('button', { name: /Apply Payment/ }));

  it("shows today's date in Chicago and leaves an untouched date to the database's own clock", async () => {
    await fillPayment('1234');
    expect(shownDate()).toBe('11/24/2026');
    // Past midnight with no redraw, and a device clock that may be wrong: the database dates it.
    vi.setSystemTime(new Date('2026-11-25T06:30:00Z'));
    apply();
    await waitFor(() => expect(rpcCalls()).toHaveLength(1));
    expect(rpcCalls()[0][1]).toMatchObject({ p_check_number: '1234', p_payment_method: 'check' });
    expect(rpcCalls()[0][1].p_payment_date).toBeUndefined();
    expect(rpcCalls()[0][1].p_reference_number).toBeUndefined();
  });

  it('sends the date picked, so a check from an earlier day lands on that day', async () => {
    await fillPayment();
    stepDate('day', 'ArrowDown', 3);
    expect(shownDate()).toBe('11/21/2026');
    apply();
    await waitFor(() => expect(rpcCalls()).toHaveLength(1));
    expect(rpcCalls()[0][1]).toMatchObject({ p_payment_date: '2026-11-21' });
  });

  it('keeps the form locked while the save is in flight, so no edit can be made that the save would drop', async () => {
    let finishSave!: (result: typeof saved) => void;
    mockRpc.mockImplementation(() => new Promise((resolve) => { finishSave = resolve; }));
    await fillPayment('1234');
    apply();
    await waitFor(() => expect(rpcCalls()).toHaveLength(1));
    expect(screen.getByLabelText('Check Amount')).toBeDisabled();
    expect(screen.getByLabelText('Check #')).toBeDisabled();
    expect(screen.getByLabelText('Method')).toBeDisabled();
    stepDate('day', 'ArrowDown');
    expect(shownDate()).toBe('11/24/2026');
    await act(async () => { finishSave(saved); });
    expect(rpcCalls()[0][1]).toMatchObject({ p_total_cents: 50000 });
    expect(rpcCalls()[0][1].p_payment_date).toBeUndefined();
  });

  it('another method sends a reference number, not a check number', async () => {
    await fillPayment('');
    fireEvent.change(screen.getByLabelText('Method'), { target: { value: 'ach' } });
    fireEvent.change(screen.getByLabelText('Reference #'), { target: { value: 'ACH-77' } });
    expect(screen.queryByLabelText('Check #')).not.toBeInTheDocument();
    apply();
    await waitFor(() => expect(rpcCalls()).toHaveLength(1));
    expect(rpcCalls()[0][1]).toMatchObject({ p_payment_method: 'ach', p_reference_number: 'ACH-77' });
    expect(rpcCalls()[0][1].p_check_number).toBeUndefined();
  });

  it('a date after today is blocked with a message and nothing is saved', async () => {
    await fillPayment();
    stepDate('day', 'ArrowUp');
    expect(shownDate()).toBe('11/25/2026');
    expect(screen.getByText('A payment cannot be dated after today (11/24/2026)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Apply Payment/ })).toBeDisabled();
    apply();
    expect(rpcCalls()).toHaveLength(0);
  });

  it('asks before saving a date more than 31 days back', async () => {
    await fillPayment();
    stepDate('month', 'ArrowDown', 2);
    expect(shownDate()).toBe('9/24/2026');
    apply();
    expect(await screen.findByText('Record a payment dated 61 days ago?')).toBeInTheDocument();
    expect(screen.getByText(/dated 9\/24\/2026, 61 days ago/)).toBeInTheDocument();
    expect(rpcCalls()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Record payment' }));
    await waitFor(() => expect(rpcCalls()).toHaveLength(1));
    expect(rpcCalls()[0][1]).toMatchObject({ p_payment_date: '2026-09-24' });
  });

  it('a date 31 days back saves without asking', async () => {
    await fillPayment();
    stepDate('month', 'ArrowDown');
    apply();
    await waitFor(() => expect(rpcCalls()).toHaveLength(1));
    expect(rpcCalls()[0][1]).toMatchObject({ p_payment_date: '2026-10-24' });
  });

  it('a date in a closed month says so plainly and saves nothing', async () => {
    closedPeriods = [{ period_start: '2026-10-01', period_end: '2026-10-31' }];
    await fillPayment();
    stepDate('month', 'ArrowDown');
    apply();
    const message = '10/24/2026 is in a closed month (10/1/2026 to 10/31/2026). Nothing was saved. '
      + 'Keep the day it was received: ask an admin to reopen that month in Month-End Close, then save again.';
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(mockToast).toHaveBeenCalledWith('error', message);
    expect(rpcCalls()).toHaveLength(0);
    // A new date clears it.
    stepDate('month', 'ArrowUp');
    expect(screen.queryByText(message)).not.toBeInTheDocument();
  });

  it("the database's closed-month refusal is put in plain words (a rep cannot read closed months first)", async () => {
    mockAuth.role = 'sales_rep';
    try {
      // A rep reads no closed months (RLS), so only the database's refusal can name it.
      closedPeriods = [];
      mockRpc.mockImplementation(() => Promise.resolve({ data: null, error: { code: 'P0001', message: 'Date 2026-10-24 falls in closed accounting period (2026-10-01 to 2026-10-31)' } }));
      await fillPayment();
      stepDate('month', 'ArrowDown');
      apply();
      expect(await screen.findByText(/10\/24\/2026 is in a closed month \(10\/1\/2026 to 10\/31\/2026\)\. Nothing was saved\./)).toBeInTheDocument();
      expect(rpcCalls()).toHaveLength(1);
    } finally {
      mockAuth.role = 'admin';
    }
  });

  it('a retry with a changed date is not taken as the same payment', async () => {
    // The server's retry check: one key, one set of arguments (allocate_payment's request fingerprint).
    const firstArgs = new Map<string, unknown>();
    let replyLost = true;
    mockRpc.mockImplementation((_name: string, args: Record<string, unknown>) => {
      const { p_idempotency_key: key, ...request } = args;
      const known = firstArgs.get(String(key));
      if (known && JSON.stringify(known) !== JSON.stringify(request)) {
        return Promise.resolve({ data: null, error: { message: 'IDEMPOTENCY_ARGUMENT_MISMATCH: key was already used for different allocate_payment arguments' } });
      }
      firstArgs.set(String(key), request);
      if (replyLost) { replyLost = false; return Promise.reject(new Error('Failed to fetch')); }
      return Promise.resolve(saved);
    });
    await fillPayment();
    apply();
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'Failed to fetch'));

    stepDate('day', 'ArrowDown');
    apply();
    await waitFor(() => expect(rpcCalls()).toHaveLength(2));
    const [first, second] = rpcCalls().map(([, args]) => args);
    expect(second.p_idempotency_key).toBe(first.p_idempotency_key);
    expect([first.p_payment_date, second.p_payment_date]).toEqual([undefined, '2026-11-23']);
    expect(await screen.findByRole('alert')).toHaveTextContent('Check Payment History, or ask an admin to check it');
    expect(screen.queryByText('Payment Applied Successfully')).not.toBeInTheDocument();
  });

  it('an unchanged retry after a lost reply past midnight sends the same request, and replays the save', async () => {
    // The server's retry check: one key, one set of arguments (allocate_payment's request fingerprint).
    const firstArgs = new Map<string, unknown>();
    let replyLost = true;
    mockRpc.mockImplementation((_name: string, args: Record<string, unknown>) => {
      const { p_idempotency_key: key, ...request } = args;
      const known = firstArgs.get(String(key));
      if (known && JSON.stringify(known) !== JSON.stringify(request)) {
        return Promise.resolve({ data: null, error: { message: 'IDEMPOTENCY_ARGUMENT_MISMATCH: key was already used for different allocate_payment arguments' } });
      }
      firstArgs.set(String(key), request);
      if (replyLost) { replyLost = false; return Promise.reject(new Error('Failed to fetch')); }
      return Promise.resolve(saved);
    });
    await fillPayment();
    apply();
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'Failed to fetch'));

    // 12:30 AM on Nov 25 in Chicago. Typing and clearing a note re-renders the page on the new day
    // and leaves the request as it was.
    vi.setSystemTime(new Date('2026-11-25T06:30:00Z'));
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'x' } });
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: '' } });
    apply();
    await waitFor(() => expect(rpcCalls()).toHaveLength(2));
    const [first, second] = rpcCalls().map(([, args]) => args);
    expect(second).toEqual(first);
    expect(await screen.findByText('Payment Applied Successfully')).toBeInTheDocument();
  });

  it('a database error on a retry keeps the earlier unanswered save open: the next retry still reaches it', async () => {
    const replies = [
      () => Promise.reject(new Error('Failed to fetch')),
      () => Promise.resolve({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }),
      () => Promise.resolve(saved),
    ];
    mockRpc.mockImplementation(() => replies.shift()!());
    await fillPayment();
    apply();
    await waitFor(() => expect(rpcCalls()).toHaveLength(1));
    apply();
    await waitFor(() => expect(rpcCalls()).toHaveLength(2));
    closedPeriods = [{ period_start: '2026-11-01', period_end: '2026-11-30' }];
    apply();
    await waitFor(() => expect(rpcCalls()).toHaveLength(3));
    expect(new Set(rpcCalls().map(([, args]) => args.p_idempotency_key)).size).toBe(1);
    expect(screen.queryByText(/is in a closed month/)).not.toBeInTheDocument();
  });

  it('switching farms before saving drops a picked date like the amount', async () => {
    const smallFarm = { id: 'cust-2', farm_name: 'Small Farm', account_number: null, prepay_balance_cents: 0 };
    mockFrom.mockImplementation((table: string) => buildChain(
      table === 'customers' ? { data: [customer, smallFarm], error: null }
        : table === 'invoices' ? { data: [openInvoice], error: null, count: 1 } as { data: unknown; error: unknown }
          : { data: [], error: null },
    ));
    await fillPayment();
    stepDate('day', 'ArrowDown', 3);
    expect(shownDate()).toBe('11/21/2026');
    const box = screen.getByPlaceholderText('Search by name or account #...');
    fireEvent.change(box, { target: { value: 'Small' } });
    fireEvent.click(await screen.findByRole('option', { name: /Small Farm/ }));
    await waitFor(() => expect(shownDate()).toBe('11/24/2026'));
  });

  it('clearing the customer before saving drops a picked date too', async () => {
    await fillPayment();
    stepDate('day', 'ArrowDown', 3);
    expect(shownDate()).toBe('11/21/2026');
    fireEvent.click(screen.getByRole('button', { name: 'Clear customer' }));
    await waitFor(() => expect(shownDate()).toBe('11/24/2026'));
  });

  it('a save the database refused is not treated as maybe saved: the closed-month check still runs', async () => {
    mockRpc.mockImplementation(() => Promise.resolve({ data: null, error: { code: 'P0001', message: 'Invoice balance changed' } }));
    await fillPayment();
    apply();
    await waitFor(() => expect(rpcCalls()).toHaveLength(1));
    closedPeriods = [{ period_start: '2026-11-01', period_end: '2026-11-30' }];
    apply();
    expect(await screen.findAllByText(/11\/24\/2026 is in a closed month/)).not.toHaveLength(0);
    expect(rpcCalls()).toHaveLength(1);
  });

  it.each([
    ['same clerk', () => mockSession.mockResolvedValueOnce({ data: { session: { user: { id: 'user-1' } } }, error: null }), true],
    ['different clerk', () => mockSession.mockResolvedValueOnce({ data: { session: { user: { id: 'user-2' } } }, error: null }), false],
    ['session unreadable', () => mockSession.mockRejectedValueOnce(new Error('offline')), false],
    ['signed out while the stored session could not be cleared', () => { mockAuth.signedOut = true; }, false],
  ])('says a payment refused after leaving was not saved, to the clerk who sent it (%s)', async (_who, signIn, told) => {
    let finish!: (value: unknown) => void;
    mockRpc.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const view = await fillPayment('');
    apply();
    await waitFor(() => expect(rpcCalls()).toHaveLength(1));
    view.unmount();
    signIn();
    await act(async () => finish({ data: null, error: { code: 'P0001', message: 'Invoice balance changed' } }));
    expect(mockSession).toHaveBeenCalledTimes(1);
    if (told) expect(mockToast).toHaveBeenCalledWith('error', 'The $500.00 payment for Big Farm you applied before leaving Payments was refused. It was not saved.', { sticky: true });
    else expect(mockToast).not.toHaveBeenCalled();
    expect(localStorage.getItem('crx:pending-payment:user-1')).toBeNull();
  });

  it('keeps the warning, and never says not saved, when the reply is lost after leaving', async () => {
    let fail!: (error: Error) => void;
    mockRpc.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    const view = await fillPayment('');
    apply();
    await waitFor(() => expect(rpcCalls()).toHaveLength(1));
    view.unmount();
    await act(async () => fail(new Error('Failed to fetch')));
    expect(mockToast).not.toHaveBeenCalled();
    expect(localStorage.getItem('crx:pending-payment:user-1')).not.toBeNull();
  });

  it('says a payment with a lost reply may already be saved until the same payment is confirmed', async () => {
    mockRpc.mockRejectedValueOnce(new Error('Failed to fetch'));
    await fillPayment('');
    apply();
    expect(await screen.findByText(/\$500\.00 payment may already be saved\. Click Apply Payment again without changing anything/)).toBeVisible();
    mockRpc.mockResolvedValueOnce(saved);
    apply();
    expect(await screen.findByText('Payment Applied Successfully')).toBeVisible();
    expect(screen.queryByText(/may already be saved/)).toBeNull();
    expect(rpcCalls()).toHaveLength(2);
  });

  it('asks to allocate the same check again when the uncertain payment lost its split to a changed list', async () => {
    mockRpc.mockRejectedValueOnce(new Error('Failed to fetch'));
    await fillPayment('');
    apply();
    expect(await screen.findByText(/without changing anything/)).toBeVisible();
    mockRpc.mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'STALE_INVOICE_LIST: list changed' } });
    apply();
    const cleared = /\$500\.00 payment may already be saved\. Its invoice amounts were cleared\. Allocate the same \$500\.00 check again, then click Apply Payment/;
    expect(await screen.findByText(cleared)).toBeVisible();
    expect(screen.queryByText(/without changing anything/)).toBeNull();
    await waitFor(() => expect(screen.getByRole('button', { name: /Auto-Allocate/ })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /Auto-Allocate/ }));
    expect(screen.queryByText(cleared)).toBeNull();
    expect(screen.getByText(/without changing anything/)).toBeVisible();
    expect(rpcCalls()).toHaveLength(2);
  });

  it('names the original farm once another is chosen, and still retries the same payment from there', async () => {
    const small = { ...customer, id: 'cust-2', farm_name: 'Small Farm', account_number: 'A-2' };
    mockFrom.mockImplementation((table: string) => buildChain(
      table === 'customers' ? { data: [customer, small], error: null }
        : table === 'invoices' ? { data: [openInvoice], error: null, count: 1 } as { data: unknown; error: unknown }
          : { data: [], error: null },
    ));
    const pick = async (farm: string) => {
      const box = screen.getByRole('combobox', { name: 'Customer' });
      fireEvent.change(box, { target: { value: farm } });
      fireEvent.click(await screen.findByRole('option', { name: new RegExp(farm) }));
      await waitFor(() => expect(box).toHaveValue(farm));
      await screen.findByText('INV-1');
    };
    mockRpc.mockRejectedValueOnce(new Error('Failed to fetch'));
    await fillPayment('');
    apply();
    expect(await screen.findByText(/without changing anything/)).toBeVisible();
    await pick('Small Farm');
    const original = /\$500\.00 payment for Big Farm may already be saved\. Check with the office before entering any other payment, or choose Big Farm, enter that same check exactly as before/;
    expect(screen.getByText(original)).toBeVisible();
    expect(screen.queryByText(/without changing anything/)).toBeNull();
    await pick('Big Farm');
    expect(screen.getByText(original)).toBeVisible();
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '500.00' } });
    fireEvent.click(screen.getByRole('button', { name: /Auto-Allocate/ }));
    apply();
    expect(await screen.findByText('Payment Applied Successfully')).toBeVisible();
    expect(screen.queryByText(/may already be saved/)).toBeNull();
    expect(rpcCalls()).toHaveLength(2);
    expect(rpcCalls()[1][1]).toEqual(rpcCalls()[0][1]);
  });

  it('does not suggest a definitely refused payment was saved', async () => {
    mockRpc.mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'Invoice balance changed' } });
    await fillPayment('');
    apply();
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'Invoice balance changed'));
    expect(screen.queryByText(/may already be saved/)).toBeNull();
  });

  it.each([['back', -3600000], ['forward', 3600000]])('needs 15 seconds on this page when the clock is moved %s, and moves focus with the screen', async (_way, shift) => {
    const sentAt = Date.now();
    localStorage.setItem('crx:pending-payment:user-1', JSON.stringify({
      customerId: 'cust-1', cents: 50000, paymentDate: '2026-11-24', override: false, id: 'first', saved: false, sentAt, started: sentAt,
    }));
    const opened = 1_000_000; // whole, so 15 seconds later is exactly 15 seconds
    const tick = vi.spyOn(performance, 'now').mockReturnValue(opened);
    try {
      renderPayments();
      expect(screen.getByRole('heading', { name: 'Check the previous payment' })).toHaveFocus();
      vi.setSystemTime(new Date(sentAt + shift));
      const check = () => screen.getByRole('button', { name: /I checked the outcome/ });
      tick.mockReturnValue(opened + 14999);
      fireEvent.click(check());
      expect(await screen.findByText(/Wait 15 seconds/)).toBeVisible();
      await waitFor(() => expect(check()).toBeEnabled());
      expect(localStorage.getItem('crx:pending-payment:user-1')).not.toBeNull();
      tick.mockReturnValue(opened + 15000);
      fireEvent.click(check());
      await waitFor(() => expect(screen.getByRole('combobox', { name: 'Customer' })).toHaveFocus());
      expect(localStorage.getItem('crx:pending-payment:user-1')).toBeNull();
    } finally { tick.mockRestore(); }
  });

  const dated = (days: object) => JSON.stringify({
    id: 'first', customerId: 'cust-1', cents: 50000, paymentDate: '2026-11-24', override: false, saved: false, sentAt: 1, started: 1, ...days,
  });
  it.each([
    '{broken', '{"id":"first"}', dated({ paymentDate: 'soon' }), dated({ paymentDate: '2026-02-30' }), dated({ earlierDays: ['2026-13-01'] }),
  ])('shows a damaged warning when the page opens and sends nothing (%s)', async (marker) => {
    localStorage.setItem('crx:pending-payment:user-1', marker);
    await fillPayment('');
    expect(screen.getByText(/warning saved on this browser cannot be read.*may already be saved.*Contact the office/)).toBeVisible();
    apply();
    await waitFor(() => expect(screen.getByRole('button', { name: /Apply Payment/ })).toBeEnabled());
    expect(screen.getByText(/warning saved on this browser cannot be read/)).toBeVisible();
    expect(rpcCalls()).toHaveLength(0);
    expect(localStorage.getItem('crx:pending-payment:user-1')).toBe(marker);
  });

  it('keeps an unresolved payment across reopening, only for the same login', async () => {
    mockRpc.mockRejectedValueOnce(new Error('Failed to fetch'));
    const view = await fillPayment('');
    apply();
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'Failed to fetch'));
    view.unmount();
    const marker = localStorage.getItem('crx:pending-payment:user-1')!;
    expect(Object.keys(JSON.parse(marker)).sort()).toEqual(['cents', 'customerId', 'id', 'override', 'paymentDate', 'saved', 'sentAt', 'started']);
    mockAuth.id = 'user-2';
    const other = renderPayments();
    expect(screen.queryByText('Check the previous payment')).not.toBeInTheDocument();
    other.unmount();
    mockAuth.id = 'user-1';
    mockAuth.role = 'sales_rep';
    mockFrom.mockImplementation(() => buildChain({ data: null, error: { message: 'Denied' } }));
    renderPayments();
    expect(screen.getByText(/Even one matching receipt/)).toBeVisible();
    expect(await screen.findByText(/Farm unavailable/)).toHaveTextContent('$500.00');
    expect(screen.queryByRole('link', { name: 'Payment History' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Customer' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /I checked the outcome/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Wait 15 seconds');
    const tick = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 16000);
    try {
      fireEvent.click(screen.getByRole('button', { name: /I checked the outcome/ }));
      expect(await screen.findByRole('combobox', { name: 'Customer' })).toHaveValue('');
    } finally { tick.mockRestore(); }
    expect(rpcCalls()).toHaveLength(1);
    expect(localStorage.getItem('crx:pending-payment:user-1')).toBeNull();
    mockAuth.role = 'admin';
  });

  it.each([
    { ...saved.data, allocation_set_id: 'invalid' },
    { ...saved.data, total_allocated_cents: 0 },
    // Adds up to the check, but puts part of it in prepay instead of on the invoice.
    { ...saved.data, total_allocated_cents: 30000, prepay_created_cents: 20000 },
  ])('keeps the warning for a mismatched receipt', async data => {
    mockRpc.mockResolvedValueOnce({ data, error: null });
    const view = await fillPayment('');
    apply();
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.any(String)));
    view.unmount();
    renderPayments();
    expect(screen.getByText('Check the previous payment')).toBeVisible();
  });

  it('stops an expired retry and keeps an unusable receipt for manual checking', async () => {
    mockRpc.mockResolvedValueOnce({ data: { success: true, allocation_set_id: 'partial' }, error: null });
    const view = await fillPayment('');
    apply();
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.any(String)));
    vi.setSystemTime(new Date('2026-11-26T03:30:00Z'));
    apply();
    expect(await screen.findByText(/Finish checking the earlier payment/)).toBeVisible();
    expect(rpcCalls()).toHaveLength(1);
    view.unmount();
    renderPayments();
    expect(screen.getByText('Check the previous payment')).toBeVisible();
  });

  it('checks for a missing reply even on a tab opened earlier and never clears a newer warning', async () => {
    const storage = 'crx:pending-payment:user-1';
    const warning = { customerId: 'cust-1', cents: 50000, paymentDate: '2026-11-24', override: false, id: 'first', saved: false, sentAt: Date.now(), started: Date.now() };
    await fillPayment('');
    localStorage.setItem(storage, JSON.stringify(warning));
    apply();
    const check = await screen.findByRole('button', { name: /I checked the outcome/ });
    const newer = JSON.stringify({ ...warning, id: 'second' });
    localStorage.setItem(storage, newer);
    fireEvent.click(check);
    expect(await screen.findByText(/pending payment changed/)).toBeVisible();
    expect(localStorage.getItem(storage)).toBe(newer);
    expect(rpcCalls()).toHaveLength(0);
  });

  it('keeps a pending send protected across navigation until the reply arrives', async () => {
    let finish!: (value: typeof saved) => void;
    mockRpc.mockReturnValueOnce(new Promise<typeof saved>(resolve => { finish = resolve; }));
    const view = await fillPayment('');
    apply();
    await waitFor(() => expect(rpcCalls()).toHaveLength(1));
    view.unmount();
    const observer = renderPayments();
    fireEvent.click(screen.getByRole('button', { name: /I checked the outcome/ }));
    expect(await screen.findByText(/another tab/)).toBeVisible();
    await act(async () => finish(saved));
    expect(localStorage.getItem('crx:pending-payment:user-1')).not.toBeNull();
    expect(mockToast).not.toHaveBeenCalledWith('success', expect.anything());
    // The open notice follows the reply by itself; no reload is needed.
    expect(screen.getByText('Payment already saved')).toBeVisible();
    expect(screen.queryByText(/another tab/)).toBeNull();
    observer.unmount();
    renderPayments();
    expect(screen.getByText('Payment already saved')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('combobox', { name: 'Customer' })).toHaveValue('');
  });

  it('opens a blank payment when a late refusal settles the payment the notice warns about', async () => {
    let finish!: (value: unknown) => void;
    mockRpc.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const view = await fillPayment('');
    apply();
    await waitFor(() => expect(rpcCalls()).toHaveLength(1));
    view.unmount();
    renderPayments();
    expect(screen.getByText('Check the previous payment')).toBeVisible();
    await act(async () => finish({ data: null, error: { code: 'P0001', message: 'Invoice balance changed' } }));
    expect(await screen.findByRole('combobox', { name: 'Customer' })).toHaveValue('');
    expect(screen.queryByText('Check the previous payment')).toBeNull();
    expect(mockToast).toHaveBeenCalledWith('error', expect.stringContaining('was refused. It was not saved.'), { sticky: true });
  });

  it('lets Continue follow a warning that another tab saved or settled', async () => {
    const storage = 'crx:pending-payment:user-1';
    const warning = { customerId: 'cust-1', cents: 50000, paymentDate: '2026-11-24', override: false, id: 'first', saved: false, sentAt: Date.now(), started: Date.now() };
    localStorage.setItem(storage, JSON.stringify(warning));
    renderPayments();
    localStorage.setItem(storage, JSON.stringify({ ...warning, saved: true }));
    fireEvent.click(screen.getByRole('button', { name: /I checked the outcome/ }));
    expect(await screen.findByText('Payment already saved')).toBeVisible();
    expect(localStorage.getItem(storage)).not.toBeNull();
    localStorage.setItem(storage + ':resolved', 'first');
    localStorage.removeItem(storage);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('combobox', { name: 'Customer' })).toHaveValue('');
  });

  it('rejects an older draft even if another tab has already cleared the warning', async () => {
    await fillPayment('');
    localStorage.setItem('crx:pending-payment:user-1:resolved', 'other-checked');
    apply();
    expect(await screen.findByText(/handled in another tab.*may or may not have been saved/)).toBeVisible();
    expect(screen.getByRole('button', { name: /Apply Payment/ })).toBeDisabled();
    expect(rpcCalls()).toHaveLength(0);
  });

  it('uses elapsed time too when the wall clock no longer shows an expired receipt', async () => {
    mockRpc.mockRejectedValueOnce(new Error('Failed to fetch'));
    await fillPayment('');
    apply();
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'Failed to fetch'));
    const tick = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 86400000);
    try {
      apply();
      expect(await screen.findByText(/Finish checking the earlier payment/)).toBeVisible();
      expect(rpcCalls()).toHaveLength(1);
    } finally { tick.mockRestore(); }
  });

  it('shows both dates when an edited retry may also have saved', async () => {
    mockRpc.mockRejectedValue(new Error('Failed to fetch'));
    const view = await fillPayment('');
    apply();
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'Failed to fetch'));
    stepDate('day', 'ArrowDown');
    apply();
    await waitFor(() => expect(rpcCalls()).toHaveLength(2));
    view.unmount();
    renderPayments();
    expect(screen.getByText(/Payment date 11\/23\/2026/)).toBeVisible();
    expect(screen.getByText(/Also check the earlier/)).toHaveTextContent('11/24/2026');
  });

  it('cannot send a different amount under an unresolved warning', async () => {
    mockRpc.mockRejectedValueOnce(new Error('Failed to fetch'));
    await fillPayment('');
    apply();
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'Failed to fetch'));
    fireEvent.change(screen.getByLabelText('Check Amount'), { target: { value: '501' } });
    apply();
    expect(await screen.findByText(/Finish checking the earlier payment/)).toBeVisible();
    expect(rpcCalls()).toHaveLength(1);
  });

  it('does not submit from a browser without cross-tab coordination', async () => {
    await fillPayment('');
    Reflect.deleteProperty(navigator, 'locks');
    apply();
    expect(await screen.findByText(/Cannot protect this payment/)).toBeVisible();
    expect(rpcCalls()).toHaveLength(0);
  });

  it('sends nothing if a recovery warning cannot be stored', async () => {
    await fillPayment('');
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage full'); });
    try {
      apply();
      expect(await screen.findByText(/Cannot protect this payment/)).toBeVisible();
      expect(rpcCalls()).toHaveLength(0);
    } finally { write.mockRestore(); }
  });

  it('a connection dropped mid-save is treated as maybe saved: the retry still reaches it', async () => {
    const replies = [
      () => Promise.resolve({ data: null, error: { code: '08006', message: 'connection failure' } }),
      () => Promise.resolve(saved),
    ];
    mockRpc.mockImplementation(() => replies.shift()!());
    await fillPayment();
    apply();
    await waitFor(() => expect(rpcCalls()).toHaveLength(1));
    closedPeriods = [{ period_start: '2026-11-01', period_end: '2026-11-30' }];
    apply();
    await waitFor(() => expect(rpcCalls()).toHaveLength(2));
    expect(rpcCalls()[1][1].p_idempotency_key).toBe(rpcCalls()[0][1].p_idempotency_key);
  });

  it('asks before paying an invoice dated after the payment', async () => {
    mockFrom.mockImplementation((table: string) => buildChain(
      table === 'customers' ? { data: [customer], error: null }
        : table === 'invoices' ? { data: [{ ...openInvoice, invoice_date: '2026-11-24' }], error: null, count: 1 } as { data: unknown; error: unknown }
          : { data: [], error: null },
    ));
    await fillPayment();
    stepDate('day', 'ArrowDown');
    apply();
    expect(await screen.findByText(/INV-1 is dated after this payment \(11\/23\/2026\)\. Check the payment date before saving\./)).toBeInTheDocument();
    expect(rpcCalls()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: /^Record payment/ }));
    await waitFor(() => expect(rpcCalls()).toHaveLength(1));
    expect(rpcCalls()[0][1]).toMatchObject({ p_payment_date: '2026-11-23' });
    // The list captured at Apply is what the confirmed save sends.
    expect(rpcCalls()[0][1].p_expected_open_invoices).toEqual([{ invoice_id: 'i1', balance_cents: 50000 }]);
  });

  it('a retry after a lost reply still reaches the save when the month has since been closed', async () => {
    let replyLost = true;
    mockRpc.mockImplementation(() => {
      if (replyLost) { replyLost = false; return Promise.reject(new Error('Failed to fetch')); }
      return Promise.resolve(saved);
    });
    await fillPayment();
    apply();
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'Failed to fetch'));

    closedPeriods = [{ period_start: '2026-11-01', period_end: '2026-11-30' }];
    apply();
    await waitFor(() => expect(rpcCalls()).toHaveLength(2));
    const [first, second] = rpcCalls().map(([, args]) => args);
    expect(second.p_idempotency_key).toBe(first.p_idempotency_key);
    expect(screen.queryByText(/is in a closed month/)).not.toBeInTheDocument();
  });

  it('asks before leaving when only the payment date was changed', async () => {
    const { router } = renderPayments();
    stepDate('day', 'ArrowDown');
    await act(async () => { await router.navigate('/elsewhere'); });
    expect(await screen.findByText('Leave without saving?')).toBeInTheDocument();
  });

  it('keeps the picked date for the next check, without counting it as unsaved', async () => {
    const { router } = await fillPayment();
    stepDate('day', 'ArrowDown', 3);
    apply();
    fireEvent.click(await screen.findByRole('button', { name: /Next Check/ }));
    expect(shownDate()).toBe('11/21/2026');
    // Said plainly, so a carried date is not missed on the next customer's check.
    expect(screen.getByText(/Kept from the last check: 3 days before today/)).toBeInTheDocument();
    await act(async () => { await router.navigate('/elsewhere'); });
    expect(await screen.findByText('Somewhere else')).toBeInTheDocument();
  });

  it('sends the open invoices the check was allocated against', async () => {
    await fillPayment();
    apply();
    await waitFor(() => expect(rpcCalls()).toHaveLength(1));
    expect(rpcCalls()[0][1].p_expected_open_invoices).toEqual([{ invoice_id: 'i1', balance_cents: 50000 }]);
  });

  it('a list that changed since allocating: nothing saved, a plain warning, amounts cleared, check kept, fresh list', async () => {
    mockRpc.mockImplementation(() => Promise.resolve({ data: null, error: { code: 'P0001', message: "STALE_INVOICE_LIST: this customer's open invoices changed after the payment was allocated; nothing was saved" } }));
    await fillPayment('777');
    expect(screen.getByText('Allocated:').parentElement!).toHaveTextContent('$500.00');
    // Someone else paid part of INV-1 meanwhile: the reload shows the new balance.
    mockFrom.mockImplementation((table: string) => buildChain(
      table === 'customers' ? { data: [customer], error: null }
        : table === 'invoices' ? { data: [{ ...openInvoice, balance_cents: 20000 }], error: null, count: 1 } as { data: unknown; error: unknown }
          : { data: [], error: null },
    ));
    apply();
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('warning', expect.stringMatching(/open invoices changed since you allocated/)));
    await waitFor(() => expect(screen.getByText('Allocated:').parentElement!).toHaveTextContent('$0.00'));
    expect((await screen.findAllByText('$200.00')).length).toBeGreaterThan(0);
    expect((screen.getByLabelText('Check Amount') as HTMLInputElement).value).toBe('500.00');
    expect((screen.getByLabelText('Check #') as HTMLInputElement).value).toBe('777');
    expect(mockToast).not.toHaveBeenCalledWith('error', expect.anything());

    // Allocating again sends the fresh list.
    mockRpc.mockImplementation(() => Promise.resolve(saved));
    fireEvent.click(screen.getByRole('button', { name: /Auto-Allocate/ }));
    apply();
    await waitFor(() => expect(rpcCalls()).toHaveLength(2));
    expect(rpcCalls()[1][1].p_expected_open_invoices).toEqual([{ invoice_id: 'i1', balance_cents: 20000 }]);
  });
});

describe('autoAllocate', () => {
  it('allocates full amount to single invoice', () => {
    const result = autoAllocate(10000, [{ id: 'inv-1', balance_cents: 10000 }]);
    expect(result.get('inv-1')).toBe(10000);
  });

  it('allocates across multiple invoices oldest first', () => {
    const invoices = [
      { id: 'inv-1', balance_cents: 5000 },
      { id: 'inv-2', balance_cents: 3000 },
      { id: 'inv-3', balance_cents: 4000 },
    ];
    const result = autoAllocate(7000, invoices);
    expect(result.get('inv-1')).toBe(5000);
    expect(result.get('inv-2')).toBe(2000);
    expect(result.has('inv-3')).toBe(false);
  });

  it('returns empty map for zero amount', () => {
    const result = autoAllocate(0, [{ id: 'inv-1', balance_cents: 5000 }]);
    expect(result.size).toBe(0);
  });

  it('returns empty map for negative amount', () => {
    const result = autoAllocate(-100, [{ id: 'inv-1', balance_cents: 5000 }]);
    expect(result.size).toBe(0);
  });

  it('skips invoices with zero balance', () => {
    const invoices = [
      { id: 'inv-1', balance_cents: 0 },
      { id: 'inv-2', balance_cents: 3000 },
    ];
    const result = autoAllocate(5000, invoices);
    expect(result.has('inv-1')).toBe(false);
    expect(result.get('inv-2')).toBe(3000);
  });

  it('handles NaN/Infinity gracefully', () => {
    expect(autoAllocate(NaN, [{ id: 'inv-1', balance_cents: 5000 }]).size).toBe(0);
    expect(autoAllocate(Infinity, [{ id: 'inv-1', balance_cents: 5000 }]).size).toBe(0);
  });
});
