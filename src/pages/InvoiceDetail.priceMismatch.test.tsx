// T1.4 on the chemical-sale invoice: a line re-priced off its order line gets the quote-price note and "Use $X" under
// its Why reason. Advisory only: the save is unchanged and nothing else is called. Fake data only.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { sanitizeError } from '../lib/errorSanitizer';
import { cantTell } from '../test-utils/priceMismatchSample';

// The order check (quoteCheckedOrderItemIds) runs for real on the mocked tables: `order` is what orders returns.
const Q = vi.hoisted(() => ({ lookup: vi.fn(), order: { booking_draw: false, customer_id: 'cust-zz' }, invoice: {} as Record<string, unknown>, clethCents: 725, reloadable: false, hangChecks: false }));
vi.mock('../lib/quotePriceScreens', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchQuotePriceForLine: Q.lookup,
}));

const { mockFrom, mockRpc, mockToast, mockNavigate, mockCaptureException, intentKeys, nextIntentKey } = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn().mockImplementation(() => Promise.resolve({ data: null, error: null })),
  mockToast: vi.fn(),
  mockNavigate: vi.fn(),
  mockCaptureException: vi.fn(),
  intentKeys: new Map<string, string>(),
  nextIntentKey: { value: 0 },
}));
// The credit check's customer_credit_exposure answer: no limit set unless a test says otherwise.
const { mockCreditExposure } = vi.hoisted(() => ({
  mockCreditExposure: vi.fn(() => Promise.resolve({ data: { customer_id: 'cust-1', credit_limit_cents: null, exposure_cents: 0 }, error: null })),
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
  const promise = Promise.resolve(result);
  self.then = promise.then.bind(promise);
  self.catch = promise.catch.bind(promise);
  self.finally = promise.finally.bind(promise);
  return self;
}

// Fixtures already carry cost; the admin cost read (get_admin_cost_fields) passes rows through.
// Live hides the sales tax and standing discount controls until commission ships (billingM4Enabled).
const billingM4 = vi.hoisted(() => ({ on: true }));
vi.mock('../lib/billingFeatures', () => ({ billingM4Enabled: () => billingM4.on }));
vi.mock('../lib/costFields', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/costFields')>()),
  withAdminCost: async (_table: string, row: unknown) => row,
  withAdminCosts: async (_table: string, rows: readonly unknown[]) => [...rows],
  withAdminNestedCosts: async (_table: string, rows: readonly unknown[]) => [...rows],
}));

const warningSession = vi.hoisted(() => vi.fn(async () => ({ data: { session: { user: { id: 'user-1' } } } })));
vi.mock('../lib/db', () => ({
  // The version-bearing reads use the invoices_postable view (20261022090000): same rows as invoices here.
  supabase: { from: (table: string) => mockFrom(table === 'invoices_postable' ? 'invoices' : table), rpc: mockRpc, auth: { getSession: warningSession } },
  supabaseUntyped: {
    from: (table: string) => mockFrom(table),
    rpc: (name: string, args: unknown) => (name === 'customer_credit_exposure' ? mockCreditExposure() : mockRpc(name, args)),
  },
  checkMutationResult: vi.fn(),
  assertRpcResult: vi.fn((d) => d),
  sanitizeError: (e: unknown) => sanitizeError(e),
  // Posting refusals fall through to sanitizeError here; the token check mirrors db.ts's prefix rule.
  describePostInvoiceBlock: () => null,
  hasRpcCode: (e: unknown, code: string) => {
    const message = e instanceof Error ? e.message : String((e as { message?: unknown } | null)?.message ?? '');
    return message === code || message.startsWith(`${code}:`) || message.startsWith(`${code} `);
  },
  rpcAuthErrorMessage: () => null,
  RpcErrorCodes: new Proxy({}, { get: (_target, name) => name }),
}));

vi.mock('../lib/sentry', () => ({ Sentry: { captureException: mockCaptureException } }));

// Admin unless a test says otherwise (the action parity tests also run as a sales rep).
const { authRole, signedInAs } = vi.hoisted(() => ({ authRole: { value: 'admin' }, signedInAs: vi.fn((id: string) => id === 'user-1') }));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: 'user-1', role: authRole.value, full_name: 'Test Admin' }, role: authRole.value, isSignedInAs: signedInAs }),
}));

vi.mock('../components/ui/Toast', () => ({
  useToast: () => ({ toast: mockToast }),
}));

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return { ...actual, useNavigate: () => mockNavigate };
});

vi.mock('../hooks/useIdempotencyKey', () => ({
  useIdempotencyKey: (operation: string, userId: string, intentScope = '') => {
    const scope = JSON.stringify([operation, userId, intentScope]);
    const getFor = (dynamicIntentScope: string) => JSON.stringify([operation, userId, dynamicIntentScope]);
    const getOrCreate = (keyScope: string) => {
      let key = intentKeys.get(keyScope);
      if (!key) {
        nextIntentKey.value += 1;
        key = `test-idem-key-${nextIntentKey.value}`;
        intentKeys.set(keyScope, key);
      }
      return key;
    };
    return {
      getKey: () => getOrCreate(scope),
      resetKey: () => { intentKeys.delete(scope); },
      getKeyFor: (dynamicIntentScope: string) => getOrCreate(getFor(dynamicIntentScope)),
      resetKeyFor: (dynamicIntentScope: string) => { intentKeys.delete(getFor(dynamicIntentScope)); },
    };
  },
}));

vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));
// The real line and detail guards; only PDF output and the acres read are stubbed.
vi.mock('../lib/invoicePdf', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/invoicePdf')>();
  return {
    ...actual,
    // The real reader by default; a test can return a share with more decimals than the reader gives.
    loadBillSplitPayers: vi.fn(actual.loadBillSplitPayers),
    readablePayerPages: vi.fn(actual.readablePayerPages),
    loadInvoicePdfDataById: vi.fn(),
    downloadInvoicePdfPages: vi.fn(),
    downloadInvoicePdf: vi.fn(),
    generateInvoicePdf: vi.fn(),
    deriveFieldAppAppliedAcres: vi.fn(),
    groupReturnCreditDisplayItems: vi.fn((_invoiceType: string, items: unknown[]) => items),
  };
});
vi.mock('../lib/emailService', () => ({
  sendEmail: vi.fn(),
  buildEmailHtml: vi.fn(() => '<p>test</p>'),
  isInvoiceEmailSuppressed: vi.fn(() => false),
}));
vi.mock('../lib/dateUtils', () => ({
  localToday: vi.fn(() => '2026-03-16'),
  // DELIBERATELY a different date from localToday (CodeRabbit, 2026-09-04). The first version of
  // this mock pinned both to 2026-03-16, which made the new-invoice date assertion below unable
  // to fail: reverting InvoiceDetail back to localToday() would have produced the identical value
  // and the suite would still have been green. The two dates must differ for that test to
  // discriminate at all.
  todayInBusinessTz: vi.fn(() => '2026-09-30'),
  latestInvoiceDate: vi.fn(() => '2027-09-30'),
  invoiceDateTooFarProblem: vi.fn(() => null),
  parseLocalDate: vi.fn((d: string) => new Date(d)),
}));
// parseCents is deliberately NOT mocked: the real parser refuses more than two
// decimals (null) and a rounding stand-in would let this page's refusal branches
// pass whether or not they work (2026-09-03).
// useBlocker needs a data router; MemoryRouter is not one. Record what the page asks it to guard.
const { unsavedGuardCalls } = vi.hoisted(() => ({ unsavedGuardCalls: [] as boolean[] }));
vi.mock('../hooks/useUnsavedChanges', () => ({
  useUnsavedChanges: (isDirty: boolean) => {
    unsavedGuardCalls.push(isDirty);
    return { state: 'unblocked', reset: vi.fn(), proceed: vi.fn() };
  },
}));
vi.mock('../components/invoices/WriteOffModal', () => ({ default: ({ open }: { open: boolean }) => (open ? <div>Write-off form</div> : null) }));
// Open, it offers one button that prints with default options, so Print can be driven end to end.
vi.mock('../components/invoices/InvoicePrintDialog', () => ({
  default: ({ open, onPrint }: { open: boolean; onPrint: (options: Record<string, unknown>) => void }) => (open ? (
    <>
      <button type="button" onClick={() => onPrint({})}>Print with defaults</button>
      <button type="button" onClick={() => onPrint({ one_page_per_payer: true })}>Print a page per payer</button>
    </>
  ) : null),
}));

import '../test-utils/paymentLocks';
import InvoiceDetail from './InvoiceDetail';

const lines = () => [
  { id: 'line-cleth', order_item_id: 'oi-cleth', product_id: 'prod-cleth', product: { product_name: 'Clethodim 2EC' }, description: 'Clethodim 2EC',
    quantity: 50, unit_price_cents: 725, extended_cents: 36250, cost_cents: 500, sort_order: 0, unit_size: 'gal',
    order_item: { price_per_unit: 7.25, quote_item_id: null } },
  { id: 'line-atz', order_item_id: 'oi-atz', product_id: 'prod-atz', product: { product_name: 'Atrazine 4L' }, description: 'Atrazine 4L',
    quantity: 60, unit_price_cents: 545, extended_cents: 32700, cost_cents: 400, sort_order: 1, unit_size: 'gal',
    order_item: { price_per_unit: 5.45, quote_item_id: 'qi-atz' } },
];
const invoice = {
  id: 'inv-5027', invoice_number: 'INV-5027', invoice_type: 'chemical_sale', status: 'draft', customer_id: 'cust-zz',
  order_id: 'ord-2210', delivery_id: 'del-1', invoice_date: '2026-12-22', due_date: null, payment_terms: null,
  total_amount_cents: 68950, balance_cents: 68950, header_notes: '', footer_notes: '', purchase_order_ref: '',
  created_at: '2026-12-22T00:00:00Z',
};
const QUOTE = { quote_id: 'q1', quote_number: 'Q-1042', quote_item_id: 'qi1', price_cents: 850, unit_size: 'gal', comparable: true, not_comparable_reason: null };

function setup() {
  let invoiceCalls = 0;
  mockFrom.mockImplementation((table: string) => {
    if (table === 'invoices') {
      invoiceCalls += 1;
      return buildChain({ data: (Q.reloadable ? (invoiceCalls - 1) % 3 < 2 : invoiceCalls <= 2) ? { ...invoice, ...Q.invoice } : [], error: null });
    }
    if (table === 'invoice_items') return buildChain({ data: lines().map((l) => (l.id === 'line-cleth' ? { ...l, unit_price_cents: Q.clethCents } : l)), error: null });
    if (table === 'order_items' && Q.hangChecks) return { select: () => ({ in: () => new Promise(() => {}) }) };
    if (table === 'order_items') {
      return buildChain({ data: [{ id: 'oi-cleth', order_id: 'ord-2210', product_id: 'prod-cleth', price_per_unit: 7.25, quote_item_id: null },
        { id: 'oi-atz', order_id: 'ord-2210', product_id: 'prod-atz', price_per_unit: 5.45, quote_item_id: 'qi-atz' }], error: null });
    }
    if (table === 'orders') return buildChain({ data: [{ id: 'ord-2210', order_number: 'ORD-2210', ...Q.order }], error: null });
    return buildChain({ data: [], error: null });
  });
  mockRpc.mockImplementation((name: string) => Promise.resolve(
    name === 'idempotency_intent_binding_enabled' ? { data: true, error: null }
      : name === 'save_invoice' ? { data: 'inv-5027', error: null } : { data: null, error: null }));
  render(
    <MemoryRouter initialEntries={['/invoices/inv-5027']}>
      <Routes><Route path="/invoices/:id" element={<InvoiceDetail />} /></Routes>
    </MemoryRouter>,
  );
}
const price = (name: string) => screen.getByRole('textbox', { name: `Unit price for ${name}` });
const typePrice = (name: string, value: string) => {
  fireEvent.change(price(name), { target: { value } });
  fireEvent.blur(price(name));
};
const loaded = async () => { await waitFor(() => expect(screen.getAllByText('INV-5027').length).toBeGreaterThan(0), { timeout: 3000 }); };
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
const saveCalls = () => mockRpc.mock.calls.filter(([name]) => name === 'save_invoice');
const orderChecks = () => mockFrom.mock.calls.filter(([table]) => table === 'orders').length;
const noLookup = async () => {
  await new Promise((r) => setTimeout(r, 450));
  expect(Q.lookup).not.toHaveBeenCalled();
  expect(screen.queryByText(/Quoted \$/)).toBeNull();
  expect(screen.queryByRole('button', { name: /^Use the quoted/ })).toBeNull();
};

describe('InvoiceDetail quote-price note (T1.4)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    intentKeys.clear();
    nextIntentKey.value = 0;
    authRole.value = 'sales_rep';
    Q.lookup.mockResolvedValue(QUOTE);
    Q.order = { booking_draw: false, customer_id: 'cust-zz' };
    Q.invoice = {};
    Q.clethCents = 725;
    Q.reloadable = false;
    Q.hangChecks = false;
  });
  afterEach(() => { authRole.value = 'admin'; });

  it('a line at its order price is never looked up and shows no note', async () => {
    setup();
    await loaded();
    await noLookup();
  });

  it('a line re-priced off its order line (same customer as the order): the note shows; the save is unchanged and nothing else is called', async () => {
    setup();
    await loaded();
    typePrice('Clethodim 2EC', '7.00');
    const why = await screen.findByRole('textbox', { name: 'Why $7.00, not the ordered $7.25?' }, { timeout: 3000 });
    expect(why).toHaveAccessibleDescription('Logged with your name and both prices.');
    expect(await screen.findByRole('status', { name: '' }, { timeout: 3000 })).toHaveTextContent('Quoted $8.50 on Q-1042; this line $7.00 (\u2212$1.50/gal)');
    expect(Q.lookup).toHaveBeenCalledWith('cust-zz', { productId: 'prod-cleth', unitSize: 'gal', quoteItemId: null });
    fireEvent.change(why, { target: { value: 'Matched co-op price for this grower' } });
    save();
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Invoice saved'), { timeout: 3000 });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(saveCalls()).toHaveLength(1);
    expect(mockRpc.mock.calls.map(([name]) => name).filter((n) => /price_mismatch/.test(n))).toEqual([]);
  });

  it('can\'t tell which price the customer got: the note shows under the reason, with no Use, and the save is unchanged', async () => {
    Q.lookup.mockResolvedValue(cantTell());
    setup();
    await loaded();
    typePrice('Clethodim 2EC', '7.00');
    expect(await screen.findByText("Can't tell which price the customer got", undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.getByText(/If it's different, change the price here/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Use the quoted/ })).toBeNull();
    fireEvent.change(screen.getByRole('textbox', { name: 'Why $7.00, not the ordered $7.25?' }), { target: { value: 'Damaged jugs' } });
    save();
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Invoice saved'), { timeout: 3000 });
    expect(saveCalls()).toHaveLength(1);
  });

  it('Use $8.50 sets the price like typing it; the old reason is cleared', async () => {
    setup();
    await loaded();
    typePrice('Clethodim 2EC', '7.00');
    fireEvent.change(await screen.findByRole('textbox', { name: /^Why \$7\.00/ }, { timeout: 3000 }), { target: { value: 'x' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Use the quoted $8.50 for Clethodim 2EC' }, { timeout: 3000 }));
    await waitFor(() => expect(price('Clethodim 2EC')).toHaveValue('8.50'), { timeout: 3000 });
    expect(screen.getByRole('textbox', { name: 'Why $8.50, not the ordered $7.25?' })).toHaveValue('');
    expect(Q.lookup).toHaveBeenCalledTimes(2);
  });

  it('R74 (outside review): Quoted $12, saved and reloaded, the quote lowered to $10: the old $12 is never offered again', async () => {
    // Each load reads the invoice twice (preflight, row), then its order's invoice list.
    Q.reloadable = true;
    Q.lookup.mockResolvedValue({ ...QUOTE, price_cents: 1200 });
    setup();
    await loaded();
    typePrice('Clethodim 2EC', '7.00');
    fireEvent.change(await screen.findByRole('textbox', { name: /^Why \$7\.00/ }, { timeout: 3000 }), { target: { value: 'Matched co-op price' } });
    await screen.findByText('Quoted $12.00 on Q-1042; this line $7.00', undefined, { timeout: 3000 });
    Q.clethCents = 700;
    save();
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Invoice saved'), { timeout: 3000 });
    await waitFor(() => expect(screen.queryByText(/Quoted \$12/)).toBeNull(), { timeout: 3000 });
    Q.lookup.mockResolvedValue({ ...QUOTE, price_cents: 1000 });
    typePrice('Clethodim 2EC', '7.10');
    await screen.findByRole('textbox', { name: /^Why \$7\.10/ }, { timeout: 3000 });
    expect(screen.queryByText(/Quoted \$12/)).toBeNull();
    expect(await screen.findByText('Quoted $10.00 on Q-1042; this line $7.10', undefined, { timeout: 3000 })).toBeInTheDocument();
  });

  it('the quote changed since the note was drawn: Use applies nothing, says so and shows the new note', async () => {
    setup();
    await loaded();
    typePrice('Clethodim 2EC', '7.00');
    await screen.findByText('Quoted $8.50 on Q-1042; this line $7.00', undefined, { timeout: 3000 });
    Q.lookup.mockResolvedValue({ ...QUOTE, price_cents: 800 });
    fireEvent.click(screen.getByRole('button', { name: 'Use the quoted $8.50 for Clethodim 2EC' }));
    expect(await screen.findByRole('alert', {}, { timeout: 3000 })).toHaveTextContent('The quote changed. Check the new price.');
    expect(price('Clethodim 2EC')).toHaveValue('7.00');
    expect(screen.getByText('Quoted $8.00 on Q-1042; this line $7.00')).toBeInTheDocument();
  });

  it('the fresh lookup fails: Use applies nothing and says so', async () => {
    setup();
    await loaded();
    typePrice('Clethodim 2EC', '7.00');
    await screen.findByText('Quoted $8.50 on Q-1042; this line $7.00', undefined, { timeout: 3000 });
    Q.lookup.mockRejectedValue(new Error('network'));
    fireEvent.click(screen.getByRole('button', { name: 'Use the quoted $8.50 for Clethodim 2EC' }));
    expect(await screen.findByRole('alert', {}, { timeout: 3000 })).toHaveTextContent("Couldn't check the quote. Try again.");
    expect(price('Clethodim 2EC')).toHaveValue('7.00');
  });

  it('I1: the line above is removed while the check runs: the late answer is written on no line', async () => {
    setup();
    await loaded();
    typePrice('Atrazine 4L', '5.20');
    await screen.findByText('Quoted $8.50 on Q-1042; this line $5.20', undefined, { timeout: 3000 });
    let answer!: (q: unknown) => void;
    Q.lookup.mockImplementationOnce(() => new Promise((r) => { answer = r; }));
    fireEvent.click(screen.getByRole('button', { name: 'Use the quoted $8.50 for Atrazine 4L' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove Clethodim 2EC' }));
    await act(async () => { answer(QUOTE); });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getAllByRole('textbox', { name: /^Unit price for/ })).toHaveLength(1);
    expect(price('Atrazine 4L')).toHaveValue('5.20');
  });

  it('F1: Use pressed, then the set of lines changes and its new check is still running when the answer lands: no write', async () => {
    setup();
    await loaded();
    typePrice('Clethodim 2EC', '7.00');
    typePrice('Atrazine 4L', '5.20');
    await screen.findByText('Quoted $8.50 on Q-1042; this line $7.00', undefined, { timeout: 3000 });
    await screen.findByText('Quoted $8.50 on Q-1042; this line $5.20', undefined, { timeout: 3000 });
    let answer!: (q: unknown) => void;
    Q.lookup.mockImplementationOnce(() => new Promise((r) => { answer = r; }));
    fireEvent.click(screen.getByRole('button', { name: 'Use the quoted $8.50 for Clethodim 2EC' }));
    Q.hangChecks = true;
    fireEvent.click(screen.getByRole('button', { name: 'Remove Atrazine 4L' }));
    await act(async () => { answer(QUOTE); });
    await new Promise((r) => setTimeout(r, 50));
    expect(price('Clethodim 2EC')).toHaveValue('7.00');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([999999998, 999999999, 1000000000])('Use sets exactly %i cents on the line', async (cents) => {
    Q.lookup.mockResolvedValue({ ...QUOTE, price_cents: cents });
    setup();
    await loaded();
    typePrice('Clethodim 2EC', '7.00');
    fireEvent.click(await screen.findByRole('button', { name: /^Use the quoted/ }, { timeout: 3000 }));
    await waitFor(() => expect(price('Clethodim 2EC')).toHaveValue((cents / 100).toFixed(2)), { timeout: 3000 });
  });

  it('a split-bill payer\'s invoice (its customer is not the order\'s): the order is checked, no lookup, no note', async () => {
    Q.order = { booking_draw: false, customer_id: 'cust-order-owner' };
    setup();
    await loaded();
    typePrice('Clethodim 2EC', '7.00');
    await screen.findByRole('textbox', { name: 'Why $7.00, not the ordered $7.25?' }, { timeout: 3000 });
    await waitFor(() => expect(orderChecks()).toBeGreaterThan(0), { timeout: 3000 });
    await noLookup();
  });

  it('O1/O3: a posted invoice (prices read only) with a line saved off its order price: no price field, no order read, no lookup, no note, no Use', async () => {
    Q.invoice = { status: 'posted' };
    Q.clethCents = 700;
    setup();
    await loaded();
    await new Promise((r) => setTimeout(r, 450));
    expect(screen.queryByRole('textbox', { name: 'Unit price for Clethodim 2EC' })).toBeNull();
    // Only the page's own order reads (breadcrumb): the quote check reads orders by .in(), and makes none here.
    expect(mockFrom.mock.calls.filter(([t]) => t === 'order_items')).toHaveLength(0);
    expect(Q.lookup).not.toHaveBeenCalled();
    expect(screen.queryByText(/Quoted \$/)).toBeNull();
    expect(screen.queryByRole('button', { name: /^Use the quoted/ })).toBeNull();
  });

  it('O1: a draft line saved earlier off its order price (Why box not shown) is not looked up', async () => {
    Q.clethCents = 700;
    setup();
    await loaded();
    await new Promise((r) => setTimeout(r, 450));
    expect(screen.getByRole('textbox', { name: 'Unit price for Clethodim 2EC' })).toBeInTheDocument();
    expect(mockFrom.mock.calls.filter(([t]) => t === 'order_items')).toHaveLength(0);
    expect(Q.lookup).not.toHaveBeenCalled();
  });

  it('a booking-draw line is never looked up', async () => {
    Q.order = { booking_draw: true, customer_id: 'cust-zz' };
    setup();
    await loaded();
    typePrice('Clethodim 2EC', '7.00');
    await screen.findByRole('textbox', { name: 'Why $7.00, not the ordered $7.25?' }, { timeout: 3000 });
    await noLookup();
  });

  it('Office: no lookup, no note, today\'s wording', async () => {
    authRole.value = 'office';
    setup();
    await loaded();
    typePrice('Atrazine 4L', '5.20');
    const why = await screen.findByRole('textbox', { name: 'Why $5.20, not the booked $5.45?' }, { timeout: 3000 });
    expect(why).toHaveAccessibleDescription('Logged with your name and both prices.');
    await noLookup();
  });
});
