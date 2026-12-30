/**
 * Orders.pickListShortage.test.tsx — CRX draw-down tier split, P2.
 *
 * Draw-down splits a booking across price tiers, so one product can occupy
 * SEVERAL lines on the same order. The pick list used to flag a shortage by
 * comparing each line on its own against the product's whole net-free stock,
 * so two half-sized tier lines both looked covered while together they
 * exceeded what was on hand — the warning went quiet on exactly the orders the
 * tier split creates.
 *
 * This drives the real page: it clicks Print Pick Lists and inspects the
 * PickListData the page hands the PDF writer. Mutating
 * src/lib/inventoryShortage.ts back to per-line comparison turns the first
 * case red.
 */
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { buildPaginatedQueryChain as buildChain } from '../test-utils/supabaseChain';
import { MemoryRouter } from 'react-router-dom';
import type { PickListData } from '../lib/orderPickListPdf';

const { mockFrom, mockRpc, mockToast, mockDownloadPickList, mockDownloadSummaries, selectedOrder, tables } = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  mockToast: vi.fn(),
  mockDownloadPickList: vi.fn(),
  mockDownloadSummaries: vi.fn(),
  selectedOrder: {
    id: 'order-1',
    order_number: 'ORD-TIER-1',
    order_name: null,
    order_date: '2026-08-17',
    customer_id: 'customer-1',
    status: 'confirmed',
    notes: null,
    program_notes: null,
  },
  tables: { data: {} as Record<string, unknown[]>, failing: new Set<string>() },
}));

vi.mock('../lib/db', () => ({
  supabase: { from: mockFrom, rpc: mockRpc },
  checkMutationResult: vi.fn(),
  assertRpcResult: (data: unknown, name: string) => {
    if (data === null || data === undefined) throw new Error(`${name} returned no data`);
    return data;
  },
  sanitizeError: (error: unknown) => (error instanceof Error ? error.message : 'Request failed'),
}));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ role: 'admin', deniedPages: [] }),
}));

vi.mock('../components/ui/Toast', () => ({
  useToast: () => ({ toast: mockToast }),
}));

vi.mock('../hooks/useRowSelection', () => ({
  useRowSelection: () => ({
    selected: new Set(['order-1']),
    toggleSelect: vi.fn(),
    toggleAll: vi.fn(),
    clearSelection: vi.fn(),
    selectedCount: 1,
    selectedRows: [selectedOrder],
    allSelected: true,
  }),
  createCheckboxColumn: () => ({ key: 'select', header: '' }),
}));

vi.mock('../components/ui/PageHeader', () => ({
  default: ({ actions }: { actions?: ReactNode }) => <div>{actions}</div>,
}));
vi.mock('../components/ui/DataTable', () => ({ default: () => <div>orders table</div> }));
vi.mock('../components/ui/BulkDeleteConfirmModal', () => ({ default: () => null }));
vi.mock('../components/orders/BulkOrderImport', () => ({ default: () => null }));
vi.mock('../components/customers/CustomerDrawer', () => ({ default: () => null }));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../lib/orderPickListPdf', () => ({
  downloadBatchPickListPdf: mockDownloadPickList,
}));
vi.mock('../lib/orderSummaryPdf', () => ({
  downloadBatchOrderSummaryPdf: mockDownloadSummaries,
}));

import Orders from './Orders';

/** One product, two tier lines — exactly what draw-down produces. */
function tierSplitLines() {
  return [
    {
      order_id: 'order-1',
      product_id: 'product-1',
      product_name: 'Tier Split Concentrate',
      unit_size: 'gal',
      total_units_needed: 6,
      quantity_delivered: 0,
      quantity_remaining: 6,
      price_per_unit: 10,
    },
    {
      order_id: 'order-1',
      product_id: 'product-1',
      product_name: 'Tier Split Concentrate',
      unit_size: 'gal',
      total_units_needed: 6,
      quantity_delivered: 0,
      quantity_remaining: 6,
      price_per_unit: 8,
    },
  ];
}

function serveTables() {
  mockFrom.mockImplementation((table: string) => {
    const rows = tables.data[table] ?? [];
    const chain = buildChain({ data: rows, error: null });
    // The page reads every row page by page; serve each .range() as a slice so
    // the read ends on an empty page however many times the table is asked.
    chain.range = vi.fn((from: number, to: number) => Promise.resolve(tables.failing.has(table)
      ? { data: null, error: new Error(`${table} read failed`) }
      : { data: rows.slice(from, to + 1), error: null }));
    // A single-row read (the Order printing setting): the first row or none.
    chain.maybeSingle = vi.fn(() => Promise.resolve({ data: rows[0] ?? null, error: null }));
    return chain;
  });

  // The list itself is one page from get_orders_keyset_page holding the selected order.
  mockRpc.mockResolvedValue({ data: { rows: [selectedOrder], total_count: 1, total_price_cents: 0, next_cursor: null }, error: null });

  render(<MemoryRouter><Orders /></MemoryRouter>);
}

async function printPickList(): Promise<PickListData[]> {
  serveTables();
  fireEvent.click(await screen.findByRole('button', { name: /Print Pick Lists/i }));

  await waitFor(() => expect(mockDownloadPickList).toHaveBeenCalled());
  return mockDownloadPickList.mock.calls[0][0] as PickListData[];
}

describe('Orders pick list — shortage across tier-split lines', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tables.failing.clear();
    tables.data = {
      // The click-time status read (Sol r1 re-review B1): the order still holds its reservation.
      orders: [{ id: 'order-1', status: 'confirmed', deleted_at: null }],
      order_items: tierSplitLines(),
      customers: [{
        id: 'customer-1', farm_name: 'Tier Farm',
        contact_name: null, phone: null, billing_address: null,
      }],
      customer_addresses: [],
      inventory: [],
      invoices: [],
      deliveries: [],
    };
  });

  it('flags a shortage when two tier lines of one product together exceed stock', async () => {
    // 10 net free; neither 6-unit line exceeds it alone, but 12 together do.
    tables.data.inventory = [
      { product_id: 'product-1', quantity_available: 10, quantity_prebooked: 0 },
    ];

    const [pickList] = await printPickList();

    expect(pickList.items).toHaveLength(2);
    expect(pickList.items.map((i) => i.has_shortage)).toEqual([true, true]);
    // The PDF groups its shortage warning by product id (F15 review).
    expect(pickList.items.map((i) => i.product_id)).toEqual(['product-1', 'product-1']);
  });

  it('stays quiet when the same two lines are genuinely covered', async () => {
    tables.data.inventory = [
      { product_id: 'product-1', quantity_available: 20, quantity_prebooked: 0 },
    ];

    const [pickList] = await printPickList();

    expect(pickList.items.map((i) => i.has_shortage)).toEqual([false, false]);
  });

  it("F15: this order's own prebooked quantity is not subtracted twice", async () => {
    // No stock; prebooked holds only this order's 12 -> Available 0, short 12 (not -12 and 24).
    tables.data.inventory = [
      { product_id: 'product-1', quantity_available: 0, quantity_prebooked: 12 },
    ];
    const [pickList] = await printPickList();
    expect(pickList.items.map((i) => i.inventory_available)).toEqual([0, 0]);
    expect(pickList.items.map((i) => i.has_shortage)).toEqual([true, true]);
    expect(pickList.items.map((i) => i.quantity_short)).toEqual([12, 12]);
  });

  it('F15: stock that covers this order is not flagged because of its own prebook', async () => {
    // 15 on hand, all 12 prebooked are this order's: 15 free covers 12.
    tables.data.inventory = [
      { product_id: 'product-1', quantity_available: 15, quantity_prebooked: 12 },
    ];
    const [pickList] = await printPickList();
    expect(pickList.items.map((i) => i.inventory_available)).toEqual([15, 15]);
    expect(pickList.items.map((i) => i.has_shortage)).toEqual([false, false]);
  });

  it('Sol r1: a cancelled order holds no reservation, so stock reserved for another order is not its own', async () => {
    // Quick Delivery cancelled after the list loaded: the row still says confirmed, the click-time read says cancelled.
    expect(selectedOrder.status).toBe('confirmed');
    tables.data.orders = [{ id: 'order-1', status: 'cancelled', deleted_at: null }];
    tables.data.inventory = [
      { product_id: 'product-1', quantity_available: 12, quantity_prebooked: 12 },
    ];
    const [pickList] = await printPickList();
    expect(pickList.items.map((i) => i.inventory_available)).toEqual([0, 0]);
    expect(pickList.items.map((i) => i.quantity_short)).toEqual([12, 12]);
  });

  it('Sol r1 re-review: a deleted order holds no reservation either', async () => {
    tables.data.orders = [{ id: 'order-1', status: 'confirmed', deleted_at: '2026-12-24T00:00:00Z' }];
    tables.data.inventory = [
      { product_id: 'product-1', quantity_available: 12, quantity_prebooked: 12 },
    ];
    const [pickList] = await printPickList();
    expect(pickList.items.map((i) => i.inventory_available)).toEqual([0, 0]);
  });

  it('Sol r1 re-review: a failed status read refuses the print instead of using the list row', async () => {
    tables.failing.add('orders');
    tables.data.inventory = [
      { product_id: 'product-1', quantity_available: 12, quantity_prebooked: 12 },
    ];
    serveTables();
    fireEvent.click(await screen.findByRole('button', { name: /Print Pick Lists/i }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'orders read failed'));
    expect(mockDownloadPickList).not.toHaveBeenCalled();
  });

  it('still counts prebooked stock against the combined need', async () => {
    // 20 on hand; prebooked 21 = 9 for other orders + this order's own 12 (F15) -> 11 free against 12.
    tables.data.inventory = [
      { product_id: 'product-1', quantity_available: 20, quantity_prebooked: 21 },
    ];

    const [pickList] = await printPickList();

    expect(pickList.items.map((i) => i.has_shortage)).toEqual([true, true]);
  });
});

describe('Orders bulk prints follow the Order printing setting (T1.5)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tables.failing.clear();
    tables.data = {
      // The click-time status read (Sol r1 re-review B1): the order still holds its reservation.
      orders: [{ id: 'order-1', status: 'confirmed', deleted_at: null }],
      order_items: tierSplitLines(),
      customers: [{ id: 'customer-1', farm_name: 'ZZ Test Farms (fake)', contact_name: null, phone: null, billing_address: null }],
      customer_addresses: [],
      inventory: [],
      invoices: [],
      deliveries: [],
      products: [{ id: 'product-1', manufacturer: 'Albaugh' }],
    };
  });

  it.each([
    ['missing (default on)', [], true],
    ["'false'", [{ setting_value: 'false' }], false],
  ])('pick lists: %s', async (_label, setting, on) => {
    tables.data.app_settings = setting;
    await printPickList();
    expect(mockDownloadPickList.mock.calls[0][1]).toEqual({ showManufacturer: on });
    const [pickList] = mockDownloadPickList.mock.calls[0][0] as PickListData[];
    if (on) expect(pickList.items.map((i) => i.manufacturer)).toEqual(['Albaugh', 'Albaugh']);
    // Off never reads products.manufacturer, so a failed lookup can't block it (Luna r1 MED).
    if (!on) expect(mockFrom).not.toHaveBeenCalledWith('products');
    else expect(mockFrom).toHaveBeenCalledWith('products');
  });

  it.each([
    ['missing (default on)', [], true],
    ["'false'", [{ setting_value: 'false' }], false],
  ])('summaries: %s', async (_label, setting, on) => {
    tables.data.app_settings = setting;
    serveTables();
    fireEvent.click(await screen.findByRole('button', { name: /Print Summaries/i }));
    await waitFor(() => expect(mockDownloadSummaries).toHaveBeenCalled());
    expect(mockDownloadSummaries.mock.calls[0][1]).toEqual({ showManufacturer: on });
    const [summary] = mockDownloadSummaries.mock.calls[0][0] as { items: { manufacturer?: string | null }[] }[];
    if (on) expect(summary.items.map((i) => i.manufacturer)).toEqual(['Albaugh', 'Albaugh']);
    // Off never reads products.manufacturer, so a failed lookup can't block it (Luna r1 MED).
    if (!on) expect(mockFrom).not.toHaveBeenCalledWith('products');
    else expect(mockFrom).toHaveBeenCalledWith('products');
  });

  it('a failed setting read prints with the column and warns', async () => {
    serveTables();
    const served = mockFrom.getMockImplementation()!;
    mockFrom.mockImplementation((table: string) => {
      const chain = served(table);
      if (table === 'app_settings') chain.maybeSingle = vi.fn(() => Promise.resolve({ data: null, error: { message: 'offline' } }));
      return chain;
    });
    fireEvent.click(await screen.findByRole('button', { name: /Print Pick Lists/i }));
    await waitFor(() => expect(mockDownloadPickList).toHaveBeenCalled());
    expect(mockDownloadPickList.mock.calls[0][1]).toEqual({ showManufacturer: true });
    expect(mockToast).toHaveBeenCalledWith('warning', "Couldn't read the order printing setting. Printing with Manufacturer on.");
  });
});
