/**
 * NewDelivery.duplicateCheckLock.test.tsx (#2925): the form locks as soon as
 * Schedule Delivery is pressed, while the duplicate-delivery lookup runs, so an
 * edit cannot be typed into a form whose save has already started.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

type Row = Record<string, unknown>;

const H = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  failing: new Map<string, 'error' | 'nodata' | 'reject'>(),
  toast: vi.fn(),
  rpc: vi.fn(),
  holdDeliveries: false,
  pendingLookup: null as null | (() => void),
  deliveryFilters: [] as unknown[][],
}));

function query(table: string): Record<string, unknown> {
  const reply = (single: boolean) => {
    const mode = H.failing.get(table);
    if (mode === 'error') return { data: null, error: { message: 'connection reset' } };
    if (mode === 'nodata') return { data: null, error: null };
    const rows = H.tables[table] ?? [];
    return single ? { data: rows[0] ?? null, error: null } : { data: rows, error: null, count: rows.length };
  };
  const q: Record<string, unknown> = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'then') {
        return (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
          const settle = () => (H.failing.get(table) === 'reject' ? reject(new Error('network down')) : resolve(reply(false)));
          // Hold the duplicate lookup open until the test releases it.
          if (table === 'deliveries' && H.holdDeliveries) {
            H.pendingLookup = settle;
            return;
          }
          return settle();
        };
      }
      if (prop === 'maybeSingle' || prop === 'single') return () => Promise.resolve(reply(true));
      if (table === 'deliveries' && (prop === 'eq' || prop === 'in' || prop === 'abortSignal')) {
        return (...args: unknown[]) => { H.deliveryFilters.push([prop, ...args]); return q; };
      }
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

const notesField = () => screen.getByPlaceholderText('Special instructions, gate codes, etc.');

beforeEach(() => {
  vi.clearAllMocks();
  H.failing = new Map();
  H.holdDeliveries = false;
  H.pendingLookup = null;
  H.deliveryFilters = [];
  H.rpc.mockResolvedValue({ data: 'd1', error: null });
  H.tables = {
    orders: [{ id: 'o1', order_number: 'ORD-5', status: 'confirmed', customer_id: 'c1', deleted_at: null, customer: { farm_name: 'Big Farm' } }],
    customers: [{ id: 'c1', farm_name: 'Big Farm' }],
    order_items: [{ id: 'oi-1', order_id: 'o1', product_id: 'p1', product_name: 'Test Chem', quantity_remaining: 3, total_units_needed: 3, quantity_delivered: 0, section_name: 'A' }],
    customer_addresses: [{ id: 'addr-1', customer_id: 'c1', is_default: true, label: 'Home Place', address_line1: '1 Farm Rd' }],
    profile_public_view: [],
    inventory: [],
    deliveries: [],
  };
});
afterEach(cleanup);

/** Press Schedule Delivery once the form is ready, and wait until the duplicate lookup is held open. */
async function pressSchedule() {
  render(<MemoryRouter initialEntries={['/deliveries/new?order=o1']}><NewDelivery /></MemoryRouter>);
  const button = await screen.findByRole('button', { name: 'Schedule Delivery' });
  await waitFor(() => expect(button).not.toBeDisabled());
  H.holdDeliveries = true;
  fireEvent.click(button);
  await waitFor(() => expect(H.pendingLookup).not.toBeNull());
}

async function releaseLookup() {
  await act(async () => { H.pendingLookup!(); });
}

describe('New Delivery duplicate check (#2925)', () => {
  it('locks the form during the lookup and keeps it locked while the create request runs', async () => {
    let finishCreate: (v: unknown) => void = () => {};
    H.rpc.mockImplementation(() => new Promise((r) => { finishCreate = r; }));
    await pressSchedule();
    expect(notesField()).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Scheduling...' })).toBeDisabled();
    expect(H.rpc).not.toHaveBeenCalled();
    // The lookup asks only about this order's open deliveries, and has a deadline so a stalled
    // read fails and unlocks the form instead of hanging.
    expect(H.deliveryFilters).toEqual([
      ['eq', 'order_id', 'o1'], ['in', 'status', ['scheduled', 'in_progress']], ['abortSignal', expect.any(AbortSignal)],
    ]);

    await releaseLookup();
    await waitFor(() => expect(H.rpc).toHaveBeenCalledWith('create_delivery_with_items', expect.anything()));
    // The create request is still open: the form must stay locked through the hand-off.
    expect(notesField()).toBeDisabled();
    await act(async () => { finishCreate({ data: 'd1', error: null }); });
    expect(H.rpc).toHaveBeenCalledTimes(1);
  });

  it('unlocks for the duplicate warning, and confirming it creates exactly one delivery', async () => {
    H.tables.deliveries = [{ delivery_number: 'DEL-9', status: 'scheduled' }];
    await pressSchedule();
    await releaseLookup();
    expect(await screen.findByText(/already has 1 active delivery/)).toBeInTheDocument();
    expect(notesField()).not.toBeDisabled();
    expect(H.rpc).not.toHaveBeenCalled();

    // A note typed after the warning is the one saved.
    fireEvent.change(notesField(), { target: { value: 'Gate code 4411' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Delivery' }));
    await waitFor(() => expect(H.rpc).toHaveBeenCalledWith('create_delivery_with_items',
      expect.objectContaining({ p_order_id: 'o1', p_delivery_notes: 'Gate code 4411' })));
    expect(H.rpc).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['returns an error', 'error'],
    ['returns no result at all', 'nodata'],
    ['rejects', 'reject'],
  ] as const)('unlocks the form and creates nothing when the lookup %s', async (_label, mode) => {
    H.failing.set('deliveries', mode);
    await pressSchedule();
    await releaseLookup();
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('error', 'Failed to check for existing deliveries'));
    expect(notesField()).not.toBeDisabled();
    expect(screen.getByRole('button', { name: 'Schedule Delivery' })).not.toBeDisabled();
    expect(H.rpc).not.toHaveBeenCalled();
  });
});
