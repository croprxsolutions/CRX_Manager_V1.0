import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Sentry } from '../../lib/sentry';
import Receiving from '../../pages/Receiving';
import ProtectedRoute from '../auth/ProtectedRoute';

const userOne = { id: 'user-1', full_name: 'Receiver One', role: 'admin', is_active: true };
const userTwo = { ...userOne, id: 'user-2', full_name: 'Receiver Two' };

type Reply = { data: unknown; error: unknown };
const mocks = vi.hoisted(() => ({
  auth: {} as Record<string, unknown>,
  matches: [] as { resolve: (reply: unknown) => void; reject: (error: unknown) => void }[],
  rpc: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => mocks.auth }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../../lib/notificationTriggers', () => ({ notifyDamagedReceiving: vi.fn() }));
vi.mock('../../lib/receivingPdf', () => ({ downloadReceivingPdf: vi.fn() }));
vi.mock('./ReceivingHubPanel', () => ({ default: () => <p>Hub panel</p> }));
vi.mock('./ReceivingLogPanel', () => ({ default: () => <p>Log panel</p> }));
vi.mock('../../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../../lib/db')>('../../lib/db');
  const products = [{ id: 'product-a', product_name: 'Test Product', sku: 'SKU-A', vendor: 'Test Vendor', is_active: true, inventory_unit: 'GAL' }];
  const from = (table: string) => {
    const builder: Record<string, unknown> = {};
    for (const method of ['select', 'eq', 'order', 'range']) builder[method] = () => builder;
    const rows = table === 'warehouses' ? [{ name: 'Main Warehouse' }] : products;
    builder.then = (resolve: (value: unknown) => void) => Promise.resolve({ data: rows, error: null, count: rows.length }).then(resolve);
    return builder;
  };
  return { ...actual, supabase: { from, rpc: mocks.rpc } };
});

const failure: Reply = { data: null, error: { code: 'XX000', message: 'match failed' } };
const matchResult = (quantity: number) => ({
  product_id: 'product-a', product_name: 'Test Product', quantity_requested: quantity, quantity_unmatched: 0, has_multiple_costs: false,
  allocations: [{
    po_item_id: 'po-item-a', purchase_order_id: 'po-a', po_number: 'PO-TEST', po_vendor: 'Test Vendor',
    quantity_allocated: quantity, unit_cost: 1, po_remaining_before: 50, po_remaining_after: 50 - quantity,
  }],
});
const success = (quantity: number): Reply => ({ data: [matchResult(quantity)], error: null });

const page = () => (
  <MemoryRouter initialEntries={['/receiving?tab=quick']}>
    <ProtectedRoute><Receiving /></ProtectedRoute>
  </MemoryRouter>
);
const signIn = (profile: typeof userOne | null) => {
  mocks.auth = { profile, session: profile && { user: { id: profile.id } }, deniedPages: [], loading: !profile };
};
const quantityBox = () => screen.getByRole('spinbutton', { name: 'Quantity received' });

async function enterShipment(quantity: string) {
  await waitFor(() => expect(screen.getByRole('button', { name: 'Add Product' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Add Product' }));
  fireEvent.click(screen.getByRole('button', { name: 'Select Product' }));
  fireEvent.click(screen.getByRole('button', { name: /SKU-A/ }));
  fireEvent.change(quantityBox(), { target: { value: quantity } });
}
async function startMatch() {
  const before = mocks.matches.length;
  fireEvent.click(screen.getByRole('button', { name: /review & match/i }));
  await waitFor(() => expect(mocks.matches).toHaveLength(before + 1));
  expect(screen.getByRole('button', { name: 'Matching...' })).toBeDisabled();
  return mocks.matches[before];
}
async function leaveAndReturn() {
  fireEvent.click(screen.getByRole('tab', { name: 'Hub' }));
  expect(screen.getByText('Hub panel')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: 'Quick Receive' }));
}

const storageKey = `crx:uncertain-mutation:v4:${JSON.stringify(['receive_po_items', 'user-1'])}`;
/** Another tab of Quick Receive leaves an unanswered receipt, which this tab then shows. */
async function recoverReceiptFromAnotherTab() {
  const line = { po_item_id: 'po-item-a', quantity: 2, condition: 'good', lot_number: null, notes: null, storage_location: 'Main Warehouse' };
  const record = {
    version: 4, status: 'pending', requestVersion: 'other-version', claimTabIds: ['other-tab'], resolvedAtMs: null,
    operation: 'receive_po_items', userId: 'user-1', surface: 'quick-receive', scope: '',
    idempotencyKey: 'receive_po_items:user-1:other-key',
    intentIdentity: JSON.stringify({
      p_allow_over_receive: false,
      p_items: [{ condition: 'good', lot_number: null, notes: null, po_item_id: 'po-item-a', quantity: 2, storage_location: 'Main Warehouse' }],
      p_performed_by: 'user-1',
    }),
    createdAtMs: Date.now(), retryNotAfterMs: Date.now() + 23 * 60 * 60 * 1000,
    intent: {
      itemsPayload: [line], performedBy: 'user-1', receivedByName: 'Receiver One', vendor: '', storageLocation: 'Main Warehouse',
      matchResults: [matchResult(2)],
      sourceItems: [{ key: 'other-line', product_id: 'product-a', product_name: 'Test Product', sku: 'SKU-A', quantity: 2, condition: 'good', lot_number: '', notes: '' }],
    },
  };
  await new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('crx_durable_mutation_intents', 1);
    open.onupgradeneeded = () => {
      if (!open.result.objectStoreNames.contains('intents')) open.result.createObjectStore('intents', { keyPath: 'storageKey' });
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const transaction = open.result.transaction('intents', 'readwrite');
      transaction.objectStore('intents').put({ storageKey, record });
      transaction.oncomplete = () => { open.result.close(); resolve(); };
      transaction.onerror = () => reject(transaction.error);
    };
  });
  const newValue = JSON.stringify(record);
  window.localStorage.setItem(storageKey, newValue);
  act(() => { window.dispatchEvent(new StorageEvent('storage', { key: storageKey, newValue, storageArea: window.localStorage })); });
  return screen.findByRole('button', { name: /retry exact receiving/i });
}

describe('QuickReceivePanel late match replies (#4282)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.matches.length = 0;
    window.localStorage.clear();
    window.sessionStorage.clear();
    globalThis.indexedDB = new IDBFactory();
    signIn(userOne);
    mocks.rpc.mockImplementation((name: string) => name === 'match_quick_receive_items'
      ? new Promise((resolve, reject) => { mocks.matches.push({ resolve, reject }); })
      : Promise.resolve({ data: { receiving_record_ids: ['record-a'] }, error: null }));
  });

  it.each(['refused', 'thrown'])('shows nothing when an abandoned match is %s after leaving and coming back', async (kind) => {
    render(page());
    await enterShipment('3');
    const abandoned = await startMatch();
    await leaveAndReturn();
    await enterShipment('7');

    await act(async () => {
      if (kind === 'thrown') abandoned.reject(new TypeError('Failed to fetch'));
      else abandoned.resolve(failure);
    });

    expect(mocks.toast).not.toHaveBeenCalled();
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    expect(quantityBox()).toHaveValue(7);
    expect(screen.getByRole('button', { name: /review & match/i })).toBeEnabled();
  });

  it('keeps the new match waiting when the abandoned one fails, then shows only the new result', async () => {
    render(page());
    await enterShipment('3');
    const abandoned = await startMatch();
    await leaveAndReturn();
    await enterShipment('7');
    const current = await startMatch();

    await act(async () => { abandoned.resolve(failure); });
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Matching...' })).toBeDisabled();

    await act(async () => { current.resolve(success(7)); });
    expect(await screen.findByText(/7 GAL received/)).toBeInTheDocument();
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it.each(['refused', 'thrown'])('still shows a %s current match, keeps the entries and allows another try', async (kind) => {
    render(page());
    await enterShipment('3');
    const first = await startMatch();
    await act(async () => {
      if (kind === 'thrown') first.reject(new TypeError('Failed to fetch'));
      else first.resolve(failure);
    });

    expect(mocks.toast).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith('error', expect.any(String));
    expect(quantityBox()).toHaveValue(3);
    const second = await startMatch();
    await act(async () => { second.resolve(success(3)); });
    expect(await screen.findByRole('button', { name: /confirm & receive/i })).toBeEnabled();
  });

  it('shows nothing to the next staff member signed in on the same tab', async () => {
    const { rerender } = render(page());
    await enterShipment('3');
    const abandoned = await startMatch();
    signIn(null);
    rerender(page());
    signIn(userTwo);
    rerender(page());
    await enterShipment('7');

    await act(async () => { abandoned.resolve(failure); });
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(quantityBox()).toHaveValue(7);
  });

  it.each([['failure', failure], ['success', success(3)]])('ignores a late %s after a recovered receipt replaced its form', async (_kind, reply) => {
    render(page());
    await enterShipment('3');
    const abandoned = await startMatch();
    fireEvent.click(await recoverReceiptFromAnotherTab());
    fireEvent.click(await screen.findByRole('button', { name: 'Receive Another Shipment' }));
    // The new form is usable even though the old match never answered.
    await enterShipment('7');
    const current = await startMatch();
    mocks.toast.mockClear();

    await act(async () => { abandoned.resolve(reply); });
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(quantityBox()).toHaveValue(7);
    expect(screen.getByRole('button', { name: 'Matching...' })).toBeDisabled();

    await act(async () => { current.resolve(success(7)); });
    expect(await screen.findByText(/7 GAL received/)).toBeInTheDocument();
    expect(mocks.rpc.mock.calls.filter(([name]) => name === 'receive_po_items')).toHaveLength(1);
  });
});
