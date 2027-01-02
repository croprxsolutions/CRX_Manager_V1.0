/**
 * NewDelivery.duplicateCheckLock.test.tsx (#2925): the form locks as soon as
 * Schedule Delivery is pressed, while the duplicate-delivery lookup runs, so an
 * edit cannot be typed into a form whose save has already started.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';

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
  return { ...actual, supabase: { from: query, rpc: (...args: unknown[]) => Object.assign(Promise.resolve(H.rpc(...args)), { abortSignal() { return this; } }) } };
});
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn(), captureMessage: vi.fn() } }));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));
vi.mock('../lib/rupCompliance', () => ({ checkRUPCompliance: () => Promise.resolve({ compliant: true, warnings: [] }) }));
vi.mock('../hooks/useGuardrails', () => ({ useOverloadedDriverCheck: () => ({ warning: null, checkDriverLoad: vi.fn() }) }));
vi.mock('../hooks/useUnsavedChanges', () => ({ useUnsavedChanges: () => ({ state: 'unblocked' }) }));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: 'user-1', role: 'admin', full_name: 'Admin' }, role: 'admin', deniedPages: [], isSignedInAs: () => true }),
}));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));

import NewDelivery from './NewDelivery';
import { rememberedSaves } from '../hooks/useSafeSave';
import { logActivity } from '../lib/activityLogger';
import { Sentry } from '../lib/sentry';

const notesField = () => screen.getByPlaceholderText('Special instructions, gate codes, etc.');

beforeEach(() => {
  window.sessionStorage.clear();
  rememberedSaves.clear();
  vi.clearAllMocks();
  H.failing = new Map();
  H.holdDeliveries = false;
  H.pendingLookup = null;
  H.deliveryFilters = [];
  H.rpc.mockResolvedValue({ data: { delivery_id: 'd1', delivery_number: 'DEL-1' }, error: null });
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
    await act(async () => { finishCreate({ data: { delivery_id: 'd1', delivery_number: 'DEL-1' }, error: null }); });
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

describe('New Delivery when the reply is lost (safe-save trial)', () => {
  const CREATED = { data: { delivery_id: 'd1', delivery_number: 'DEL-1' }, error: null };
  const LOST = { data: null, error: { code: '', message: 'TypeError: Failed to fetch' } };
  /** Answers the creates in order, and every lookup with `state`. */
  function server(creates: unknown[], state: string) {
    H.rpc.mockImplementation((name: string) => Promise.resolve(name === 'get_request_status'
      ? { data: { state, record_id: 'd1' }, error: null } : creates.shift()));
  }
  const creates = () => H.rpc.mock.calls.filter(([name]) => name === 'create_delivery_with_items').map(([, args]) => args);
  function open() {
    return render(
      <MemoryRouter initialEntries={['/deliveries/new?order=o1']}>
        <Link to="/elsewhere">Elsewhere</Link>
        <Routes>
          <Route path="/elsewhere" element={<p>Another page</p>} />
          <Route path="/deliveries/new" element={<NewDelivery />} />
          <Route path="/deliveries/:id" element={<p>Delivery page</p>} />
        </Routes>
      </MemoryRouter>,
    );
  }
  async function schedule() {
    const button = await screen.findByRole('button', { name: 'Schedule Delivery' });
    await waitFor(() => expect(button).not.toBeDisabled());
    fireEvent.click(button);
  }

  it('opens the delivery by itself when the save went through, and sends it once', async () => {
    server([LOST], 'saved');
    open();
    await schedule();
    expect(await screen.findByText('Delivery page')).toBeInTheDocument();
    expect(H.toast).toHaveBeenCalledWith('success', 'Delivery scheduled');
    expect(creates()).toHaveLength(1);
    expect(vi.mocked(logActivity).mock.calls).toEqual([[expect.objectContaining({ event: 'delivery_created', entityId: 'd1', performedBy: 'user-1' })]]);
  });

  it('locks the form when nobody can tell, and Try again repeats the very same request', async () => {
    server([LOST, CREATED], 'not_found');
    open();
    await schedule();
    const retry = await screen.findByRole('button', { name: 'Try again' }, { timeout: 8_000 });
    expect(screen.getByRole('alert')).toHaveTextContent("We can't tell yet whether this delivery saved.");
    expect(notesField()).toBeDisabled();
    // The first request made this delivery: the duplicate check must not stop its own repeat.
    H.tables.deliveries = [{ delivery_number: 'DEL-1', status: 'scheduled' }];
    fireEvent.click(retry);
    expect(await screen.findByText('Delivery page')).toBeInTheDocument();
    expect(creates()).toHaveLength(2);
    expect(creates()[1]).toEqual(creates()[0]);
  }, 15_000);

  it('after a reload it says what became of the save, and different content asks first', async () => {
    server([LOST, CREATED], 'not_found');
    const page = open();
    await schedule();
    await waitFor(() => expect(creates()).toHaveLength(1));
    page.unmount();
    open();
    // At the top of the form, not below it where nobody opening the page would see it.
    expect((await screen.findByText(/may have gone through/)).compareDocumentPosition(notesField()))
      .toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    fireEvent.change(notesField(), { target: { value: 'Gate code' } });
    await schedule();
    fireEvent.click(await screen.findByRole('button', { name: 'Schedule anyway' }));
    expect(await screen.findByText('Delivery page')).toBeInTheDocument();
    expect(creates()[1].p_idempotency_key).not.toBe(creates()[0].p_idempotency_key);
  });

  it('once the server confirms the earlier delivery, Open it opens it and nothing is sent again', async () => {
    server([LOST], 'not_found');
    const page = open();
    await schedule();
    await waitFor(() => expect(creates()).toHaveLength(1));
    page.unmount();
    server([], 'saved');
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Open it' }));
    expect(await screen.findByText('Delivery page')).toBeInTheDocument();
    expect(creates()).toHaveLength(1);
  });

  it.each([
    ['goes through', CREATED, 1, 0],
    ['is refused', { data: null, error: { code: 'P0001', message: 'Too many' } }, 0, 1],
  ])('when the save %s after the person left, it is recorded or reported without moving them', async (_label, reply, logged, reported) => {
    let answer: (v: unknown) => void = () => {};
    H.rpc.mockImplementation(() => new Promise((r) => { answer = r; }));
    open();
    await schedule();
    await waitFor(() => expect(H.rpc).toHaveBeenCalled());
    fireEvent.click(screen.getByText('Elsewhere'));
    await act(async () => { answer(reply); });
    await waitFor(() => expect(vi.mocked(logActivity).mock.calls.length + vi.mocked(Sentry.captureException).mock.calls.length).toBe(1));
    expect(logActivity).toHaveBeenCalledTimes(logged);
    expect(Sentry.captureException).toHaveBeenCalledTimes(reported);
    expect(H.toast.mock.calls).toEqual(reported ? [['error', expect.stringMatching(/^Your delivery for order ORD-5 was not saved\. /), { sticky: true }]] : []);
    expect(screen.getByText('Another page')).toBeInTheDocument();
  });

  it('a refusal shows the reason, unlocks, and the corrected delivery saves under a new key', async () => {
    server([{ data: null, error: { code: 'P0001', message: 'Too many' } }, CREATED], 'not_found');
    open();
    await schedule();
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('error', expect.any(String), { sticky: false }));
    expect(notesField()).not.toBeDisabled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Schedule Delivery' })).toHaveFocus());
    await schedule();
    expect(await screen.findByText('Delivery page')).toBeInTheDocument();
    expect(creates()[1].p_idempotency_key).not.toBe(creates()[0].p_idempotency_key);
  });
});
