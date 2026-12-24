// T1.6 after the outside review, round 1: the booking opened in a new tab, the duplicate check on return, the Create
// confirm, Use feedback, the stock unit, the hidden starting line, the bar count and a missing tier price. Fake data only.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { IDBFactory } from 'fake-indexeddb';
import NewOrder from './NewOrder';
import { buildDirectArgs } from '../lib/newOrderIntent';

const H = vi.hoisted(() => {
  const products = [
    { id: 'p-gly', product_name: 'Glyphosate 5.5', manufacturer: 'ZZ Maker (fake)', unit_size: 'gal', inventory_unit: 'gal', current_cost: 3.2, tier1_price: 4.25, tier2_price: null, tier3_price: null, category: 'Herbicide', sku: 'HERB-GLY' },
    { id: 'p-atr', product_name: 'Atrazine 4L', manufacturer: 'ZZ Maker (fake)', unit_size: '2.5 gal', inventory_unit: 'gal', current_cost: 4.05, tier1_price: 5.45, tier2_price: null, tier3_price: null, category: 'Herbicide', sku: 'HERB-ATR' },
    { id: 'p-zz', product_name: 'ZZ Unpriced (fake)', manufacturer: 'ZZ Maker (fake)', unit_size: 'gal', inventory_unit: null, current_cost: 1, tier1_price: null, tier2_price: null, tier3_price: null, category: 'Adjuvant', sku: 'ADJ-ZZ' },
  ];
  const customer = { id: 'cust-1', name: 'ZZ Test Farms (fake)', farm_name: 'ZZ Test Farms (fake)', assigned_tier: 1, assigned_sales_rep: 'rep-1' };
  const reps = [{ id: 'rep-1', full_name: 'Casey (test)' }];
  const calls: Array<{ name: string; args?: unknown }> = [];
  const recent = { orders: [] as unknown[], items: [] as unknown[], reads: 0 };
  function builder(rows: unknown): unknown {
    const result = { data: rows, error: null, count: Array.isArray(rows) ? rows.length : 1 };
    const proxy: unknown = new Proxy(function () {}, {
      get(_t, prop) {
        if (prop === 'then') return (resolve: (v: unknown) => unknown) => resolve(result);
        if (prop === 'single' || prop === 'maybeSingle') return () => Promise.resolve({ data: null, error: null });
        return () => proxy;
      },
      apply: () => proxy,
    });
    return proxy;
  }
  const position = (productId: string, name: string, available: number) => ({
    product_id: productId, product_name: name, quantity_available: available, quantity_prebooked: 0, quantity_on_order: 0, holds_qty: 0,
    job_holds_qty: 0, planned_qty: 0, delivered_ytd: 0, net_position: available, reorder_point: 0, min_stock_level: 0, is_low_stock: false, location: null,
  });
  const tables: Record<string, () => unknown> = {
    products: () => products,
    customers: () => [customer],
    profile_public_view: () => reps,
    orders: () => { recent.reads += 1; return recent.orders; },
    order_items: () => recent.items,
  };
  return {
    supabase: {
      from: (table: string) => builder(tables[table]?.() ?? []),
      rpc: (name: string, args?: unknown) => {
        calls.push({ name, args });
        if (name === 'get_inventory_position') return builder([position('p-atr', 'Atrazine 4L', 300), position('p-zz', 'ZZ Unpriced (fake)', 40)]);
        return builder(name === 'create_direct_order_with_credit_notice' ? { order_id: 'ord-1', order_number: 'ORD-2210', warnings: [] } : []);
      },
    },
    calls,
    recent,
    toast: vi.fn(),
    navigate: vi.fn(),
    bookings: [] as unknown[],
    lookup: vi.fn(),
    open: vi.fn(),
  };
});

vi.mock('../lib/db', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  supabase: H.supabase,
  supabaseUntyped: H.supabase,
  assertRpcResult: (d: unknown) => d,
}));
vi.mock('../lib/costFields', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  withAdminCosts: (_t: string, rows: unknown[]) => Promise.resolve([...rows]),
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'u1', role: 'admin', full_name: 'Casey (test)' } }) }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn(), addBreadcrumb: vi.fn() } }));
vi.mock('../lib/openBookings', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchOpenBookings: () => Promise.resolve(H.bookings),
}));
vi.mock('../lib/quotePriceScreens', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchQuotePriceForLine: H.lookup,
}));
vi.mock('../lib/orderConfirmedEmail', () => ({ sendOrderConfirmedEmail: vi.fn() }));
vi.mock('../hooks/useGuardrails', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useCreditLimitCheck: () => ({ warning: null, check: () => Promise.resolve(true), dismiss: () => {} }),
}));
vi.mock('../lib/productUseTimings', () => ({ listProductUseTimingOptions: () => Promise.resolve([]) }));
vi.mock('../lib/productParents', () => ({ useProductParents: () => ({ index: new Map() }) }));
vi.mock('../components/products/CostAgeDot', () => ({ CostAgeDot: () => null }));
vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useNavigate: () => H.navigate,
}));

const line = (over: Record<string, unknown> = {}) => ({
  _key: 'k1', product_id: 'p-atr', product_name: 'Atrazine 4L', quantity: 10, price_per_unit: 5.45, unit_cost: 4.05,
  unit_size: 'gal', notes: null, profit: 14, net_margin: 25.7, total_price: 54.5, price_override: null, ...over,
});
const glyLine = line({ _key: 'k2', product_id: 'p-gly', product_name: 'Glyphosate 5.5', quantity: 4, price_per_unit: 4.25, unit_cost: 3.2, total_price: 17, profit: 4.2 });

function renderPage(items: unknown[], customerId = 'cust-1') {
  localStorage.setItem('crx_form_draft_new-order', JSON.stringify({ savedAt: Date.now(), data: {
    customerId, orderName: '', orderDate: '2026-12-23', customerPoNumber: '', notes: '', priceLater: false, items,
  } }));
  return render(<MemoryRouter initialEntries={['/orders/new']}><NewOrder /></MemoryRouter>);
}
const atWidth = (w: number) => {
  window.matchMedia = ((query: string) => ({
    matches: w <= Number(/max-width:\s*(\d+)px/.exec(query)?.[1] ?? Infinity), media: query,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {},
  })) as unknown as typeof window.matchMedia;
};
const creates = () => H.calls.filter((c) => c.name.startsWith('create_'));
const createButton = () => screen.getAllByRole('button', { name: 'Create Order' })[0];
const OPENED = 'Opened Q-1042 in a new tab. If you ordered Atrazine 4L there, remove this line so it is not ordered twice.';
const pressBookingButton = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'Create an order for Atrazine 4L from booking Q-1042 (opens in a new tab)' }, { timeout: 3000 }));
};

describe('NewOrder after the outside review, round 1 (T1.6)', () => {
  beforeEach(() => {
    H.toast.mockReset();
    H.navigate.mockReset();
    H.bookings = [{ id: 'quote-1', quote_number: 'Q-1042', status: 'sent', product_ids: ['p-atr'] }];
    H.lookup.mockReset();
    H.lookup.mockResolvedValue(null);
    H.calls.length = 0;
    H.recent.orders = [];
    H.recent.items = [];
    H.recent.reads = 0;
    H.open.mockReset();
    vi.spyOn(window, 'open').mockImplementation(H.open as unknown as typeof window.open);
    localStorage.clear();
    sessionStorage.clear();
    globalThis.indexedDB = new IDBFactory();
  });
  afterEach(() => {
    delete (window as { matchMedia?: unknown }).matchMedia;
    vi.restoreAllMocks();
  });

  // HIGH, item 1.
  it.each([1280, 390])('at %i: the booking button leaves a lasting instruction with Remove line, and the button stays', async (w) => {
    atWidth(w);
    renderPage([line(), glyLine]);
    await pressBookingButton();
    expect(H.open).toHaveBeenCalledWith('/quotes/quote-1?draw=1', '_blank', 'noopener');
    expect(await screen.findByText(OPENED)).toBeInTheDocument();
    expect(screen.queryByText(/This product is on booking/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Create an order for Atrazine 4L from booking Q-1042 (opens in a new tab)' })).toBeInTheDocument();
    const remove = screen.getByRole('button', { name: 'Remove Atrazine 4L from this order' });
    expect(remove).toHaveTextContent('Remove line');
    fireEvent.click(remove);
    await waitFor(() => expect(screen.queryByText(OPENED)).toBeNull());
    expect(screen.queryAllByRole('spinbutton', { name: 'Quantity' })).toHaveLength(1);
  });

  it('the opened state wins over the quote note', async () => {
    H.lookup.mockResolvedValue({ quote_id: 'quote-1', quote_number: 'Q-1042', quote_item_id: 'qi1', price_cents: 500, unit_size: 'gal', comparable: true, not_comparable_reason: null });
    renderPage([line(), glyLine]);
    await screen.findByText('On booking Q-1042 at $5.00; this line $5.45', undefined, { timeout: 3000 });
    await pressBookingButton();
    expect(await screen.findByText(OPENED)).toBeInTheDocument();
    expect(screen.queryByText(/On booking Q-1042 at/)).toBeNull();
  });

  // HIGH, item 2.
  it.each(['visibilitychange', 'focus'])('the duplicate check runs again on %s and names the product ordered meanwhile', async (event) => {
    renderPage([line(), glyLine]);
    await waitFor(() => expect(H.recent.reads).toBe(1), { timeout: 3000 });
    expect(screen.queryByText(/possible duplicate/)).toBeNull();
    H.recent.orders = [{ id: 'ord-0' }];
    H.recent.items = [{ product_id: 'p-atr' }];
    await act(async () => {
      if (event === 'focus') window.dispatchEvent(new Event('focus'));
      else document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(await screen.findByText('This customer ordered Atrazine 4L in the last 2 days — possible duplicate.', undefined, { timeout: 3000 })).toBeInTheDocument();
  });

  // HIGH, item 3.
  it('the bar says a line was opened on a booking, and stops when the line is removed', async () => {
    renderPage([line(), glyLine]);
    await pressBookingButton();
    expect(await screen.findByText('1 line was opened on a booking: remove it if you ordered it there.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Atrazine 4L from this order' }));
    await waitFor(() => expect(screen.queryByText(/opened on a booking/)).toBeNull());
  });

  // HIGH, item 4.
  it('Create with an opened line: one confirm, nothing sent; Remove the line removes it and the next Create has no confirm', async () => {
    renderPage([line(), glyLine]);
    await pressBookingButton();
    await waitFor(() => expect(createButton()).toBeEnabled(), { timeout: 3000 });
    fireEvent.click(createButton());
    const dialog = await screen.findByRole('alertdialog', { name: 'Order it here as well?' });
    expect(dialog).toHaveTextContent('Atrazine 4L was opened on Q-1042. Order it here as well?');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Remove the line' })).toHaveFocus());
    expect(creates()).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove the line' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(screen.queryAllByRole('spinbutton', { name: 'Quantity' })).toHaveLength(1);
    expect(creates()).toHaveLength(0);
    fireEvent.click(createButton());
    await waitFor(() => expect(creates()).toHaveLength(1), { timeout: 3000 });
    expect(screen.queryByRole('alertdialog', { name: 'Order it here as well?' })).toBeNull();
  });

  it('Order it here too sends the create once, with what an unwrapped Create sends', async () => {
    renderPage([line(), glyLine]);
    await pressBookingButton();
    await waitFor(() => expect(createButton()).toBeEnabled(), { timeout: 3000 });
    fireEvent.click(createButton());
    const dialog = await screen.findByRole('alertdialog', { name: 'Order it here as well?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Order it here too' }));
    await waitFor(() => expect(creates()).toHaveLength(1), { timeout: 3000 });
    const { p_idempotency_key: key, ...sent } = creates()[0].args as Record<string, unknown>;
    expect(key).toEqual(expect.any(String));
    const today = buildDirectArgs({ customerId: 'cust-1', orderDate: '2026-12-23', orderName: '', notes: '', customerPoNumber: '', salesmanId: 'rep-1', items: [line(), glyLine] }, 'u1');
    expect(JSON.parse(JSON.stringify(sent))).toEqual(JSON.parse(JSON.stringify(today)));
  });

  it('Esc on the confirm sends nothing and removes nothing; focus goes back to Create', async () => {
    renderPage([line(), glyLine]);
    await pressBookingButton();
    await waitFor(() => expect(createButton()).toBeEnabled(), { timeout: 3000 });
    createButton().focus(); // a real click focuses the button
    fireEvent.click(createButton());
    const dialog = await screen.findByRole('alertdialog', { name: 'Order it here as well?' });
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() => expect(createButton()).toHaveFocus());
    expect(screen.queryAllByRole('spinbutton', { name: 'Quantity' })).toHaveLength(2);
    expect(creates()).toHaveLength(0);
  });

  it('a Create with no opened line runs at once', async () => {
    renderPage([line(), glyLine]);
    await waitFor(() => expect(createButton()).toBeEnabled(), { timeout: 3000 });
    fireEvent.click(createButton());
    await waitFor(() => expect(creates()).toHaveLength(1), { timeout: 3000 });
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  // MED: Use feedback lost.
  it('a Use press whose fresh answer leaves no note still says the quote changed, until the price changes', async () => {
    H.bookings = [];
    H.lookup.mockResolvedValue({ quote_id: 'q-9', quote_number: 'Q-1900', quote_item_id: 'qi9', price_cents: 500, unit_size: 'gal', comparable: true, not_comparable_reason: null });
    renderPage([line()]);
    const use = await screen.findByRole('button', { name: 'Use the quoted $5.00 for Atrazine 4L' }, { timeout: 3000 });
    H.lookup.mockResolvedValue(null);
    fireEvent.click(use);
    expect(await screen.findByText('The quote changed. Check the new price.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Use the quoted/ })).toBeNull();
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Price per unit' }), { target: { value: '5.5' } });
    await waitFor(() => expect(screen.queryByText('The quote changed. Check the new price.')).toBeNull());
  });

  // MED: stock caption.
  it('the stock caption uses the product stock unit, never the line unit; no stock unit shows the number alone', async () => {
    renderPage([line({ unit_size: '2.5 gal' }), line({ _key: 'k3', product_id: 'p-zz', product_name: 'ZZ Unpriced (fake)', price_per_unit: 2 })]);
    expect(await screen.findByText(/300 gal in stock/, undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.queryByText(/300 2\.5 gal in stock/)).toBeNull();
    expect(screen.getByText(/· 40 in stock$/)).toBeInTheDocument();
  });

  // MED: hidden starting line.
  it('a pick that fills the hidden starting line takes only its key: quantity and notes start fresh', async () => {
    renderPage([line({ _key: 'k0', product_id: '', product_name: '', quantity: 7, price_per_unit: 9, notes: 'old note', total_price: 63 })]);
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Add products' })[0]).toBeEnabled(), { timeout: 3000 });
    fireEvent.click(screen.getAllByRole('button', { name: 'Add products' })[0]);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /^Glyphosate 5\.5/ }));
    expect(screen.getByRole('spinbutton', { name: 'Quantity' })).toHaveValue(null);
    expect(screen.getByRole('spinbutton', { name: 'Price per unit' })).toHaveValue(4.25);
  });

  // MED: bar count.
  it('the bar counts only lines that will be sent and says how many have no quantity', async () => {
    renderPage([line(), line({ _key: 'k2', product_id: 'p-gly', product_name: 'Glyphosate 5.5', quantity: 0, total_price: 0, profit: 0 })]);
    expect(await screen.findByText(/· 1 product · 1 without a quantity will not be ordered/, undefined, { timeout: 3000 })).toBeInTheDocument();
  });

  // MED: missing tier price in the picker.
  it('the picker shows No tier price for a product with no tier price', async () => {
    renderPage([line()]);
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Add products' })[0]).toBeEnabled(), { timeout: 3000 });
    fireEvent.click(screen.getAllByRole('button', { name: 'Add products' })[0]);
    const dialog = await screen.findByRole('dialog');
    const row = within(dialog).getByRole('button', { name: /^ZZ Unpriced \(fake\)/ });
    expect(row).toHaveTextContent('No tier price');
    expect(row).not.toHaveTextContent('$0.00');
  });
});
