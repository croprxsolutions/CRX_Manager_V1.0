import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PurchaseOrderDetail from './PurchaseOrderDetail';
import { PURCHASE_ORDERS_CHANGED } from '../hooks/usePurchaseOrderFeedback';
import { fingerprintIntentPayload } from '../lib/idempotency';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  toast: vi.fn(),
  resetKey: vi.fn(),
}));

const siblingA = {
  id: 'product-a',
  product_name: 'Same Name',
  sku: 'SKU-A',
  unit_size: '2.5 GL',
  packaging_variant: 'Jug',
  container_size: 2.5,
  container_unit: 'GL',
  inventory_unit: 'GAL',
  return_policy: 'returnable',
  product_family: { name: 'Family A' },
};
const siblingB = {
  id: 'product-b',
  product_name: 'Same Name',
  sku: 'SKU-B',
  unit_size: '30 GL',
  packaging_variant: 'Drum',
  container_size: 30,
  container_unit: 'GL',
  inventory_unit: 'GAL',
  return_policy: 'non_returnable',
  product_family: { name: 'Family B' },
};

const po = {
  id: 'po-1',
  po_number: 'PO-1',
  vendor: 'Vendor',
  status: 'draft',
  submitted_date: null,
  expected_delivery_date: null,
  notes: null,
  created_at: '2026-07-01T00:00:00Z',
  updated_at: '2026-07-01T00:00:00Z',
};
const poItems = [
  {
    id: 'received-line',
    purchase_order_id: 'po-1',
    product_id: 'product-a',
    product: siblingA,
    quantity_ordered: 10,
    quantity_received: 4,
    unit_cost: 100,
    unit_size: '2.5 GL',
  },
  {
    id: 'editable-line',
    purchase_order_id: 'po-1',
    product_id: 'product-a',
    product: siblingA,
    quantity_ordered: 2,
    quantity_received: 0,
    unit_cost: 20,
    unit_size: '2.5 GL',
  },
];

function query(data: unknown) {
  const builder: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'order', 'in', 'ilike', 'limit', 'range']) {
    builder[method] = vi.fn(() => builder);
  }
  builder.maybeSingle = vi.fn(() => Promise.resolve({ data, error: null }));
  builder.then = (resolve: (value: unknown) => void) =>
    Promise.resolve({ data, error: null }).then(resolve);
  return builder;
}

vi.mock('../lib/db', async () => ({
  supabase: { from: mocks.from, rpc: mocks.rpc },
  // The REAL sanitizeError, never a stub. This mock previously declared a
  // second `fallback` parameter the real one-argument function does not have,
  // so no caller ever supplied it and the mock returned `undefined` for every
  // error -- any assertion about displayed error text here was vacuous. A stub
  // shaped `e instanceof Error ? e.message : <literal>` is no better: it
  // re-implements the plain-object defect fixed in the 2026-09-02
  // swallowed-server-errors sweep and stays green against a regressed product.
  sanitizeError: (await vi.importActual<typeof import('../lib/errorSanitizer')>(
    '../lib/errorSanitizer',
  )).sanitizeError,
  assertRpcResult: (value: unknown) => value,
}));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    role: 'admin',
    profile: { id: 'admin-1', full_name: 'Admin' },
  }),
}));

vi.mock('../components/ui/Toast', () => ({
  useToast: () => ({ toast: mocks.toast }),
}));

// Mirror the REAL hook's full surface. A partial mock is not neutral here: a
// component that scopes its retained key calls getKeyFor/resetKeyFor, and an
// undefined member throws inside the click handler, so the RPC never fires and
// the test fails for a reason that has nothing to do with what it asserts.
vi.mock('../hooks/useIdempotencyKey', () => ({
  useIdempotencyKey: () => {
    const scopedKeys = new Map<string, string>();
    return {
      getKey: () => 'idem-1',
      resetKey: mocks.resetKey,
      getKeyFor: (scope: string) => {
        if (!scopedKeys.has(scope)) scopedKeys.set(scope, `idem-1:${scopedKeys.size + 1}`);
        return scopedKeys.get(scope)!;
      },
      resetKeyFor: (scope: string) => {
        scopedKeys.delete(scope);
        mocks.resetKey(scope);
      },
    };
  },
}));

vi.mock('../lib/criticalAction', () => ({
  runCriticalAction: async (options: {
    action: () => Promise<unknown>;
    onSuccess?: (result: unknown) => void;
  }) => {
    const result = await options.action();
    options.onSuccess?.(result);
  },
}));

vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));
vi.mock('../lib/notificationTriggers', () => ({
  notifyDamagedReceiving: vi.fn(),
}));

describe('PurchaseOrderDetail Product identity edit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.from.mockImplementation((table: string) => {
      if (table === 'purchase_orders') return query(po);
      if (table === 'purchase_order_items') return query(poItems);
      if (table === 'receiving_records') return query([]);
      if (table === 'products') return query([siblingA, siblingB]);
      return query([]);
    });
    mocks.rpc.mockResolvedValue({
      data: { po_id: 'po-1', po_number: 'PO-1', status: 'saved' },
      error: null,
    });
  });

  it('clears unfinished text on blur and refuses to save the empty edited quantity', async () => {
    render(
      <MemoryRouter initialEntries={['/purchase-orders/po-1']}>
        <Routes>
          <Route path="/purchase-orders/:id" element={<PurchaseOrderDetail />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: /^edit$/i }));
    const dialog = within(screen.getByRole('dialog', { name: /edit purchase.*order/i }));
    expect(dialog.getByLabelText('Quantity for Same Name, line 1')).toBeDisabled();
    const quantity = dialog.getByLabelText('Quantity for Same Name, line 2') as HTMLInputElement;
    fireEvent.change(quantity, { target: { value: '' } });
    const badInput = vi.spyOn(quantity.validity, 'badInput', 'get').mockReturnValue(true);
    const reset = vi.spyOn(quantity, 'value', 'set');
    fireEvent.blur(quantity);
    expect(reset).toHaveBeenCalledWith('');
    reset.mockRestore();
    badInput.mockRestore();
    fireEvent.click(dialog.getByRole('button', { name: /save changes/i }));
    expect(mocks.toast).toHaveBeenCalledWith('error', 'Enter a quantity for every purchase order line.');
    expect(mocks.rpc).not.toHaveBeenCalledWith('save_purchase_order', expect.anything());
  });

  it('locks the received line and saves original UUID A plus selected sibling UUID B', async () => {
    render(
      <MemoryRouter initialEntries={['/purchase-orders/po-1']}>
        <Routes>
          <Route path="/purchase-orders/:id" element={<PurchaseOrderDetail />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: /^edit$/i }));
    const dialog = screen.getByRole('dialog', { name: /edit purchase.*order/i });
    expect(within(dialog).getByText(/received line locked · 4 received/i)).toBeInTheDocument();
    const disabledInputs = within(dialog).getAllByRole('spinbutton').filter((input) => input.hasAttribute('disabled'));
    expect(disabledInputs).toHaveLength(2);

    const editableProduct = within(dialog).getAllByRole('button', { name: /same name/i })
      .find((button) => !button.textContent?.includes('Received line locked'));
    expect(editableProduct).toBeDefined();
    fireEvent.click(editableProduct!);
    fireEvent.change(within(dialog).getByPlaceholderText(/search products/i), {
      target: { value: 'Same' },
    });
    const siblingBResult = await within(dialog).findByRole('button', { name: /SKU-B.*Family B/i });
    expect(within(dialog).getByRole('button', { name: /SKU-A.*Family A/i })).toBeInTheDocument();
    fireEvent.click(siblingBResult);
    const cost = within(dialog).getAllByRole('spinbutton', { name: /^Unit cost for/ }).find((input) => !input.hasAttribute('disabled'))!;
    expect(cost).toHaveValue(null);
    fireEvent.change(cost, { target: { value: '18.50' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /save changes/i }));

    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith(
      'save_purchase_order',
      expect.objectContaining({
        p_items: expect.arrayContaining([
          expect.objectContaining({
            id: 'received-line',
            product_id: 'product-a',
            quantity_received: 4,
          }),
          expect.objectContaining({
            id: 'editable-line',
            product_id: 'product-b',
            quantity_received: 0,
            unit_cost_cents: 1850,
          }),
        ]),
      }),
    ));
  });

  it('sends each loaded cost and product in the correction and retry scope', async () => {
    render(
      <MemoryRouter initialEntries={['/purchase-orders/po-1']}>
        <Routes>
          <Route path="/purchase-orders/:id" element={<PurchaseOrderDetail />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Correct Unit Cost' }));
    const dialog = screen.getByRole('dialog', { name: /unit\s*cost/i });
    const [receivedCost, editableCost] = within(dialog).getAllByRole('textbox', { name: /unit cost for/i });
    fireEvent.change(receivedCost, { target: { value: '102.15' } });
    fireEvent.change(editableCost, { target: { value: '24.80' } });
    const reason = 'Vendor invoice correction';
    fireEvent.change(within(dialog).getByLabelText(/reason/i), { target: { value: reason } });

    const lines = [
      { id: 'editable-line', unit_cost_cents: 2480, expected_unit_cost_cents: 2000, expected_product_id: 'product-a' },
      { id: 'received-line', unit_cost_cents: 10215, expected_unit_cost_cents: 10000, expected_product_id: 'product-a' },
    ];
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Cost' }));

    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('set_purchase_order_item_costs', expect.objectContaining({
      p_items: lines, p_reason: reason,
    })));
    expect(mocks.resetKey).toHaveBeenCalledWith(`set-po-costs:po-1:${fingerprintIntentPayload([lines, reason])}`);
  });
});

describe('PurchaseOrderDetail cancellation after navigation', () => {
  it.each([true, false])('refreshes the list only after confirmed success (%s)', async (success) => {
    vi.clearAllMocks();
    mocks.from.mockImplementation((table: string) => query(table === 'purchase_orders' ? po : []));
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    mocks.rpc.mockImplementation(async (name: string) => {
      if (name !== 'cancel_purchase_order') return { data: [], error: null };
      await pending;
      return success
        ? { data: { po_id: po.id, status: 'cancelled' }, error: null }
        : { data: null, error: new Error('Cancellation refused') };
    });
    const { unmount } = render(
      <MemoryRouter initialEntries={['/purchase-orders/po-1']}>
        <Routes>
          <Route path="/purchase-orders/:id" element={<PurchaseOrderDetail />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel PO' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel PO' }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('cancel_purchase_order', expect.anything()));
    unmount();
    const changed = vi.fn();
    window.addEventListener(PURCHASE_ORDERS_CHANGED, changed);
    try {
      finish();
      await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(success ? 'success' : 'error', expect.any(String)));
      expect(changed).toHaveBeenCalledTimes(success ? 1 : 0);
    } finally {
      window.removeEventListener(PURCHASE_ORDERS_CHANGED, changed);
    }
  });
});
