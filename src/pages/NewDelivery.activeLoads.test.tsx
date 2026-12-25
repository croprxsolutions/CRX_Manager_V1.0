/**
 * NewDelivery.activeLoads.test.tsx (#4020): units already on the order's other scheduled or in-progress loads are
 * not offered again. The fake database applies the filters the page sends, so a dropped or wrong filter fails here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

type Row = Record<string, unknown>;

const H = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  failing: new Map<string, 'error' | 'nodata'>(),
  toast: vi.fn(),
  rpc: vi.fn(),
}));

const valueAt = (row: Row, path: string): unknown =>
  path.split('.').reduce<unknown>((value, key) => (value as Row | null)?.[key], row);

function query(table: string): Record<string, unknown> {
  let rows = H.tables[table] ?? [];
  const reply = (single: boolean) => {
    const mode = H.failing.get(table);
    if (mode) return { data: null, error: mode === 'error' ? { message: 'connection reset' } : null };
    return single ? { data: rows[0] ?? null, error: null } : { data: rows, error: null, count: rows.length };
  };
  const q: Record<string, unknown> = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'then') return (resolve: (v: unknown) => unknown) => resolve(reply(false));
      if (prop === 'maybeSingle' || prop === 'single') return () => Promise.resolve(reply(true));
      if (prop === 'eq') return (path: string, value: unknown) => { rows = rows.filter((r) => valueAt(r, path) === value); return q; };
      if (prop === 'in') return (path: string, values: unknown[]) => { rows = rows.filter((r) => values.includes(valueAt(r, path))); return q; };
      return () => q;
    },
  });
  return q;
}

vi.mock('../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../lib/db')>('../lib/db');
  return { ...actual, supabase: { from: query, rpc: H.rpc } };
});
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn(), captureMessage: vi.fn() } }));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));
vi.mock('../lib/rupCompliance', () => ({ checkRUPCompliance: () => Promise.resolve({ compliant: true, warnings: [] }) }));
vi.mock('../hooks/useGuardrails', () => ({ useOverloadedDriverCheck: () => ({ warning: null, checkDriverLoad: vi.fn() }) }));
vi.mock('../hooks/useUnsavedChanges', () => ({ useUnsavedChanges: () => ({ state: 'unblocked' }) }));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: 'user-1', role: 'admin', full_name: 'Admin' }, role: 'admin', deniedPages: [] }),
}));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));
vi.mock('../hooks/useIdempotencyKey', () => ({ useIdempotencyKey: () => ({ getKey: () => 'idem', resetKey: vi.fn() }) }));

import NewDelivery from './NewDelivery';

const line = (id: string, name: string, remaining: number): Row =>
  ({ id, order_id: 'o1', product_id: 'p1', product_name: name, unit_size: 'Gal', quantity_remaining: remaining });
let nextId = 0;
const load = (orderItemId: string, quantity: number, status: string, orderId = 'o1'): Row =>
  ({ id: `di-${nextId += 1}`, order_item_id: orderItemId, quantity, delivery: { order_id: orderId, status, deleted_at: null } });

beforeEach(() => {
  vi.clearAllMocks();
  H.failing = new Map();
  H.rpc.mockResolvedValue({ data: { delivery_id: 'd1', delivery_number: 'DEL-1' }, error: null });
  H.tables = {
    orders: [{ id: 'o1', order_number: 'ORD-5', status: 'partially_fulfilled', customer_id: 'c1', deleted_at: null, customer: { farm_name: 'Big Farm' } }],
    customers: [{ id: 'c1', farm_name: 'Big Farm' }],
    // 10 ordered, 2 delivered.
    order_items: [line('oi-1', 'Test Chem', 8)],
    delivery_items: [],
  };
});
afterEach(cleanup);

const open = () => render(<MemoryRouter initialEntries={['/deliveries/new?order=o1']}><NewDelivery /></MemoryRouter>);
/** The row of one product line: its quantity box and its "Remaining" text. */
async function row(name: string) {
  const el = (await screen.findByText(name)).parentElement!.parentElement!;
  return { qty: within(el).getByRole('spinbutton'), text: el.textContent };
}

describe('New Delivery offers only what is not already on another open load (#4020)', () => {
  it('10 ordered, 2 delivered, 4 on another load: offers 4 and refuses to go above 4', async () => {
    H.tables.delivery_items = [load('oi-1', 4, 'scheduled')];
    open();
    const { qty, text } = await row('Test Chem');
    expect(qty).toHaveValue(4);
    expect(text).toContain('Remaining: 4 Gal (4 already on other open deliveries)');
    fireEvent.change(qty, { target: { value: '8' } });
    expect(qty).toHaveValue(4);
  });

  it('shows 0 for a fully reserved line and leaves it off the saved delivery', async () => {
    H.tables.order_items = [line('oi-1', 'Test Chem', 8), line('oi-2', 'Other Chem', 5)];
    H.tables.delivery_items = [load('oi-1', 5, 'scheduled'), load('oi-1', 3, 'in_progress')];
    open();
    expect((await row('Test Chem')).qty).toHaveValue(0);
    const save = screen.getByRole('button', { name: 'Schedule Delivery' });
    await waitFor(() => expect(save).not.toBeDisabled());
    fireEvent.click(save);
    await waitFor(() => expect(H.rpc).toHaveBeenCalledWith('create_delivery_with_items', expect.anything()));
    expect(H.rpc.mock.calls[0][1].p_items).toEqual([expect.objectContaining({ order_item_id: 'oi-2', quantity: 5 })]);
  });

  it('ignores loads that hold nothing: completed, cancelled, voided, and other orders', async () => {
    H.tables.delivery_items = [
      load('oi-1', 2, 'completed'), load('oi-1', 3, 'cancelled'), load('oi-1', 3, 'voided'), load('oi-1', 3, 'scheduled', 'o2'),
    ];
    open();
    const { qty, text } = await row('Test Chem');
    expect(qty).toHaveValue(8);
    expect(text).not.toContain('already on other open deliveries');
  });

  it('keeps two lines of one product apart: a load takes only from its own line', async () => {
    H.tables.order_items = [line('oi-1', 'Tier One', 8), line('oi-2', 'Tier Two', 6)];
    H.tables.delivery_items = [load('oi-2', 1, 'scheduled')];
    open();
    expect((await row('Tier One')).qty).toHaveValue(8);
    expect((await row('Tier Two')).qty).toHaveValue(5);
  });

  it.each(['error', 'nodata'] as const)('a %s read of the other loads blocks saving, and Retry recovers', async (mode) => {
    H.tables.delivery_items = [load('oi-1', 4, 'scheduled')];
    H.failing.set('delivery_items', mode);
    open();
    expect(await screen.findByText(/other deliveries could not be loaded/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Schedule Delivery' })).toBeDisabled();
    H.failing.clear();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect((await row('Test Chem')).qty).toHaveValue(4);
  });
});
