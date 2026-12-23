import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import InventoryPage from './InventoryPage';
import { rememberedSaves } from '../hooks/useSafeSave';
import type { InventoryPositionRow } from '../types';

vi.mock('../hooks/useUnsavedChanges', () => ({
  useUnsavedChanges: () => ({ state: 'unblocked', reset: vi.fn(), proceed: vi.fn() }),
}));

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  toast: vi.fn(),
  update: vi.fn(),
  updateEq: vi.fn(),
  logActivity: vi.fn(),
  positions: [] as unknown[],
  inventoryUpdateData: [] as unknown[],
  injectedVirtualIds: [] as string[],
  resetKey: vi.fn(),
  // One scoped-key map per operation, shared across renders like the real
  // hook's ref; cleared per test in beforeEach.
  scopedKeys: new Map<string, Map<string, string>>(),
}));

vi.mock('../components/ui/EditableDataTable', async () => {
  const [{ default: ActualEditableDataTable }, { createElement }] = await Promise.all([
    vi.importActual<typeof import('../components/ui/EditableDataTable')>('../components/ui/EditableDataTable'),
    import('react'),
  ]);
  return {
    default: function CaptureInventorySave(props: Parameters<typeof ActualEditableDataTable>[0]) {
      const save = props.onSave;
      const onSave = save
        ? (changes: Map<string, Record<string, unknown>>) => {
            if (mocks.injectedVirtualIds.length === 0) return save(changes);
            const submitted = new Map(changes);
            for (const id of mocks.injectedVirtualIds) submitted.set(id, { reorder_point: 8 });
            return save(submitted);
          }
        : undefined;
      return createElement(ActualEditableDataTable, { ...props, onSave });
    },
  };
});

const siblings = [
  {
    id: 'product-a',
    product_name: 'Same Name',
    sku: 'SKU-A',
    unit_size: '2.5 GL',
    packaging_variant: 'Jug',
    container_size: 2.5,
    container_unit: 'GL',
    inventory_unit: 'GAL',
    return_policy: 'returnable',
    is_full_tote_only: false,
    is_active: true,
    product_family: { name: 'Family A' },
  },
  {
    id: 'product-b',
    product_name: 'Same Name',
    sku: 'SKU-B',
    unit_size: '30 GL',
    packaging_variant: 'Drum',
    container_size: 30,
    container_unit: 'GL',
    inventory_unit: 'GAL',
    return_policy: 'no_return',
    is_full_tote_only: false,
    is_active: true,
    product_family: { name: 'Family B' },
  },
];

function inventoryPosition(overrides: Partial<InventoryPositionRow> = {}): InventoryPositionRow {
  return {
    inventory_id: 'inventory-a',
    product_id: 'product-a',
    product_name: 'Product A',
    inventory_unit: 'GAL',
    container_size: 2.5,
    container_type: 'Jug',
    vendor: 'Vendor',
    current_cost: 10,
    location: 'Main Warehouse',
    unit_size: '2.5 GL',
    quantity_available: 20,
    quantity_prebooked: 0,
    quantity_on_order: 0,
    holds_qty: 0,
    job_holds_qty: 0,
    planned_qty: 0,
    delivered_ytd: 0,
    net_position: 20,
    reorder_point: 0,
    min_stock_level: 0,
    is_low_stock: false,
    ...overrides,
  };
}

function CurrentSearch() {
  return <output data-testid="router-search">{useLocation().search}</output>;
}

function renderInventoryAt(entry: string) {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <>
        <InventoryPage />
        <CurrentSearch />
      </>
    </MemoryRouter>,
  );
}

function query(data: unknown) {
  const builder: Record<string, unknown> = {};
  let updating = false;
  for (const method of ['select', 'eq', 'or', 'order', 'in', 'update', 'range', 'abortSignal', 'maybeSingle']) {
    builder[method] = vi.fn((...args: unknown[]) => {
      if (method === 'update') { mocks.update(...args); updating = true; }
      if (method === 'eq' && updating) mocks.updateEq(...args);
      return builder;
    });
  }
  builder.then = (resolve: (value: unknown) => void) =>
    Promise.resolve({ data, error: null }).then(resolve);
  return builder;
}

function inventoryTableRow(table: HTMLElement, productName: string) {
  const row = within(table).getByText(productName).closest('tr');
  if (!row) throw new Error(`Inventory row for ${productName} was not found`);
  return within(row);
}

vi.mock('../lib/db', async () => ({
  // A request the page can cancel, as the real client returns it.
  supabase: {
    from: mocks.from,
    rpc: (...args: unknown[]) => {
      const reply = mocks.rpc(...args) as Promise<unknown>;
      return Object.assign(reply, { abortSignal: () => reply });
    },
  },
  checkMutationResult: vi.fn(),
  // The REAL sanitizeError, never a stub. This mock previously declared a
  // second `fallback` parameter the real one-argument function does not have,
  // so it ignored the error and returned a constant -- any assertion about
  // displayed error text here was vacuous. A stub shaped
  // `e instanceof Error ? e.message : <literal>` is no better: it re-implements
  // the plain-object defect fixed in the 2026-09-02 swallowed-server-errors
  // sweep and stays green against a regressed product.
  sanitizeError: (await vi.importActual<typeof import('../lib/errorSanitizer')>(
    '../lib/errorSanitizer',
  )).sanitizeError,
  assertRpcResult: (value: unknown) => value,
  hasRpcCode: () => false,
  RpcErrorCodes: {},
}));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    role: 'admin',
    profile: { id: 'admin-1', full_name: 'Admin' },
    isSignedInAs: (id: string) => id === 'admin-1',
  }),
}));

vi.mock('../components/ui/Toast', () => ({
  useToast: () => ({ toast: mocks.toast }),
}));

vi.mock('../lib/activityLogger', () => ({ logActivity: mocks.logActivity }));

// Mirror the REAL hook's full surface. A partial mock is not neutral here: a
// component that scopes its retained key calls getKeyFor/resetKeyFor, and an
// undefined member throws inside the click handler, so the RPC never fires and
// the test fails for a reason that has nothing to do with what it asserts.
vi.mock('../hooks/useIdempotencyKey', () => ({
  useIdempotencyKey: (operation: string) => {
    const scopedKeys = mocks.scopedKeys.get(operation) ?? new Map<string, string>();
    mocks.scopedKeys.set(operation, scopedKeys);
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

describe('InventoryPage Product identity writers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.scopedKeys.clear();
    mocks.positions = [];
    mocks.inventoryUpdateData = [];
    mocks.injectedVirtualIds = [];
    // create_inventory_hold now runs through the REAL useUncertainMutationIntent,
    // which freezes the request in IndexedDB before the RPC fires. jsdom has no
    // IndexedDB, so give each test a fresh one (same shape as the hook's own test).
    window.sessionStorage.clear();
    window.localStorage.clear();
    rememberedSaves.clear();
    globalThis.indexedDB = new IDBFactory();
    mocks.from.mockImplementation((table: string) => {
      if (table === 'products') return query(siblings);
      if (table === 'inventory') return query(mocks.inventoryUpdateData);
      return query([]);
    });
    mocks.rpc.mockImplementation(async (name: string) => {
      if (name === 'get_inventory_position') return { data: mocks.positions, error: null };
      if (name === 'manual_inventory_add') return { data: { inventory_id: 'inventory-b' }, error: null };
      if (name === 'create_inventory_hold') return { data: { hold_id: 'hold-b' }, error: null };
      return { data: [], error: null };
    });
  });

  it('keeps the Inventory help tip out of the tab buttons', async () => {
    render(<MemoryRouter><InventoryPage /></MemoryRouter>);
    const tip = await screen.findByRole('button', { name: 'More info' });
    expect(tip.closest('[role="tab"]')).toBeNull();
    for (const tab of screen.getAllByRole('tab')) {
      expect(within(tab).queryByRole('button', { name: 'More info' })).toBeNull();
    }
  });

  it('distinguishes siblings and sends exact UUID B to manual_inventory_add', async () => {
    render(<MemoryRouter><InventoryPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: /add inventory/i }));
    const dialog = screen.getByRole('dialog', { name: /add.*inventory/i });
    const siblingA = await within(dialog).findByRole('button', { name: /SKU-A.*Family: Family A/i });
    const siblingB = within(dialog).getByRole('button', { name: /SKU-B.*Family: Family B/i });
    expect(siblingA).toBeInTheDocument();
    fireEvent.click(siblingB);
    fireEvent.change(within(dialog).getByLabelText(/initial quantity/i), { target: { value: '5' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /^add inventory$/i }));

    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith(
      'manual_inventory_add',
      expect.objectContaining({ p_product_id: 'product-b' }),
    ));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('success', 'Inventory record added'));
  });

  it('a failed product reload clears the earlier list and blocks Add Inventory (Goal 4 part 3)', async () => {
    render(<MemoryRouter><InventoryPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: /add inventory/i }));
    let dialog = screen.getByRole('dialog', { name: /add.*inventory/i });
    expect(await within(dialog).findByRole('button', { name: /SKU-A.*Family: Family A/i })).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: /^cancel$/i }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /add.*inventory/i })).not.toBeInTheDocument());

    // The next read of the product list fails.
    mocks.from.mockImplementation((table: string) => {
      if (table !== 'products') return query([]);
      const failing: Record<string, unknown> = {};
      for (const method of ['select', 'eq', 'order', 'range']) failing[method] = vi.fn(() => failing);
      failing.then = (resolve: (value: unknown) => void) =>
        Promise.resolve({ data: null, error: { message: 'connection reset' }, count: null }).then(resolve);
      return failing;
    });
    fireEvent.click(screen.getByRole('button', { name: /add inventory/i }));
    dialog = screen.getByRole('dialog', { name: /add.*inventory/i });

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Products could not be loaded');
    expect(within(dialog).queryByRole('button', { name: /SKU-A/i })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /SKU-B/i })).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /^add inventory$/i })).toBeDisabled();
    expect(mocks.toast).toHaveBeenCalledWith('error', 'Failed to load products. Please try again.');
    expect(mocks.rpc).not.toHaveBeenCalledWith('manual_inventory_add', expect.anything());
  });

  it('an older product read that fails late never replaces a newer good list (CodeRabbit, #1017)', async () => {
    // Every products read waits for the test, so the replies can arrive out of order.
    const releases: Array<(result: { data: unknown; error: unknown; count: number | null }) => void> = [];
    mocks.from.mockImplementation((table: string) => {
      if (table !== 'products') return query([]);
      const held = new Promise((resolve) => { releases.push(resolve); });
      const builder: Record<string, unknown> = {};
      for (const method of ['select', 'eq', 'order', 'range']) builder[method] = vi.fn(() => builder);
      builder.then = (resolve: (value: unknown) => void) => held.then(resolve);
      return builder;
    });
    render(<MemoryRouter><InventoryPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: /add inventory/i }));
    let dialog = screen.getByRole('dialog', { name: /add.*inventory/i });
    fireEvent.click(within(dialog).getByRole('button', { name: /^cancel$/i }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /add.*inventory/i })).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /add inventory/i }));
    dialog = screen.getByRole('dialog', { name: /add.*inventory/i });
    // Mount, first Add open, and second Add open each start a read.
    expect(releases).toHaveLength(3);

    // The newer read succeeds first, then the older one fails.
    releases[2]({ data: siblings, error: null, count: siblings.length });
    expect(await within(dialog).findByRole('button', { name: /SKU-A.*Family: Family A/i })).toBeInTheDocument();
    releases[1]({ data: null, error: { message: 'connection reset' }, count: null });
    releases[0]({ data: null, error: { message: 'connection reset' }, count: null });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(within(dialog).getByRole('button', { name: /SKU-B.*Family: Family B/i })).toBeInTheDocument();
    expect(within(dialog).queryByText('Products could not be loaded')).toBeNull();
    expect(mocks.toast).not.toHaveBeenCalledWith('error', 'Failed to load products. Please try again.');
  });

  it('blocks Add Inventory while a product reload is in flight (Luna, #1017)', async () => {
    let release!: (result: { data: unknown; error: unknown; count: number | null }) => void;
    let holdReads = false;
    mocks.from.mockImplementation((table: string) => {
      if (table !== 'products') return query([]);
      if (!holdReads) return query(siblings);
      const held = new Promise((resolve) => { release = resolve; });
      const builder: Record<string, unknown> = {};
      for (const method of ['select', 'eq', 'order', 'range']) builder[method] = vi.fn(() => builder);
      builder.then = (resolve: (value: unknown) => void) => held.then(resolve);
      return builder;
    });
    render(<MemoryRouter><InventoryPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: /add inventory/i }));
    let dialog = screen.getByRole('dialog', { name: /add.*inventory/i });
    expect(await within(dialog).findByRole('button', { name: /SKU-A/i })).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: /^cancel$/i }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /add.*inventory/i })).not.toBeInTheDocument());

    // Reopening reloads the list; until it lands, the earlier list must not be used.
    holdReads = true;
    fireEvent.click(screen.getByRole('button', { name: /add inventory/i }));
    dialog = screen.getByRole('dialog', { name: /add.*inventory/i });
    expect(within(dialog).getByRole('button', { name: /^add inventory$/i })).toBeDisabled();

    release({ data: siblings, error: null, count: siblings.length });
    await waitFor(() => expect(within(dialog).getByRole('button', { name: /^add inventory$/i })).not.toBeDisabled());
  });

  it('distinguishes siblings and sends exact UUID B to create_inventory_hold', async () => {
    render(<MemoryRouter><InventoryPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: /create hold/i }));
    const dialog = screen.getByRole('dialog', { name: /create.*hold/i });
    const siblingA = await within(dialog).findByRole('button', { name: /SKU-A.*Family: Family A/i });
    const siblingB = within(dialog).getByRole('button', { name: /SKU-B.*Family: Family B/i });
    expect(siblingA).toBeInTheDocument();
    fireEvent.click(siblingB);
    fireEvent.change(within(dialog).getByLabelText(/^quantity$/i), { target: { value: '3' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /^create hold$/i }));

    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith(
      'create_inventory_hold',
      expect.objectContaining({ p_product_id: 'product-b' }),
    ));
  });

  it('offers inactive products for Add Stock but not a new customer hold', async () => {
    mocks.from.mockImplementation((table: string) => table === 'products'
      ? query([siblings[0], { ...siblings[1], is_active: false }]) : query([]));
    render(<MemoryRouter><InventoryPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: /create hold/i }));
    const hold = screen.getByRole('dialog', { name: /create.*hold/i });
    expect(await within(hold).findByRole('button', { name: /SKU-A/i })).toBeInTheDocument();
    expect(within(hold).queryByRole('button', { name: /SKU-B/i })).not.toBeInTheDocument();
    fireEvent.click(within(hold).getByRole('button', { name: /^cancel$/i }));
    fireEvent.click(screen.getByRole('button', { name: /add inventory/i }));
    const add = screen.getByRole('dialog', { name: /add.*inventory/i });
    expect(await within(add).findByRole('button', { name: /SKU-B/i })).toBeInTheDocument();
  });

  it('filters the grid and phone cards by product, then Show all clears only that parameter', async () => {
    mocks.rpc.mockImplementation(async (name: string) => name === 'get_inventory_position'
      ? {
          data: [
            inventoryPosition({ is_low_stock: true }),
            inventoryPosition({ inventory_id: 'inventory-b', product_id: 'product-b', product_name: 'Product B', location: 'South' }),
          ],
          error: null,
        }
      : { data: [], error: null });
    renderInventoryAt('/inventory?product=product-a&keep=yes');

    expect(await screen.findByText('Showing one product: Product A')).toBeInTheDocument();
    for (const label of ['Total on Floor', 'Net Position', 'Planned', 'Committed', 'Delivered YTD', 'Inventory Value (price-list cost)']) {
      expect(screen.queryByText(label, { selector: 'p' })).not.toBeInTheDocument();
    }
    expect(screen.queryByText(/ACTION REQUIRED.*Need Reordering/)).not.toBeInTheDocument();
    const filteredReorderChips = screen.getAllByRole('button', { name: /Needs Reorder/ });
    expect(filteredReorderChips.some((chip) => within(chip).queryByText('1'))).toBe(false);

    const cards = screen.getByTestId('inventory-mobile-cards');
    expect(within(cards).getByText('Product A')).toBeInTheDocument();
    expect(within(cards).queryByText('Product B')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
    await waitFor(() => expect(screen.getByTestId('router-search')).toHaveTextContent('?keep=yes'));
    expect(await within(cards).findByText('Product B')).toBeInTheDocument();
    const totalOnFloorLabel = await screen.findByText('Total on Floor', { selector: 'p' });
    const summaryCards = totalOnFloorLabel.closest('div.grid');
    expect(summaryCards).not.toBeNull();
    for (const label of ['On Order', 'Total on Floor', 'Net Position', 'Planned', 'Committed', 'Delivered YTD', 'Inventory Value (price-list cost)']) {
      expect(within(summaryCards as HTMLElement).getByText(label, { selector: 'p' })).toBeInTheDocument();
    }
    expect(screen.getByText(/ACTION REQUIRED.*Need Reordering/)).toBeInTheDocument();
    const unfilteredReorderChips = screen.getAllByRole('button', { name: /Needs Reorder/ });
    await waitFor(() => expect(unfilteredReorderChips.some((chip) => within(chip).queryByText('1'))).toBe(true));
    expect(screen.queryByRole('button', { name: 'Show all' })).not.toBeInTheDocument();
  });

  // The cards and the grid as the user reads them, for one set of synthetic stock rows (#4019).
  async function summaryCardLines(rows: InventoryPositionRow[]) {
    mocks.positions = rows;
    renderInventoryAt('/inventory');
    await screen.findByText('Net Position', { selector: 'p' });
    return (label: string) => {
      const card = screen.getByText(label, { selector: 'p' }).parentElement as HTMLElement;
      return { card, lines: [...card.querySelectorAll('p')].slice(1).map((p) => p.textContent) };
    };
  }

  it('totals each unit apart, so extra pounds never hide a gallon shortage (#4019)', async () => {
    const read = await summaryCardLines([
      inventoryPosition({ inventory_unit: 'Gal', net_position: -3, quantity_on_order: 2, quantity_available: 0 }),
      inventoryPosition({ inventory_id: 'inventory-b', product_id: 'product-b', product_name: 'Product B', inventory_unit: 'Lb', net_position: 10, quantity_on_order: 8, quantity_available: 0 }),
    ]);
    expect(read('Net Position').lines).toEqual(['-3 Gal', '10 Lb']);
    expect(read('Net Position').card.querySelector('.bg-red-50')).not.toBeNull();
    expect(read('On Order').lines).toEqual(['2 Gal', '8 Lb']);
    expect(read('Planned').lines).toEqual(['0']);
  });

  it('adds one unit across products and keeps a small balance visible in cards, grid and phone cards (#4019)', async () => {
    const read = await summaryCardLines([
      inventoryPosition({ inventory_unit: 'Gal', net_position: 0.04, quantity_available: 0.04, planned_qty: 0.1 }),
      inventoryPosition({ inventory_id: 'inventory-b', product_id: 'product-b', product_name: 'Product B', inventory_unit: 'GAL', net_position: 0, quantity_available: 0, planned_qty: 0.2 }),
    ]);
    expect(read('Net Position').lines).toEqual(['0.04 Gal']);
    expect(read('Net Position').card.querySelector('.bg-emerald-50')).not.toBeNull();
    expect(read('Planned').lines).toEqual(['0.3 Gal']);
    expect(inventoryTableRow(screen.getByRole('table'), 'Product A').getAllByText('0.04')).toHaveLength(2);
    expect(within(screen.getByTestId('inventory-mobile-cards')).getByText('0.04')).toBeInTheDocument();
  });

  it('clears selected inventory rows when the product parameter changes', async () => {
    mocks.rpc.mockImplementation(async (name: string) => name === 'get_inventory_position'
      ? { data: [inventoryPosition()], error: null }
      : { data: [], error: null });
    renderInventoryAt('/inventory?product=product-a');

    const selectProduct = await screen.findByRole('checkbox', { name: 'Select Product A' });
    fireEvent.click(selectProduct);
    expect(screen.getByRole('button', { name: 'Adjust 1 Selected' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Adjust 1 Selected' })).not.toBeInTheDocument());
    expect(selectProduct).not.toBeChecked();
  });

  it('shows every product when the product parameter is absent', async () => {
    mocks.rpc.mockImplementation(async (name: string) => name === 'get_inventory_position'
      ? {
          data: [
            inventoryPosition(),
            inventoryPosition({ inventory_id: 'inventory-b', product_id: 'product-b', product_name: 'Product B', location: 'South' }),
          ],
          error: null,
        }
      : { data: [], error: null });
    renderInventoryAt('/inventory?keep=yes');

    const cards = await screen.findByTestId('inventory-mobile-cards');
    expect(within(cards).getByText('Product A')).toBeInTheDocument();
    expect(within(cards).getByText('Product B')).toBeInTheDocument();
    expect(screen.queryByText('Showing one product')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show all' })).not.toBeInTheDocument();
  });

  it('keeps an unknown product filter visible with an empty grid and Show all action', async () => {
    mocks.rpc.mockImplementation(async (name: string) => name === 'get_inventory_position'
      ? { data: [inventoryPosition()], error: null }
      : { data: [], error: null });
    renderInventoryAt('/inventory?product=missing');

    expect(await screen.findByText('Showing one product')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show all' })).toBeInTheDocument();
    expect(within(screen.getByTestId('inventory-mobile-cards')).getByText('No inventory records')).toBeInTheDocument();
  });

  it('reads only turned-off product ids on mount to label Inactive rows, not the catalog (KI-88)', async () => {
    const reads: Array<{ select: unknown; eq: unknown[] }> = [];
    mocks.from.mockImplementation((table: string) => {
      if (table !== 'products') return query([]);
      const builder = query([{ id: 'product-a' }]) as Record<string, ReturnType<typeof vi.fn>>;
      const read = { select: undefined as unknown, eq: [] as unknown[] };
      reads.push(read);
      builder.select = vi.fn((columns: unknown) => { read.select = columns; return builder; });
      builder.eq = vi.fn((...args: unknown[]) => { read.eq.push(args); return builder; });
      return builder;
    });
    mocks.rpc.mockImplementation(async (name: string) => name === 'get_inventory_position'
      ? { data: [inventoryPosition()], error: null } : { data: [], error: null });
    render(<MemoryRouter><InventoryPage /></MemoryRouter>);
    expect((await screen.findAllByText('Inactive')).length).toBeGreaterThan(0);
    // The paging helper may repeat its read to confirm the list; every read stays the narrow one.
    expect(reads.length).toBeGreaterThan(0);
    for (const read of reads) expect(read).toEqual({ select: 'id', eq: [['is_active', false]] });
  });

  it('shows the threshold hint on virtual rows while keeping real-row number controls accessible', async () => {
    mocks.positions = [
      // The database returns a virtual row only for a product with no stock record and stock on order.
      inventoryPosition({
        inventory_id: null, product_id: 'product-virtual', product_name: 'Virtual Product',
        quantity_available: 0, quantity_on_order: 20,
      }),
      inventoryPosition({ inventory_id: 'inventory-real', product_id: 'product-real', product_name: 'Real Product' }),
    ];
    renderInventoryAt('/inventory');

    const table = await screen.findByRole('table');
    // Outside edit mode every reader still sees '-' and no hint.
    expect(inventoryTableRow(table, 'Virtual Product').queryByText('No stock record yet. Set thresholds after the purchase order is received.')).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));

    const virtualRow = inventoryTableRow(table, 'Virtual Product');
    expect(virtualRow.getAllByText('No stock record yet. Set thresholds after the purchase order is received.')).toHaveLength(1);
    expect(virtualRow.queryByRole('spinbutton')).not.toBeInTheDocument();

    const realRow = inventoryTableRow(table, 'Real Product');
    const reorderInput = realRow.getByRole('spinbutton', { name: 'Reorder point for Real Product' });
    const minimumInput = realRow.getByRole('spinbutton', { name: 'Minimum stock level for Real Product' });
    expect(reorderInput).toHaveAttribute('min', '0');
    expect(reorderInput).toHaveAttribute('step', 'any');
    expect(minimumInput).toHaveAttribute('min', '0');
    expect(minimumInput).toHaveAttribute('step', 'any');
  });

  it('refuses the whole stale virtual-row batch before updating and keeps the real edit open', async () => {
    mocks.positions = [inventoryPosition({
      inventory_id: 'inventory-current',
      product_id: 'product-virtual',
      product_name: 'Current Product',
    })];
    mocks.injectedVirtualIds = ['virtual-product-virtual', 'virtual-missing'];
    renderInventoryAt('/inventory');

    const table = await screen.findByRole('table');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const realRow = inventoryTableRow(table, 'Current Product');
    const reorderInput = realRow.getByRole('spinbutton', { name: 'Reorder point for Current Product' });
    fireEvent.change(reorderInput, { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(
      'error',
      'Nothing was saved. Some changes are for products with no stock record yet. Cancel, then set thresholds after the purchase order is received.',
    ));
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.logActivity).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save (1)' })).toBeInTheDocument();
    expect(reorderInput).toHaveValue(5);
  });

  it('updates a real row and reports one successful inventory item', async () => {
    mocks.positions = [inventoryPosition({
      inventory_id: 'inventory-real',
      product_id: 'product-real',
      product_name: 'Real Product',
      min_stock_level: 4,
    })];
    mocks.inventoryUpdateData = [{ id: 'inventory-real' }];
    renderInventoryAt('/inventory');

    const table = await screen.findByRole('table');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const realRow = inventoryTableRow(table, 'Real Product');
    const reorderInput = realRow.getByRole('spinbutton', { name: 'Reorder point for Real Product' });
    const minimumInput = realRow.getByRole('spinbutton', { name: 'Minimum stock level for Real Product' });
    // Thresholds are numeric (a 2.5-gallon reorder point is valid); a negative entry is ignored.
    fireEvent.change(reorderInput, { target: { value: '2.5' } });
    fireEvent.change(reorderInput, { target: { value: '-2' } });
    fireEvent.change(minimumInput, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));

    await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1));
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({
      reorder_point: 2.5,
      min_stock_level: 0,
    }));
    expect(mocks.updateEq).toHaveBeenCalledWith('id', 'inventory-real');
    expect(mocks.toast).toHaveBeenCalledWith('success', 'Updated 1 inventory item(s)');
    expect(mocks.logActivity).toHaveBeenCalledWith(expect.objectContaining({
      description: '1 inventory item(s) updated via inline edit',
    }));
  });
});
