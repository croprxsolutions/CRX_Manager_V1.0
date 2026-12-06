/**
 * OrderDetail.saveShortcut.test.tsx — Ctrl+S / Cmd+S on the order page runs the same
 * "Save changes" as the button, only while the order is being edited, never twice while a
 * save is still running, and a failed save is shown to the person without an unhandled error.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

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
  useAuth: () => ({ profile: { id: 'user-1', role: 'admin', full_name: 'Test Admin' }, role: 'admin' }),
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
  row_version: 1, id: 'ord-123', order_number: 'ORD-0099', status: 'confirmed', customer_id: 'cust-1',
  order_date: '2026-03-15', total_cents: 50000, total_cost: 30000, total_price: 50000, total_profit: 20000,
  total_margin_pct: 40.0, order_name: 'Spring Order', notes: '', created_at: '2026-03-15T00:00:00Z',
  delivery_priority: 'normal', po_number: null,
};
const savedReceipt = { order_id: 'ord-123', row_version: 2, success: true };

function press(init: KeyboardEventInit = { key: 's', ctrlKey: true }) {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  document.dispatchEvent(event);
  return event;
}

// The shortcut saves on the next tick, after the field being typed in has let go of focus.
const nextTick = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const saveCalls = () => mockRpc.mock.calls.filter(([name]) => name === 'update_order_items');

async function openEditor() {
  render(
    <MemoryRouter initialEntries={['/orders/ord-123']}>
      <Routes>
        <Route path="/orders/:id" element={<OrderDetail />} />
      </Routes>
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Edit order' }));
  await screen.findByRole('button', { name: 'Save changes' });
}

describe('OrderDetail — Ctrl+S saves the order being edited', () => {
  const unhandled = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    mockFrom.mockImplementation((table: string) =>
      buildChain(table === 'orders' ? { data: orderData, error: null } : { data: [], error: null }));
    mockRpc.mockImplementation((name: string) => Promise.resolve(name === 'update_order_items'
      ? { data: savedReceipt, error: null }
      : { data: null, error: null }));
    process.on('unhandledRejection', unhandled);
  });

  afterEach(() => {
    process.off('unhandledRejection', unhandled);
  });

  it('Ctrl+S runs the same Save changes as the button and stops the browser save dialog', async () => {
    await openEditor();
    expect(press().defaultPrevented).toBe(true);
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Order updated'));
    expect(saveCalls()).toHaveLength(1);
    expect(saveCalls()[0][1]).toMatchObject({ p_order_id: 'ord-123', p_expected_row_version: 1, p_idempotency_key: 'test-idem-key' });
    // Saved: the page leaves edit mode, as it does after a click on Save changes.
    expect(await screen.findByRole('button', { name: 'Edit order' })).toBeInTheDocument();
  });

  it('Cmd+S on a Mac saves too', async () => {
    await openEditor();
    expect(press({ key: 's', metaKey: true }).defaultPrevented).toBe(true);
    await waitFor(() => expect(saveCalls()).toHaveLength(1));
  });

  it('does nothing while the order is not being edited', async () => {
    render(
      <MemoryRouter initialEntries={['/orders/ord-123']}>
        <Routes>
          <Route path="/orders/:id" element={<OrderDetail />} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByRole('button', { name: 'Edit order' });
    press();
    await nextTick();
    expect(saveCalls()).toHaveLength(0);
  });

  it('a second press while the save is still running does not save twice', async () => {
    let finish: (v: unknown) => void = () => {};
    mockRpc.mockImplementation((name: string) => (name === 'update_order_items'
      ? new Promise((r) => { finish = r; })
      : Promise.resolve({ data: null, error: null })));
    await openEditor();
    // Two quick presses before the first save has even started.
    press();
    press();
    await nextTick();
    expect(saveCalls()).toHaveLength(1);
    // More presses while it is still running.
    press();
    press({ key: 's', metaKey: true });
    await nextTick();
    expect(saveCalls()).toHaveLength(1);
    await act(async () => { finish({ data: savedReceipt, error: null }); });
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Order updated'));
    expect(saveCalls()).toHaveLength(1);
  });

  it('a failed save shows the error, keeps the edits open, and throws nothing unhandled', async () => {
    mockRpc.mockImplementation((name: string) => (name === 'update_order_items'
      ? Promise.reject(new Error('Network request failed'))
      : Promise.resolve({ data: null, error: null })));
    await openEditor();
    press();
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'Network request failed'));
    await nextTick();
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeInTheDocument();
    expect(unhandled).not.toHaveBeenCalled();
    // Once the failed save has settled, the shortcut works again.
    press();
    await waitFor(() => expect(saveCalls()).toHaveLength(2));
  });
});
