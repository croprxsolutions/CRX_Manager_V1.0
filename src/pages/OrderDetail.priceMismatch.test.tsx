// T1.4 on order edit: the quote-price note and "Use $X" on a line while editing. Advisory only: nothing asked, nothing
// saved, the save unchanged. Fake data only.
import { cantTell } from '../test-utils/priceMismatchSample';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';

const H = vi.hoisted(() => ({ role: 'sales_rep', lookup: vi.fn() }));
vi.mock('../lib/quotePriceScreens', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchQuotePriceForLine: H.lookup,
}));

const { mockFrom, mockRpc, mockToast, mockNavigate } = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  mockToast: vi.fn(),
  mockNavigate: vi.fn(),
}));

function buildChain(result: { data: unknown; error: unknown }): Record<string, unknown> {
  const self: Record<string, unknown> = {};
  const method = () => self;
  for (const m of ['select', 'insert', 'update', 'upsert', 'delete', 'eq', 'neq', 'gt', 'gte', 'lt', 'lte',
    'like', 'ilike', 'is', 'in', 'contains', 'containedBy', 'range', 'filter', 'not', 'or', 'and', 'match',
    'order', 'limit', 'offset', 'single', 'maybeSingle', 'csv', 'rollback', 'returns', 'textSearch',
    'overlaps', 'abortSignal']) self[m] = method;
  const promise = Promise.resolve(result);
  self.then = promise.then.bind(promise);
  self.catch = promise.catch.bind(promise);
  self.finally = promise.finally.bind(promise);
  return self;
}

vi.mock('../lib/db', () => ({
  supabase: { from: (table: string) => mockFrom(table === 'invoices_postable' ? 'invoices' : table), rpc: mockRpc },
  supabaseUntyped: { from: (table: string) => mockFrom(table), rpc: mockRpc },
  checkMutationResult: vi.fn(),
  assertRpcResult: vi.fn((d) => d),
  describePostInvoiceBlock: vi.fn(() => null),
  sanitizeError: vi.fn((e: unknown) => (e as Error)?.message || 'Error'),
}));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: 'user-1', role: H.role, full_name: 'Casey (test)' }, role: H.role }),
}));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return { ...actual, useNavigate: () => mockNavigate };
});
vi.mock('../hooks/useIdempotencyKey', () => ({
  useIdempotencyKey: () => ({ getKey: () => 'test-idem-key', resetKey: vi.fn(), getKeyFor: () => 'test-idem-key', resetKeyFor: vi.fn() }),
}));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));
vi.mock('../lib/emailService', () => ({ sendEmail: vi.fn(), buildEmailHtml: vi.fn(() => '<p>test</p>') }));
vi.mock('../lib/dateUtils', () => ({ parseLocalDate: vi.fn((d: string) => new Date(d)) }));
vi.mock('../components/team/QuickTaskModal', () => ({ default: () => null }));
vi.mock('../components/team/RelatedNotes', () => ({ default: () => null }));

import OrderDetail from './OrderDetail';

const orderData = {
  row_version: 1, id: 'ord-2210', order_number: 'ORD-2210', status: 'confirmed', customer_id: 'cust-1', booking_draw: false,
  order_date: '2026-12-23', total_price: 2145, order_name: null, notes: '', created_at: '2026-12-23T00:00:00Z', salesman_id: 'user-1',
};
const meso = {
  id: 'line-meso', order_id: 'ord-2210', product_id: 'prod-meso', product_name: 'Mesotrione 4SC', vendor: 'BASF', unit_size: 'gal',
  price_per_unit: 48, total_units_needed: 20, quantity_delivered: 0, quantity_remaining: 20, quote_item_id: null, section_name: null,
  total_price: 960,
};
const QUOTE = { quote_id: 'q2', quote_number: 'Q-1077', quote_item_id: 'qi2', price_cents: 4590, unit_size: 'gal', comparable: true, not_comparable_reason: null };
const savedReceipt = { order_id: 'ord-2210', row_version: 2, success: true };
const saveCalls = () => mockRpc.mock.calls.filter(([name]) => name === 'update_order_items');

function setUp(order: Record<string, unknown> = orderData, lines: unknown[] = [meso]) {
  mockFrom.mockImplementation((table: string) => buildChain(
    table === 'orders' ? { data: order, error: null } : table === 'order_items' ? { data: lines, error: null } : { data: [], error: null }));
  render(
    <MemoryRouter initialEntries={['/orders/ord-2210']}>
      <Link to="/orders/ord-2211">Another order</Link>
      <Routes><Route path="/orders/:id" element={<OrderDetail />} /></Routes>
    </MemoryRouter>,
  );
}

async function edit() {
  fireEvent.click(await screen.findByRole('button', { name: 'Edit order' }, { timeout: 3000 }));
  await screen.findByRole('button', { name: 'Save changes' }, { timeout: 3000 });
}
const priceBox = (name: string) => screen.getByRole('spinbutton', { name: `Price for ${name}` });
const pageSave = () => screen.getAllByRole('button', { name: 'Save changes' })[0];

describe('OrderDetail price mismatch while editing (T1.4)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    H.role = 'sales_rep';
    H.lookup.mockResolvedValue(QUOTE);
    mockRpc.mockImplementation((name: string) => Promise.resolve(name === 'update_order_items'
      ? { data: savedReceipt, error: null } : { data: name === 'get_admin_cost_fields' ? {} : null, error: null }));
  });

  it('no lookup while only reading the order', async () => {
    setUp();
    await screen.findByRole('button', { name: 'Edit order' }, { timeout: 3000 });
    await new Promise((r) => setTimeout(r, 400));
    expect(H.lookup).not.toHaveBeenCalled();
  });

  it('an edited line over the quote shows the note, with its own quote line, and Use sets the price', async () => {
    setUp();
    await edit();
    expect(await screen.findByText('Quoted $45.90 on Q-1077; this line $48.00', undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.getByRole('status', { name: '' })).toHaveTextContent('(+$2.10/gal)');
    expect(H.lookup).toHaveBeenCalledWith('cust-1', { productId: 'prod-meso', unitSize: 'gal', quoteItemId: null });
    fireEvent.click(screen.getByRole('button', { name: 'Use the quoted $45.90 for Mesotrione 4SC' }));
    await waitFor(() => expect(priceBox('Mesotrione 4SC')).toHaveValue(45.9), { timeout: 3000 });
    expect(screen.queryByText(/Quoted \$45\.90/)).toBeNull();
    // Use asked the lookup again before it applied the price (R74).
    expect(H.lookup).toHaveBeenCalledTimes(2);
  });

  it('R74 (outside review): Quoted $12, cancel, the quote lowered to $10, reopen: the old $12 is never offered or applied', async () => {
    H.lookup.mockResolvedValue({ ...QUOTE, price_cents: 1200 });
    setUp(orderData, [{ ...meso, price_per_unit: 15 }]);
    await edit();
    await screen.findByText('Quoted $12.00 on Q-1077; this line $15.00', undefined, { timeout: 3000 });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    H.lookup.mockResolvedValue({ ...QUOTE, price_cents: 1000 });
    await edit();
    expect(screen.queryByText(/Quoted \$12\.00/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Use the quoted \$12\.00/ })).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Use the quoted $10.00 for Mesotrione 4SC' }, { timeout: 3000 }));
    await waitFor(() => expect(priceBox('Mesotrione 4SC')).toHaveValue(10), { timeout: 3000 });
  });

  it('the quote changed since the note was drawn: Use applies nothing, says so and shows the new note', async () => {
    setUp();
    await edit();
    await screen.findByText('Quoted $45.90 on Q-1077; this line $48.00', undefined, { timeout: 3000 });
    H.lookup.mockResolvedValue({ ...QUOTE, price_cents: 4000 });
    fireEvent.click(screen.getByRole('button', { name: 'Use the quoted $45.90 for Mesotrione 4SC' }));
    expect(await screen.findByRole('alert', {}, { timeout: 3000 })).toHaveTextContent('The quote changed. Check the new price.');
    expect(priceBox('Mesotrione 4SC')).toHaveValue(48);
    expect(screen.getByText('Quoted $40.00 on Q-1077; this line $48.00')).toBeInTheDocument();
  });

  it('the fresh lookup fails: Use applies nothing and says so', async () => {
    setUp();
    await edit();
    await screen.findByText('Quoted $45.90 on Q-1077; this line $48.00', undefined, { timeout: 3000 });
    H.lookup.mockRejectedValue(new Error('network'));
    fireEvent.click(screen.getByRole('button', { name: 'Use the quoted $45.90 for Mesotrione 4SC' }));
    expect(await screen.findByRole('alert', {}, { timeout: 3000 })).toHaveTextContent("Couldn't check the quote. Try again.");
    expect(priceBox('Mesotrione 4SC')).toHaveValue(48);
  });

  it('a failed first lookup is asked again when Edit order is opened again', async () => {
    H.lookup.mockRejectedValueOnce(new Error('network'));
    setUp();
    await edit();
    await waitFor(() => expect(H.lookup).toHaveBeenCalledTimes(1), { timeout: 3000 });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await edit();
    expect(await screen.findByText('Quoted $45.90 on Q-1077; this line $48.00', undefined, { timeout: 3000 })).toBeInTheDocument();
  });

  it('a confirmed rush order: the pricing-pending line gets no note and no Use (Finalize Pricing prices it); the priced line does', async () => {
    const pending = { ...meso, id: 'line-atz', product_id: 'prod-atz', product_name: 'Atrazine 4L', price_per_unit: 0, pricing_pending: true, suggested_price: 5 };
    setUp(orderData, [meso, pending]);
    await edit();
    await screen.findByText('Quoted $45.90 on Q-1077; this line $48.00', undefined, { timeout: 3000 });
    await new Promise((r) => setTimeout(r, 400));
    expect(H.lookup).not.toHaveBeenCalledWith('cust-1', expect.objectContaining({ productId: 'prod-atz' }));
    expect(screen.queryByRole('button', { name: /^Use the quoted .* for Atrazine 4L/ })).toBeNull();
    expect(screen.getAllByText(/^Quoted \$/)).toHaveLength(1);
  });

  it.each([999999998, 999999999, 1000000000])('Use sets exactly %i cents on the line and saves it', async (cents) => {
    H.lookup.mockResolvedValue({ ...QUOTE, price_cents: cents });
    setUp();
    await edit();
    fireEvent.click(await screen.findByRole('button', { name: /^Use the quoted/ }, { timeout: 3000 }));
    await waitFor(() => expect(priceBox('Mesotrione 4SC')).toHaveValue(cents / 100), { timeout: 3000 });
    fireEvent.click(pageSave());
    await waitFor(() => expect(saveCalls()).toHaveLength(1), { timeout: 3000 });
    const sent = (saveCalls()[0][1] as { p_items: { price_per_unit: number }[] }).p_items[0].price_per_unit;
    expect(Math.round(sent * 100)).toBe(cents);
    expect(String(sent)).toBe((cents / 100).toFixed(2).replace(/\.?0+$/, ''));
  });

  it('an edited line off the quote: the reason is asked for that line only, then saved with its price; Use is off while the save runs', async () => {
    let finish: (v: unknown) => void = () => {};
    mockRpc.mockImplementation((name: string) => (name === 'update_order_items'
      ? new Promise((r) => { finish = r; }) : Promise.resolve({ data: name === 'set_price_mismatch_reasons' ? 1 : null, error: null })));
    setUp();
    await edit();
    await screen.findByText('Quoted $45.90 on Q-1077; this line $48.00', undefined, { timeout: 3000 });
    fireEvent.change(priceBox('Mesotrione 4SC'), { target: { value: '48.5' } });
    await screen.findByText('Quoted $45.90 on Q-1077; this line $48.50', undefined, { timeout: 3000 });
    fireEvent.click(pageSave());
    const box = await screen.findByRole('textbox', { name: /^Reason for/ }, { timeout: 3000 });
    expect(box).toHaveAccessibleName('Reason for Mesotrione 4SC price');
    expect(saveCalls()).toHaveLength(0);
    fireEvent.change(box, { target: { value: 'Price rise' } });
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(saveCalls()).toHaveLength(1), { timeout: 3000 });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Use the quoted $45.90 for Mesotrione 4SC' })).toBeDisabled();
    expect(saveCalls()[0][1]).toMatchObject({ p_items: [expect.objectContaining({ id: 'line-meso', price_per_unit: 48.5 })] });
    await act(async () => { finish({ data: savedReceipt, error: null }); });
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Order updated'), { timeout: 3000 });
    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('set_price_mismatch_reasons', expect.objectContaining({
      p_entries: [{ line_id: 'line-meso', reason: 'Price rise', charged_cents: 4850, quoted_cents: 4590, order_version: savedReceipt.row_version }] })), { timeout: 3000 });
    expect(mockToast).not.toHaveBeenCalledWith('warning', expect.anything());
  });

  /** Price changed to $48.50 with a reason; the order save waits for `finish`. The database keeps `kept` reasons. */
  async function saveWithReason(kept: number) {
    let finish: (v: unknown) => void = () => {};
    mockRpc.mockImplementation((name: string) => (name === 'update_order_items'
      ? new Promise((r) => { finish = r; }) : Promise.resolve({ data: name === 'set_price_mismatch_reasons' ? kept : null, error: null })));
    setUp();
    await edit();
    await screen.findByText('Quoted $45.90 on Q-1077; this line $48.00', undefined, { timeout: 3000 });
    fireEvent.change(priceBox('Mesotrione 4SC'), { target: { value: '48.5' } });
    await screen.findByText('Quoted $45.90 on Q-1077; this line $48.50', undefined, { timeout: 3000 });
    fireEvent.click(pageSave());
    fireEvent.change(await screen.findByRole('textbox', { name: /^Reason for/ }, { timeout: 3000 }), { target: { value: 'Price rise' } });
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(saveCalls()).toHaveLength(1), { timeout: 3000 });
    return finish;
  }

  it.each([
    ['the order\'s rep is someone else', 'sales_rep', 'user-2', false],
    ['an order without a rep', 'sales_rep', null, false],
    ['an admin', 'admin', 'user-2', true],
  ])('only an admin or the order\'s own rep is asked for a reason: %s', async (_label, role, salesman, asked) => {
    H.role = role;
    setUp({ ...orderData, salesman_id: salesman });
    await edit();
    await screen.findByText('Quoted $45.90 on Q-1077; this line $48.00', undefined, { timeout: 3000 });
    fireEvent.change(priceBox('Mesotrione 4SC'), { target: { value: '48.5' } });
    // The note itself stays for everyone who edits.
    await screen.findByText('Quoted $45.90 on Q-1077; this line $48.50', undefined, { timeout: 3000 });
    fireEvent.click(pageSave());
    if (asked) {
      expect(await screen.findByRole('textbox', { name: /^Reason for/ }, { timeout: 3000 })).toBeInTheDocument();
      expect(saveCalls()).toHaveLength(0);
      return;
    }
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Order updated'), { timeout: 3000 });
    expect(saveCalls()).toHaveLength(1);
    expect(screen.queryByRole('textbox', { name: /^Reason for/ })).toBeNull();
    expect(mockRpc.mock.calls.some(([name]) => name === 'set_price_mismatch_reasons')).toBe(false);
    expect(mockToast).not.toHaveBeenCalledWith('warning', expect.anything());
  });

  it('a reason typed for a refused save never goes with a later save that asks for none', async () => {
    const finish = await saveWithReason(0);
    await act(async () => { finish({ data: null, error: { message: 'refused' } }); });
    mockRpc.mockClear();
    mockToast.mockClear();
    mockRpc.mockImplementation((name: string) => Promise.resolve({ data: name === 'update_order_items' ? { ...savedReceipt, order_id: 'ord-2211' } : name === 'set_price_mismatch_reasons' ? 0 : null, error: null }));
    mockFrom.mockImplementation((table: string) => buildChain(table === 'orders' ? { data: { ...orderData, id: 'ord-2211', order_number: 'ORD-2211', salesman_id: 'user-2' }, error: null }
      : table === 'order_items' ? { data: [{ ...meso, id: 'line-2211', order_id: 'ord-2211' }], error: null } : { data: [], error: null }));
    fireEvent.click(screen.getByRole('link', { name: 'Another order' }));
    expect((await screen.findAllByText(/ORD-2211/, undefined, { timeout: 3000 })).length).toBeGreaterThan(0);
    await edit();
    fireEvent.click(pageSave());
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Order updated'), { timeout: 3000 });
    await new Promise((r) => setTimeout(r, 50));
    expect(mockRpc.mock.calls.filter(([name]) => name === 'set_price_mismatch_reasons')).toEqual([]);
    expect(mockToast).not.toHaveBeenCalledWith('warning', expect.anything());
  });

  it('a reason the database did not keep: the order is saved and the screen says the reason is not', async () => {
    const finish = await saveWithReason(0);
    await act(async () => { finish({ data: savedReceipt, error: null }); });
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('warning', "Order saved. The price reasons didn't save."), { timeout: 3000 });
    expect(mockToast).toHaveBeenCalledWith('success', 'Order updated');
  });

  it('another order opened while the save runs: the saved order still gets its reason; a refused save sends none', async () => {
    const reasonCalls = () => mockRpc.mock.calls.filter(([name]) => name === 'set_price_mismatch_reasons');
    let finish = await saveWithReason(1);
    fireEvent.click(screen.getByRole('link', { name: 'Another order' }));
    await act(async () => { finish({ data: savedReceipt, error: null }); });
    await waitFor(() => expect(reasonCalls()).toHaveLength(1), { timeout: 3000 });
    expect(reasonCalls()[0][1]).toMatchObject({ p_entries: [{ line_id: 'line-meso', reason: 'Price rise', charged_cents: 4850, quoted_cents: 4590, order_version: savedReceipt.row_version }] });
    cleanup();
    mockRpc.mockClear();
    finish = await saveWithReason(1);
    fireEvent.click(screen.getByRole('link', { name: 'Another order' }));
    await act(async () => { finish({ data: null, error: { message: 'refused' } }); });
    await new Promise((r) => setTimeout(r, 50));
    expect(reasonCalls()).toHaveLength(0);
  });

  it('another order opened while the prompt is up (browser Back): the prompt closes and nothing is saved', async () => {
    setUp();
    await edit();
    await screen.findByText('Quoted $45.90 on Q-1077; this line $48.00', undefined, { timeout: 3000 });
    fireEvent.change(priceBox('Mesotrione 4SC'), { target: { value: '48.5' } });
    await screen.findByText('Quoted $45.90 on Q-1077; this line $48.50', undefined, { timeout: 3000 });
    fireEvent.click(pageSave());
    await screen.findByRole('alertdialog', undefined, { timeout: 3000 });
    fireEvent.click(screen.getByText('Another order'));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull(), { timeout: 3000 });
    expect(saveCalls()).toHaveLength(0);
  });

  it('Use answers while the reason window is open: the window closes, nothing is saved, and the next Save saves the quoted price', async () => {
    setUp();
    await edit();
    await screen.findByText('Quoted $45.90 on Q-1077; this line $48.00', undefined, { timeout: 3000 });
    fireEvent.change(priceBox('Mesotrione 4SC'), { target: { value: '48.5' } });
    await screen.findByText('Quoted $45.90 on Q-1077; this line $48.50', undefined, { timeout: 3000 });
    let answer: (v: unknown) => void = () => {};
    H.lookup.mockImplementation(() => new Promise((r) => { answer = r; }));
    fireEvent.click(screen.getByRole('button', { name: 'Use the quoted $45.90 for Mesotrione 4SC' }));
    fireEvent.click(pageSave());
    await screen.findByRole('alertdialog', undefined, { timeout: 3000 });
    await act(async () => { answer(QUOTE); });
    await waitFor(() => expect(priceBox('Mesotrione 4SC')).toHaveValue(45.9), { timeout: 3000 });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(saveCalls()).toHaveLength(0);
    fireEvent.click(pageSave());
    await waitFor(() => expect(saveCalls()).toHaveLength(1), { timeout: 3000 });
    expect(saveCalls()[0][1]).toMatchObject({ p_items: [expect.objectContaining({ id: 'line-meso', price_per_unit: 45.9 })] });
  });

  it('only untouched lines off the quote: Save changes asks nothing', async () => {
    setUp();
    await edit();
    await screen.findByText('Quoted $45.90 on Q-1077; this line $48.00', undefined, { timeout: 3000 });
    fireEvent.click(pageSave());
    await waitFor(() => expect(saveCalls()).toHaveLength(1), { timeout: 3000 });
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it.each(['fulfilled', 'partially_fulfilled'])('a %s order (prices read only, lines invoiced): no Edit, no lookup, no note, no Use', async (status) => {
    setUp({ ...orderData, status });
    await screen.findAllByText('Mesotrione 4SC', undefined, { timeout: 3000 });
    await new Promise((r) => setTimeout(r, 400));
    expect(screen.queryByRole('button', { name: 'Edit order' })).toBeNull();
    expect(H.lookup).not.toHaveBeenCalled();
    expect(screen.queryByText(/Quoted \$/)).toBeNull();
    expect(screen.queryByRole('button', { name: /^Use the quoted/ })).toBeNull();
  });

  it('can\'t tell which price the customer got: the saved line\'s note shows, and Save changes asks nothing', async () => {
    H.lookup.mockResolvedValue(cantTell());
    setUp();
    await edit();
    expect(await screen.findByText("Can't tell which price the customer got", undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.getByText(/If it's different, change the price here/)).toBeInTheDocument();
    fireEvent.change(priceBox('Mesotrione 4SC'), { target: { value: '47' } });
    fireEvent.click(pageSave());
    await waitFor(() => expect(saveCalls()).toHaveLength(1), { timeout: 3000 });
  });

  it('a booking-draw order is never looked up', async () => {
    setUp({ ...orderData, booking_draw: true });
    await screen.findAllByText('Mesotrione 4SC', undefined, { timeout: 3000 });
    await new Promise((r) => setTimeout(r, 400));
    expect(H.lookup).not.toHaveBeenCalled();
    expect(screen.queryByText(/Quoted \$/)).toBeNull();
  });

  it('a line at the quote price: Save changes saves at once, as today', async () => {
    H.lookup.mockResolvedValue({ ...QUOTE, price_cents: 4800 });
    setUp();
    await edit();
    await waitFor(() => expect(H.lookup).toHaveBeenCalled(), { timeout: 3000 });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(saveCalls()).toHaveLength(1), { timeout: 3000 });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(saveCalls()[0][1]).toEqual({
      p_order_id: 'ord-2210', p_performed_by: 'user-1', p_idempotency_key: 'test-idem-key', p_expected_row_version: 1,
      p_items: [{ id: 'line-meso', product_id: 'prod-meso', product_name: 'Mesotrione 4SC', unit_size: 'gal', cost_per_unit: undefined, price_per_unit: 48, total_units_needed: 20 }],
    });
  });
});
