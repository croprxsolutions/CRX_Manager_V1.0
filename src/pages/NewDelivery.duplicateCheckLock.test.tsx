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
  failing: new Map<string, 'error' | 'nodata'>(),
  toast: vi.fn(),
  rpc: vi.fn(),
  holdDeliveries: null as null | { release: (v: unknown) => void },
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
        return (resolve: (v: unknown) => unknown) => {
          // Hold the duplicate lookup open until the test releases it.
          if (table === 'deliveries' && H.holdDeliveries) {
            H.holdDeliveries.release = () => resolve(reply(false));
            return;
          }
          return resolve(reply(false));
        };
      }
      if (prop === 'maybeSingle' || prop === 'single') return () => Promise.resolve(reply(true));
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

beforeEach(() => {
  vi.clearAllMocks();
  H.failing = new Map();
  H.holdDeliveries = null;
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

async function pressSchedule() {
  render(<MemoryRouter initialEntries={['/deliveries/new?order=o1']}><NewDelivery /></MemoryRouter>);
  expect(await screen.findByText('Test Chem')).toBeInTheDocument();
  await new Promise((r) => setTimeout(r, 200));
  H.holdDeliveries = { release: () => {} };
  fireEvent.click(screen.getByRole('button', { name: 'Schedule Delivery' }));
}

describe('New Delivery duplicate check (#2925)', () => {
  it('locks the form while the duplicate lookup is still running', async () => {
    await pressSchedule();
    const notes = screen.getByPlaceholderText('Special instructions, gate codes, etc.');
    await waitFor(() => expect(notes).toBeDisabled());
    expect(screen.getByRole('button', { name: 'Scheduling...' })).toBeDisabled();
    expect(H.rpc).not.toHaveBeenCalled();

    await act(async () => { H.holdDeliveries!.release(undefined); });
    await waitFor(() => expect(H.rpc).toHaveBeenCalledWith('create_delivery_with_items', expect.anything()));
  });

  it('unlocks the form when the order already has an active delivery, so the warning can be answered', async () => {
    H.tables.deliveries = [{ delivery_number: 'DEL-9', status: 'scheduled' }];
    await pressSchedule();
    await act(async () => { H.holdDeliveries!.release(undefined); });
    expect(await screen.findByText(/already has 1 active delivery/)).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Special instructions, gate codes, etc.')).not.toBeDisabled();
    expect(H.rpc).not.toHaveBeenCalled();
  });

  it('unlocks the form when the duplicate lookup fails', async () => {
    H.failing.set('deliveries', 'error');
    await pressSchedule();
    await act(async () => { H.holdDeliveries!.release(undefined); });
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('error', 'Failed to check for existing deliveries'));
    expect(screen.getByPlaceholderText('Special instructions, gate codes, etc.')).not.toBeDisabled();
    expect(screen.getByRole('button', { name: 'Schedule Delivery' })).not.toBeDisabled();
  });
});
