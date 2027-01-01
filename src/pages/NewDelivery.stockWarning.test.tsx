/**
 * NewDelivery.stockWarning.test.tsx: the stock warning never holds an order's own reservation against its own load,
 * and still protects what other orders are owed. Expected figures come from
 * docs/plans/2027-01-01-delivery-stock-warning-CONTRACT.md. The fake database applies the filters the page sends.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

type Row = Record<string, unknown>;
const H = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  failing: new Map<string, 'error' | 'nodata'>(),
  /** When set, a table's list reads wait for release. */
  held: new Map<string, Array<() => void>>(),
  reads: [] as string[],
  toast: { toast: vi.fn() },
  auth: { profile: { id: 'user-1', role: 'admin', full_name: 'Admin' }, role: 'admin', deniedPages: [] },
  rpc: vi.fn(),
}));

const valueAt = (row: Row, path: string): unknown => path.split('.').reduce<unknown>((value, key) => (value as Row | null)?.[key], row);

function query(table: string): Record<string, unknown> {
  let rows = H.tables[table] ?? [];
  const reply = (single: boolean) => {
    const mode = H.failing.get(table);
    if (mode) return { data: null, error: mode === 'error' ? { message: 'connection reset' } : null };
    return single ? { data: rows[0] ?? null, error: null } : { data: rows, error: null, count: rows.length };
  };
  const q: Record<string, unknown> = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'then') {
        return (resolve: (v: unknown) => unknown) => {
          H.reads.push(table);
          const answer = reply(false);
          const waiting = H.held.get(table);
          if (waiting) waiting.push(() => resolve(answer)); else resolve(answer);
        };
      }
      if (prop === 'maybeSingle' || prop === 'single') return () => Promise.resolve(reply(true));
      if (prop === 'eq') return (path: string, value: unknown) => { rows = rows.filter((r) => valueAt(r, path) === value); return q; };
      if (prop === 'is') return (path: string, value: unknown) => { rows = rows.filter((r) => (valueAt(r, path) ?? null) === value); return q; };
      if (prop === 'gt') return (path: string, value: number) => { rows = rows.filter((r) => Number(valueAt(r, path)) > value); return q; };
      if (prop === 'in') return (path: string, values: unknown[]) => { rows = rows.filter((r) => values.includes(valueAt(r, path))); return q; };
      return () => q;
    },
  });
  return q;
}

vi.mock('../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../lib/db')>('../lib/db');
  return { ...actual, supabase: { from: query, rpc: (...args: unknown[]) => Object.assign(Promise.resolve(H.rpc(...args)), { abortSignal() { return this; } }) } };
});
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn(), captureMessage: vi.fn() } }));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));
vi.mock('../lib/rupCompliance', () => ({ checkRUPCompliance: () => Promise.resolve({ compliant: true, warnings: [] }) }));
vi.mock('../hooks/useGuardrails', () => ({ useOverloadedDriverCheck: () => ({ warning: null, check: vi.fn(), dismiss: vi.fn() }) }));
vi.mock('../hooks/useUnsavedChanges', () => ({ useUnsavedChanges: () => ({ state: 'unblocked' }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => H.auth }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => H.toast }));

vi.mock('../components/orders/OrderSearchPicker', () => ({
  default: ({ onSelect }: { onSelect: (order: unknown) => void }) => (
    <button type="button" onClick={() => onSelect({ id: 'o2', order_number: 'ORD-o2', customer_id: 'c1', status: 'confirmed' })}>Pick order o2</button>
  ),
}));

import NewDelivery from './NewDelivery';
import { rememberedSaves } from '../hooks/useSafeSave';

let nextId = 0;
const id = () => `row-${nextId += 1}`;
const order = (orderId: string, status = 'confirmed', deletedAt: string | null = null): Row =>
  ({ id: orderId, order_number: `ORD-${orderId}`, status, customer_id: 'c1', deleted_at: deletedAt, customer: { farm_name: 'Test Farm' } });
/** An order line, carrying its order as the joined read returns it. */
const line = (remaining: number, { orderId = 'o1', lineId = id(), product = 'p1', name = 'Test Chem', status = 'confirmed', deletedAt = null as string | null } = {}): Row =>
  ({ id: lineId, order_id: orderId, product_id: product, product_name: name, unit_size: 'Gal', quantity_remaining: remaining, order: { status, deleted_at: deletedAt } });
const stock = (available: number | null, prebooked: number, location = 'Main Warehouse', product = 'p1'): Row =>
  ({ id: id(), product_id: product, location, quantity_available: available, quantity_prebooked: prebooked });
const openLoad = (lineId: string, quantity: number): Row =>
  ({ id: id(), order_item_id: lineId, quantity, delivery: { order_id: 'o1', status: 'scheduled' } });

beforeEach(() => {
  window.sessionStorage.clear();
  rememberedSaves.clear();
  vi.clearAllMocks();
  H.failing = new Map(); H.held = new Map(); H.reads = [];
  H.rpc.mockResolvedValue({ data: { delivery_id: 'd1', delivery_number: 'DEL-1' }, error: null });
  H.tables = { orders: [order('o1'), order('o2')], customers: [{ id: 'c1', farm_name: 'Test Farm' }], order_items: [], delivery_items: [], inventory: [] };
});
afterEach(cleanup);

const open = (orderId = 'o1') => render(<MemoryRouter initialEntries={[`/deliveries/new?order=${orderId}`]}><NewDelivery /></MemoryRouter>);
const checked = async () => {
  await screen.findAllByRole('spinbutton');
  await waitFor(() => expect(screen.queryByText('Checking stock…')).not.toBeInTheDocument());
};
const setQty = (value: string, index = 0) => fireEvent.change(screen.getAllByRole('spinbutton')[index], { target: { value } });
/** The warning lines on screen, or none. */
const warnings = () => {
  const box = screen.queryByText('Low Inventory Warning')?.parentElement;
  return box ? [...box.querySelectorAll(':scope > div p')].map((p) => p.textContent) : [];
};

describe('New Delivery stock warning', () => {
  it("does not hold the order's own 80 against its own 60: 114 on hand, no warning", async () => {
    H.tables.order_items = [line(80)];
    H.tables.inventory = [stock(114, 80)];
    open(); await checked(); setQty('60');
    expect(warnings()).toEqual([]);
  });

  it('41.5 on hand for a 45 load is short 3.5; a 40 load is covered but the whole order is short 3.5', async () => {
    H.tables.order_items = [line(45)];
    H.tables.inventory = [stock(41.5, 45)];
    open(); await checked();
    expect(warnings()).toEqual(['Test Chem: this load is short 3.5. It needs 45, with 41.5 available for this order: 41.5 on hand.']);
    setQty('40');
    expect(warnings()).toEqual(['Test Chem: this load is covered, but the whole order is short 3.5. 45 still to deliver, with 41.5 available for this order: 41.5 on hand.']);
  });

  it("still warns when another order holds the stock: 114 on hand, 50 another order's, 80 load", async () => {
    H.tables.order_items = [line(80), line(50, { orderId: 'o9' })];
    H.tables.inventory = [stock(114, 130)];
    open(); await checked();
    expect(warnings()).toEqual(['Test Chem: this load is short 16. It needs 80, with 64 available for this order: 114 on hand, 50 owed to other orders.']);
  });

  it("an old order that never reserved is not handed another order's reservation", async () => {
    H.tables.order_items = [line(50), line(50, { orderId: 'o9' })];
    H.tables.inventory = [stock(90, 50)];
    open(); await checked();
    expect(warnings()[0]).toContain('this load is short 10. It needs 50, with 40 available');
  });

  it('adds the lines of one product together, and counts this order\'s other open loads, even on a removed line', async () => {
    H.tables.order_items = [line(30, { lineId: 'a' }), line(40, { lineId: 'b' })];
    H.tables.delivery_items = [openLoad('a', 30)];
    H.tables.inventory = [stock(50, 70)];
    open(); await checked();
    const expected = "Test Chem: this order's loads together are short 20. They need 70 (40 on this load, 30 on other open loads), with 50 available for this order: 50 on hand.";
    expect(warnings()).toEqual([expected]);
    fireEvent.click(screen.getAllByRole('button', { name: /remove/i })[0]);
    expect(warnings()).toEqual([expected]);
    setQty('20');
    expect(warnings()).toEqual(['Test Chem: this load is covered, but the whole order is short 20. 70 still to deliver, with 50 available for this order: 50 on hand.']);
  });

  it('two lines that each fit but together do not are short', async () => {
    H.tables.order_items = [line(30), line(30)];
    H.tables.inventory = [stock(50, 60)];
    open(); await checked();
    expect(warnings()[0]).toContain('this load is short 10. It needs 60');
  });

  it('closed and deleted orders are owed nothing; a reservation no open order explains is still held back', async () => {
    H.tables.order_items = [line(50), line(40, { orderId: 'x', status: 'cancelled' }), line(40, { orderId: 'y', status: 'fulfilled' }), line(40, { orderId: 'z', deletedAt: '2026-04-28' })];
    H.tables.inventory = [stock(100, 50)];
    open(); await checked();
    expect(warnings()).toEqual([]);
    cleanup();
    H.tables.inventory = [stock(70, 90)];
    open(); await checked();
    expect(warnings()).toEqual(['Test Chem: this load is short 20. It needs 50, with 30 available for this order: 70 on hand, 40 more reserved without an open order.']);
  });

  it('says so when there is no stock record, and lists locations when there is more than one', async () => {
    H.tables.order_items = [line(5), line(20, { product: 'p2', name: 'Other Chem' })];
    H.tables.inventory = [stock(6, 20, 'Main Warehouse', 'p2'), stock(4, 0, 'Annex', 'p2')];
    open(); await checked();
    expect(warnings()).toEqual([
      'Test Chem: this load is short 5. It needs 5, with 0 available for this order: no inventory record.',
      'Other Chem: this load is short 10. It needs 20, with 10 available for this order: 10 on hand (Main Warehouse: 6, Annex: 4).',
    ]);
  });

  it('decimals that add up exactly are not short, and a line set to 0 gives no warning', async () => {
    H.tables.order_items = [line(0.1), line(0.2)];
    H.tables.inventory = [stock(0.3, 0.3)];
    open(); await checked();
    expect(warnings()).toEqual([]);
    H.tables.inventory = [stock(0, 0.3)];
    cleanup(); open(); await checked();
    expect(warnings()).toHaveLength(1);
    setQty('0', 0); setQty('0', 1);
    expect(warnings()).toEqual([]);
  });

  it('a very small shortage never reads as short 0', async () => {
    H.tables.order_items = [line(1.00001)];
    H.tables.inventory = [stock(1, 1.00001)];
    open(); await checked();
    expect(warnings()).toEqual(['Test Chem: this load is short 0.00001. It needs 1.00001, with 1 available for this order: 1 on hand.']);
  });

  it.each([
    ['a failed read', () => H.failing.set('inventory', 'error')],
    ['a read with no list', () => H.failing.set('inventory', 'nodata')],
    ['a stock figure that is not a number', () => { H.tables.inventory = [{ ...stock(5, 0), quantity_prebooked: 'x' }]; }],
  ])('%s says stock could not be checked, and the delivery still saves', async (_what, breakIt) => {
    H.tables.order_items = [line(45)];
    H.tables.inventory = [stock(1, 45)];
    breakIt();
    open(); await checked();
    expect(screen.getByText(/Stock could not be checked/)).toBeInTheDocument();
    expect(warnings()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Schedule Delivery' }));
    await waitFor(() => expect(H.rpc).toHaveBeenCalledWith('create_delivery_with_items', expect.anything()));
    expect(H.rpc.mock.calls[0][1].p_items).toEqual([expect.objectContaining({ quantity: 45 })]);
  });

  it('an order closed by someone else since it was opened says stock could not be checked', async () => {
    H.tables.order_items = [line(45, { status: 'cancelled' })];
    H.tables.inventory = [stock(100, 0)];
    open(); await checked();
    expect(screen.getByText(/Stock could not be checked/)).toBeInTheDocument();
  });

  it('typing does not read stock again', async () => {
    H.tables.order_items = [line(45)];
    H.tables.inventory = [stock(41.5, 45)];
    open(); await checked();
    const before = H.reads.length;
    for (const value of ['4', '40', '45']) setQty(value);
    expect(H.reads).toHaveLength(before);
  });

  it('a late answer for the order before never shows on the order now open', async () => {
    H.tables.order_items = [line(45), line(5, { orderId: 'o2', product: 'p2', name: 'Other Chem' })];
    H.tables.inventory = [stock(1, 45), stock(50, 5, 'Main Warehouse', 'p2')];
    const first: Array<() => void> = [];
    H.held.set('inventory', first);
    open();
    await waitFor(() => expect(first).toHaveLength(1));
    expect(screen.getByText('Checking stock…')).toBeInTheDocument();
    H.held.delete('inventory');
    fireEvent.click(screen.getByRole('button', { name: 'Pick order o2' }));
    await screen.findByText('Other Chem');
    await checked();
    expect(warnings()).toEqual([]);
    await act(async () => { first.forEach((release) => release()); });
    expect(warnings()).toEqual([]);
  });
});
