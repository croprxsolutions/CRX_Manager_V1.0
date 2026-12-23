/**
 * OrderDetail.printManufacturer.test.tsx — T1.5: the Print menu's one-click downloads follow the Settings
 * value for the Manufacturer column, and Print with options opens the dialog.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';

const { mockFrom, mockRpc, mockToast, mockDownloadPickList, mockDownloadSummary, tables } = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(() => Promise.resolve({ data: null, error: null })),
  mockToast: vi.fn(),
  mockDownloadPickList: vi.fn(),
  mockDownloadSummary: vi.fn(),
  tables: {
    lists: {} as Record<string, unknown[]>,
    singles: {} as Record<string, unknown>,
  },
}));

/**
 * The page reads some tables both ways — `customers` once as a single row for
 * the header and again as a list for the field picker — so the chain has to
 * answer each shape correctly or an unrelated list read explodes mid-test.
 */
function buildChain(list: unknown[], single: unknown): Record<string, unknown> {
  const self: Record<string, unknown> = {};
  const method = (..._args: unknown[]) => self;
  for (const m of [
    'select', 'insert', 'update', 'upsert', 'delete', 'eq', 'neq', 'gt', 'gte',
    'lt', 'lte', 'like', 'ilike', 'is', 'in', 'contains', 'containedBy', 'range',
    'filter', 'not', 'or', 'and', 'match', 'order', 'limit', 'offset',
    'csv', 'returns', 'textSearch', 'overlaps', 'abortSignal',
  ]) self[m] = method;
  const settle = (data: unknown) => {
    const promise = Promise.resolve({ data, error: null });
    return {
      then: promise.then.bind(promise),
      catch: promise.catch.bind(promise),
      finally: promise.finally.bind(promise),
    };
  };
  self.single = () => settle(single);
  self.maybeSingle = () => settle(single);
  // The count tells a paged read (fetchAllRows) that this one reply holds every row;
  // without it a fake that ignores `.range` is read again and again.
  const promise = Promise.resolve({ data: list, error: null, count: Array.isArray(list) ? list.length : null });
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
  hasRpcCode: vi.fn(() => false),
  RpcErrorCodes: {},
  describePostInvoiceBlock: vi.fn(() => null),
}));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: 'user-1', role: 'admin', full_name: 'Test Admin' }, role: 'admin' }),
}));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));
vi.mock('../hooks/useIdempotencyKey', () => ({
  useIdempotencyKey: () => ({ getKey: () => 'test-idem-key', resetKey: vi.fn() }),
}));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));
vi.mock('../lib/emailService', () => ({
  sendEmail: vi.fn(),
  buildEmailHtml: vi.fn(() => '<p>test</p>'),
}));
vi.mock('../components/team/QuickTaskModal', () => ({ default: () => null }));
vi.mock('../components/team/RelatedNotes', () => ({ default: () => null }));
vi.mock('../lib/orderPickListPdf', () => ({ downloadPickListPdf: mockDownloadPickList, generatePickListPdf: vi.fn() }));
vi.mock('../lib/orderSummaryPdf', () => ({ downloadOrderSummaryPdf: mockDownloadSummary, generateOrderSummaryPdf: vi.fn() }));

import OrderDetail from './OrderDetail';

const ORDER = {
  id: 'ord-1', order_number: 'ORD-2210', status: 'confirmed', customer_id: 'cust-1', row_version: 1,
  order_date: '2026-12-22', total_cents: 0, total_cost: 0, total_price: 410,
  total_profit: 0, total_margin_pct: 0, order_name: 'Spring pre-emerge', notes: null,
  program_notes: null, created_at: '2026-12-22T00:00:00Z',
  delivery_priority: 'normal', po_number: null, quote_id: null,
};
const LINES = [
  { id: 'line-1', order_id: 'ord-1', product_id: 'p-gly', product_name: 'Glyphosate 5.5', unit_size: 'gal',
    total_units_needed: 100, quantity_delivered: 0, quantity_remaining: 100, price_per_unit: 4.1, total_price: 410,
    pricing_pending: false, section_name: null },
  { id: 'line-2', order_id: 'ord-1', product_id: 'p-nis', product_name: 'NIS 90 surfactant', unit_size: 'gal',
    total_units_needed: 10, quantity_delivered: 0, quantity_remaining: 10, price_per_unit: 16, total_price: 160,
    pricing_pending: false, section_name: null },
];

function renderPage(setting: string | null, settingReadFails = false) {
  tables.lists = {
    order_items: LINES, customer_addresses: [], inventory: [],
    products: [{ id: 'p-gly', manufacturer: 'Albaugh' }, { id: 'p-nis', manufacturer: null }],
  };
  tables.singles = {
    orders: ORDER,
    customers: { id: 'cust-1', farm_name: 'ZZ Test Farms (fake)', contact_name: null, phone: null, billing_address: null },
    app_settings: setting === null ? null : { setting_value: setting },
  };
  mockFrom.mockImplementation((table: string) => {
    const chain = buildChain((tables.lists[table] ?? []) as unknown[], tables.singles[table] ?? null);
    if (table === 'app_settings' && settingReadFails) chain.maybeSingle = () => Promise.resolve({ data: null, error: { message: 'offline' } });
    return chain;
  });
  render(
    <MemoryRouter initialEntries={['/orders/ord-1']}>
      <GoToOrderB />
      <Routes><Route path="/orders/:id" element={<OrderDetail />} /></Routes>
    </MemoryRouter>,
  );
}

// Global search / history: the same OrderDetail instance moves to another order.
function GoToOrderB() {
  const navigate = useNavigate();
  return <button type="button" onClick={() => navigate('/orders/ord-2')}>Go to order B</button>;
}

async function pick(item: string) {
  fireEvent.click(await screen.findByRole('button', { name: 'Print' }));
  fireEvent.click(screen.getByRole('menuitem', { name: new RegExp(`^${item}`) }));
}

describe('OrderDetail Print menu (T1.5)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDownloadSummary.mockResolvedValue(undefined);
    mockDownloadPickList.mockResolvedValue(undefined);
  });

  it('offers the three items in order with their sub-text', async () => {
    renderPage(null);
    fireEvent.click(await screen.findByRole('button', { name: 'Print' }));
    const items = screen.getAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual([
      'Order summary PDFDownloads now',
      'Pick list PDFDownloads now',
      'Print with options…Preview, Manufacturer on or off for this print',
    ]);
  });

  it.each([
    ['missing (default on)', null, true],
    ["'true'", 'true', true],
    ["'false'", 'false', false],
  ])('Order summary PDF uses the Settings value: %s', async (_label, setting, on) => {
    renderPage(setting);
    await pick('Order summary PDF');
    await waitFor(() => expect(mockDownloadSummary).toHaveBeenCalled());
    const [data, options] = mockDownloadSummary.mock.calls[0];
    expect(options).toEqual({ showManufacturer: on });
    if (on) expect(data.items.map((i: { manufacturer?: string | null }) => i.manufacturer ?? '')).toEqual(['Albaugh', '']);
    // Off never reads products.manufacturer, so a failed lookup can't block it (Luna r1 MED).
    if (!on) expect(mockFrom).not.toHaveBeenCalledWith('products');
  });

  it.each([
    ['missing (default on)', null, true],
    ["'false'", 'false', false],
  ])('Pick list PDF uses the Settings value: %s', async (_label, setting, on) => {
    renderPage(setting);
    await pick('Pick list PDF');
    await waitFor(() => expect(mockDownloadPickList).toHaveBeenCalled());
    const [data, options] = mockDownloadPickList.mock.calls[0];
    expect(options).toEqual({ showManufacturer: on });
    if (on) expect(data.items.map((i: { manufacturer?: string | null }) => i.manufacturer ?? '')).toEqual(['Albaugh', '']);
    // Off never reads products.manufacturer, so a failed lookup can't block it (Luna r1 MED).
    if (!on) expect(mockFrom).not.toHaveBeenCalledWith('products');
  });

  it('Print with options opens the dialog at the Settings value', async () => {
    renderPage('false');
    await pick('Print with options');
    expect(await screen.findByRole('dialog', { name: 'Print ORD-2210' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Manufacturer/ })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText('ZZ Test Farms (fake) · 2 products')).toBeInTheDocument();
    expect(mockDownloadSummary).not.toHaveBeenCalled();
  });

  it("a failed setting read still prints with the column and warns once; a missing row doesn't warn", async () => {
    const WARN = "Couldn't read the order printing setting. Printed with the manufacturer column.";
    renderPage(null, true);
    await pick('Order summary PDF');
    await waitFor(() => expect(mockDownloadSummary).toHaveBeenCalled());
    expect(mockDownloadSummary.mock.calls[0][1]).toEqual({ showManufacturer: true });
    expect(mockToast.mock.calls.filter((c) => c[0] === 'warning')).toEqual([['warning', WARN]]);
  });

  it('a missing setting row prints with the column and no warning', async () => {
    renderPage(null);
    await pick('Pick list PDF');
    await waitFor(() => expect(mockDownloadPickList).toHaveBeenCalled());
    expect(mockToast.mock.calls.filter((c) => c[0] === 'warning')).toEqual([]);
  });

  // Luna r2 MED: one setting read at a time, so a late reply can never reopen the dialog at a stale value.
  it('a second Print with options click while the setting read is pending does nothing', async () => {
    renderPage('false');
    let release!: (v: unknown) => void;
    const pending = new Promise((r) => { release = r; });
    const served = mockFrom.getMockImplementation()!;
    let settingReads = 0;
    mockFrom.mockImplementation((table: string) => {
      const chain = served(table);
      if (table === 'app_settings') chain.maybeSingle = () => { settingReads += 1; return pending; };
      return chain;
    });
    await pick('Print with options');
    await pick('Print with options');
    expect(settingReads).toBe(1);
    release({ data: { setting_value: 'false' }, error: null });
    expect(await screen.findByRole('dialog', { name: 'Print ORD-2210' })).toBeInTheDocument();
    expect(settingReads).toBe(1);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });

  // Sol r1 HIGH 1: the dialog never outlives the order it was opened for.
  it('moving to another order closes the dialog; reopening downloads only the new order', async () => {
    renderPage('true');
    await pick('Print with options');
    expect(await screen.findByRole('dialog', { name: 'Print ORD-2210' })).toBeInTheDocument();
    await waitFor(() => expect(mockFrom).toHaveBeenCalledWith('products'));
    tables.singles.orders = { ...ORDER, id: 'ord-2', order_number: 'ORD-3300' };
    tables.lists.order_items = LINES.map((l) => ({ ...l, order_id: 'ord-2', product_name: `${l.product_name} B` }));
    fireEvent.click(screen.getByRole('button', { name: 'Go to order B' }));
    await screen.findAllByText(/ORD-3300/);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await pick('Print with options');
    expect(await screen.findByRole('dialog', { name: 'Print ORD-3300' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Download PDF' }));
    await waitFor(() => expect(mockDownloadSummary).toHaveBeenCalled());
    const [data] = mockDownloadSummary.mock.calls[0];
    expect(data.order_number).toBe('ORD-3300');
    expect(data.items.map((i: { product_name: string }) => i.product_name)).toEqual(['Glyphosate 5.5 B', 'NIS 90 surfactant B']);
  });

  it('Print with options opens at ON with the warning when the setting read fails', async () => {
    renderPage('false', true);
    await pick('Print with options');
    expect(await screen.findByRole('dialog', { name: 'Print ORD-2210' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Manufacturer/ })).toHaveAttribute('aria-pressed', 'true');
    expect(mockToast).toHaveBeenCalledWith('warning', "Couldn't read the order printing setting. The manufacturer column starts on.");
  });
});
