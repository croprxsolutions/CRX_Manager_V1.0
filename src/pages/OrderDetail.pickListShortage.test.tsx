/**
 * OrderDetail.pickListShortage.test.tsx — CRX draw-down tier split, P2.
 *
 * The single-order pick list had the same blind spot as the bulk one: a
 * tier-split booking puts one product on SEVERAL order lines, and each line was
 * compared on its own against the product's whole net-free stock, so two
 * half-sized lines both looked covered while together they exceeded what was on
 * hand.
 *
 * This drives the real page: it clicks Print Pick List and inspects the
 * PickListData the page hands the PDF writer. Reverting the per-product summing
 * in src/lib/inventoryShortage.ts turns the first case red.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { PickListData } from '../lib/orderPickListPdf';

const { mockFrom, mockRpc, mockToast, mockDownloadPickList, tables } = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(() => Promise.resolve({ data: null, error: null })),
  mockToast: vi.fn(),
  mockDownloadPickList: vi.fn(),
  tables: {
    lists: {} as Record<string, unknown[]>,
    singles: {} as Record<string, unknown>,
    failing: new Set<string>(),
  },
}));

/**
 * The page reads some tables both ways — `customers` once as a single row for
 * the header and again as a list for the field picker — so the chain has to
 * answer each shape correctly or an unrelated list read explodes mid-test.
 */
function buildChain(list: unknown[], single: unknown, failing = false): Record<string, unknown> {
  const self: Record<string, unknown> = {};
  const method = (..._args: unknown[]) => self;
  for (const m of [
    'select', 'insert', 'update', 'upsert', 'delete', 'eq', 'neq', 'gt', 'gte',
    'lt', 'lte', 'like', 'ilike', 'is', 'in', 'contains', 'containedBy', 'range',
    'filter', 'not', 'or', 'and', 'match', 'order', 'limit', 'offset',
    'csv', 'returns', 'textSearch', 'overlaps', 'abortSignal',
  ]) self[m] = method;
  const settle = (data: unknown) => {
    const promise = Promise.resolve(failing ? { data: null, error: new Error('read failed') } : { data, error: null });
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
vi.mock('../lib/orderPickListPdf', () => ({ downloadPickListPdf: mockDownloadPickList }));

import OrderDetail from './OrderDetail';

const ORDER = {
  id: 'ord-tier', order_number: 'ORD-TIER', status: 'confirmed', customer_id: 'cust-1', row_version: 1,
  order_date: '2026-08-17', total_cents: 0, total_cost: 0, total_price: 0,
  total_profit: 0, total_margin_pct: 0, order_name: null, notes: null,
  program_notes: null, created_at: '2026-08-17T00:00:00Z',
  delivery_priority: 'normal', po_number: null, quote_id: null,
};

/** One product, two tier lines — exactly what draw-down produces. */
function tierSplitLines() {
  return [
    {
      id: 'line-a', order_id: 'ord-tier', product_id: 'product-1',
      product_name: 'Tier Split Concentrate', unit_size: 'gal',
      total_units_needed: 6, quantity_delivered: 0, quantity_remaining: 6,
      price_per_unit: 10, pricing_pending: false, section_name: null,
    },
    {
      id: 'line-b', order_id: 'ord-tier', product_id: 'product-1',
      product_name: 'Tier Split Concentrate', unit_size: 'gal',
      total_units_needed: 6, quantity_delivered: 0, quantity_remaining: 6,
      price_per_unit: 8, pricing_pending: false, section_name: null,
    },
  ];
}

/** `afterLoad` changes what the database holds after the page loaded and before the click. */
async function printPickList(afterLoad?: () => void): Promise<PickListData> {
  mockFrom.mockImplementation((table: string) =>
    buildChain(
      (tables.lists[table] ?? []) as unknown[],
      tables.singles[table] ?? null,
      tables.failing.has(table),
    ));

  render(
    <MemoryRouter initialEntries={['/orders/ord-tier']}>
      <Routes><Route path="/orders/:id" element={<OrderDetail />} /></Routes>
    </MemoryRouter>,
  );

  fireEvent.click(await screen.findByRole('button', { name: 'Print' }));
  afterLoad?.();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Pick list PDF' }));
  await waitFor(() => expect(mockDownloadPickList).toHaveBeenCalled());
  return mockDownloadPickList.mock.calls[0][0] as PickListData;
}

describe('OrderDetail pick list — shortage across tier-split lines', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tables.failing.clear();
    tables.lists = { order_items: tierSplitLines(), customer_addresses: [], inventory: [] };
    tables.singles = {
      orders: ORDER,
      customers: {
        id: 'cust-1', farm_name: 'Tier Farm',
        contact_name: null, phone: null, billing_address: null,
      },
    };
  });

  it('flags a shortage when two tier lines of one product together exceed stock', async () => {
    // 10 net free; neither 6-unit line exceeds it alone, but 12 together do.
    tables.lists.inventory = [
      { product_id: 'product-1', quantity_available: 10, quantity_prebooked: 0 },
    ];

    const pickList = await printPickList();

    expect(pickList.items).toHaveLength(2);
    expect(pickList.items.map((i) => i.has_shortage)).toEqual([true, true]);
    // The PDF groups its shortage warning by product id (F15 review).
    expect(pickList.items.map((i) => i.product_id)).toEqual(['product-1', 'product-1']);
  });

  it('stays quiet when the same two lines are genuinely covered', async () => {
    tables.lists.inventory = [
      { product_id: 'product-1', quantity_available: 20, quantity_prebooked: 0 },
    ];

    const pickList = await printPickList();

    expect(pickList.items.map((i) => i.has_shortage)).toEqual([false, false]);
  });

  it("F15: this order's own prebooked quantity is not subtracted twice", async () => {
    // No stock; prebooked holds only this order's 12 -> Available 0, short 12 (not -12 and 24).
    tables.lists.inventory = [
      { product_id: 'product-1', quantity_available: 0, quantity_prebooked: 12 },
    ];
    const pickList = await printPickList();
    expect(pickList.items.map((i) => i.inventory_available)).toEqual([0, 0]);
    expect(pickList.items.map((i) => i.has_shortage)).toEqual([true, true]);
    expect(pickList.items.map((i) => i.quantity_short)).toEqual([12, 12]);
  });

  it('F15: stock that covers this order is not flagged because of its own prebook', async () => {
    // 15 on hand, all 12 prebooked are this order's: 15 free covers 12.
    tables.lists.inventory = [
      { product_id: 'product-1', quantity_available: 15, quantity_prebooked: 12 },
    ];
    const pickList = await printPickList();
    expect(pickList.items.map((i) => i.inventory_available)).toEqual([15, 15]);
    expect(pickList.items.map((i) => i.has_shortage)).toEqual([false, false]);
  });

  it('still counts prebooked stock against the combined need', async () => {
    // 20 on hand; prebooked 21 = 9 for other orders + this order's own 12 (F15) -> 11 free against 12.
    tables.lists.inventory = [
      { product_id: 'product-1', quantity_available: 20, quantity_prebooked: 21 },
    ];

    const pickList = await printPickList();

    expect(pickList.items.map((i) => i.has_shortage)).toEqual([true, true]);
  });
  it('Sol r1: a cancelled order holds no reservation, so stock reserved for another order is not its own', async () => {
    // The page loaded the order as confirmed; its Quick Delivery is cancelled before the click (re-review B1).
    tables.lists.inventory = [{ id: 'inv-1', product_id: 'product-1', quantity_available: 12, quantity_prebooked: 12 }];
    const pickList = await printPickList(() => { tables.singles.orders = { ...ORDER, status: 'cancelled', deleted_at: null }; });
    expect(pickList.items.map((i) => i.inventory_available)).toEqual([0, 0]);
    expect(pickList.items.map((i) => i.quantity_short)).toEqual([12, 12]);
  });

  it("Sol r1 re-review: the lines' remaining quantities are read at the click, with the stock", async () => {
    // 4 of line A delivered after the page loaded: 2 + 6 remain, all 8 still reserved by this order.
    tables.lists.inventory = [{ id: 'inv-1', product_id: 'product-1', quantity_available: 0, quantity_prebooked: 8 }];
    const pickList = await printPickList(() => {
      tables.lists.order_items = tierSplitLines().map((l) => (l.id === 'line-a' ? { ...l, quantity_delivered: 4, quantity_remaining: 2 } : l));
    });
    expect(pickList.items.map((i) => i.quantity_remaining)).toEqual([2, 6]);
    expect(pickList.items.map((i) => i.quantity_delivered)).toEqual([4, 0]);
    expect(pickList.items.map((i) => i.quantity_short)).toEqual([8, 8]);
  });

  it('Sol r1 re-review: a failed status read refuses the print instead of using the page state', async () => {
    tables.lists.inventory = [{ id: 'inv-1', product_id: 'product-1', quantity_available: 12, quantity_prebooked: 12 }];
    mockFrom.mockImplementation((table: string) =>
      buildChain((tables.lists[table] ?? []) as unknown[], tables.singles[table] ?? null, tables.failing.has(table)));
    render(
      <MemoryRouter initialEntries={['/orders/ord-tier']}>
        <Routes><Route path="/orders/:id" element={<OrderDetail />} /></Routes>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Print' }));
    tables.failing.add('orders');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Pick list PDF' }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'Failed to generate pick list'));
    expect(mockDownloadPickList).not.toHaveBeenCalled();
  });
});
