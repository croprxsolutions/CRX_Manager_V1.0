// T1.6 after the outside reviews: no line control opens a booking, Use feedback kept on the line (also across a
// table/cards switch), the stock unit, the hidden starting line, the bar count and a missing tier price. Fake data only.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { IDBFactory } from 'fake-indexeddb';
import NewOrder from './NewOrder';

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
  const position = (productId: string, name: string, available: number, onOrder = 0, prebooked = 0) => ({
    product_id: productId, product_name: name, quantity_available: available, quantity_prebooked: prebooked, quantity_on_order: onOrder, holds_qty: 0,
    job_holds_qty: 0, planned_qty: 0, delivered_ytd: 0, net_position: onOrder + available - prebooked, reorder_point: 0, min_stock_level: 0, is_low_stock: false, location: null,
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
        if (name === 'get_inventory_position' && H.stockReadFails.on) return Promise.resolve({ data: null, error: new Error('fake outage') });
        if (name === 'get_inventory_position') return builder([position('p-atr', 'Atrazine 4L', 300, 20, 330), position('p-zz', 'ZZ Unpriced (fake)', 40)]);
        return builder(name === 'create_direct_order_with_credit_notice' ? { order_id: 'ord-1', order_number: 'ORD-2210', warnings: [] } : []);
      },
    },
    calls,
    recent,
    toast: vi.fn(),
    navigate: vi.fn(),
    bookings: [] as unknown[],
    lookup: vi.fn(),
    stockReadFails: { on: false },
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

function renderPage(items: unknown[], customerId = 'cust-1', url = '/orders/new') {
  localStorage.setItem('crx_form_draft_new-order', JSON.stringify({ savedAt: Date.now(), data: {
    customerId, orderName: '', orderDate: '2026-12-23', customerPoNumber: '', notes: '', priceLater: false, items,
  } }));
  return render(<MemoryRouter initialEntries={[url]}><NewOrder /></MemoryRouter>);
}
// A width that can change while the page is open: the media-query listeners hear it, as in a browser.
const widthListeners = new Set<() => void>();
let width = 1280;
const atWidth = (w: number) => {
  width = w;
  window.matchMedia = ((query: string) => ({
    get matches() { return width <= Number(/max-width:\s*(\d+)px/.exec(query)?.[1] ?? Infinity); }, media: query,
    addEventListener: (_e: string, fn: () => void) => widthListeners.add(fn), removeEventListener: (_e: string, fn: () => void) => widthListeners.delete(fn),
    addListener: (fn: () => void) => widthListeners.add(fn), removeListener: (fn: () => void) => widthListeners.delete(fn),
  })) as unknown as typeof window.matchMedia;
};
const resizeTo = (w: number) => act(() => { width = w; widthListeners.forEach((fn) => fn()); });
const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
const quoted = { quote_id: 'q-9', quote_number: 'Q-1900', quote_item_id: 'qi9', price_cents: 500, unit_size: 'gal', comparable: true, not_comparable_reason: null };
const NOT_CHANGED = 'The price was not changed. Press Use again.';
const CHANGED = 'The quote changed. Check the new price.';
const priceBox = () => screen.getByRole('spinbutton', { name: 'Price per unit' });
const creates = () => H.calls.filter((c) => c.name.startsWith('create_'));
const createButton = () => screen.getAllByRole('button', { name: 'Create Order' })[0];

describe('NewOrder after the outside reviews (T1.6)', () => {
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
    H.stockReadFails.on = false;
    H.open.mockReset();
    widthListeners.clear();
    vi.spyOn(window, 'open').mockImplementation(H.open as unknown as typeof window.open);
    localStorage.clear();
    sessionStorage.clear();
    globalThis.indexedDB = new IDBFactory();
  });
  afterEach(() => {
    delete (window as { matchMedia?: unknown }).matchMedia;
    vi.restoreAllMocks();
  });

  // HIGH x3 (second outside review): the per-line booking button is gone; the blue notice is information only.
  it.each([1280, 390])('at %i: the blue notice only says the booking; no control on the line opens a tab', async (w) => {
    atWidth(w);
    renderPage([line(), glyLine]);
    const note = await screen.findByText((_t, el) => el?.getAttribute('role') === 'status' && /^This product is on open booking Q-1042\.$/.test(el.textContent ?? ''), undefined, { timeout: 3000 });
    expect(within(note).queryByRole('button')).toBeNull();
    expect(screen.queryByRole('button', { name: /Create an order for|Create order from/ })).toBeNull();
    expect(screen.queryByText(/Order it from the booking/)).toBeNull();
    fireEvent.click(createButton());
    await waitFor(() => expect(creates()).toHaveLength(1), { timeout: 3000 });
    // Finished, not only sent: a press still settling writes its saved request into the next test's storage.
    await waitFor(() => expect(H.navigate).toHaveBeenCalledWith('/orders/ord-1'), { timeout: 3000 });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(H.open).not.toHaveBeenCalled(); // the page-top banner from another PR keeps its own draw button
  });

  it('a booked line whose price differs shows the plain quote note with Use only', async () => {
    H.lookup.mockResolvedValue({ ...quoted, quote_id: 'quote-1', quote_number: 'Q-1042' });
    renderPage([line()]);
    const use = await screen.findByRole('button', { name: 'Use the quoted $5.00 for Atrazine 4L' }, { timeout: 3000 });
    const note = use.closest('[role="status"]') as HTMLElement;
    expect(within(note).getAllByRole('button')).toEqual([use]);
    expect(note).not.toHaveTextContent(/On booking|Order from the booking/);
  });

  // MED 3a (raised twice): a Use press whose note goes away before the answer (table <-> cards at 1024) is never silent.
  it.each([[1280, 900], [900, 1280]])('Use at %i, the layout switches to %i before the answer: the line says so, the price is kept', async (from, to) => {
    atWidth(from);
    H.bookings = [];
    H.lookup.mockResolvedValue(quoted);
    renderPage([line()]);
    const use = await screen.findByRole('button', { name: 'Use the quoted $5.00 for Atrazine 4L' }, { timeout: 3000 });
    const answer = deferred<unknown>();
    H.lookup.mockImplementationOnce(() => answer.promise);
    fireEvent.click(use);
    await resizeTo(to);
    await act(async () => { answer.resolve(quoted); });
    expect(await screen.findByText(NOT_CHANGED)).toBeInTheDocument();
    expect(priceBox()).toHaveValue(5.45);
    expect(screen.getByRole('button', { name: 'Use the quoted $5.00 for Atrazine 4L' })).toBeEnabled();
  });

  it('a failed check after the layout switched says so beside the Use button of the new layout (S-3)', async () => {
    atWidth(1280);
    H.bookings = [];
    H.lookup.mockResolvedValue(quoted);
    renderPage([line()]);
    const use = await screen.findByRole('button', { name: 'Use the quoted $5.00 for Atrazine 4L' }, { timeout: 3000 });
    const answer = deferred<unknown>();
    H.lookup.mockImplementationOnce(() => answer.promise);
    fireEvent.click(use);
    await resizeTo(900);
    await act(async () => { answer.reject(new Error('fake outage')); });
    expect(await screen.findByText("Couldn't check the quote. Try again.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Use the quoted $5.00 for Atrazine 4L' })).toBeEnabled();
  });

  // Sol r1 follow-up: Create pressed while Use was still checking saved the old price.
  const startCheck = async () => {
    H.bookings = [];
    H.lookup.mockResolvedValue(quoted);
    renderPage([line()]);
    const use = await screen.findByRole('button', { name: 'Use the quoted $5.00 for Atrazine 4L' }, { timeout: 3000 });
    const answer = deferred<unknown>();
    H.lookup.mockImplementationOnce(() => answer.promise);
    fireEvent.click(use);
    return answer;
  };
  it('Create is off while Use checks the price, then sends the price Use set', async () => {
    const before = creates().length;
    const answer = await startCheck();
    const waiting = screen.getAllByRole('button', { name: 'Checking price…' })[0];
    expect(waiting).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Create Order' })).toBeNull();
    fireEvent.click(waiting);
    await act(async () => { answer.resolve(quoted); });
    await waitFor(() => expect(createButton()).toBeEnabled());
    expect(priceBox()).toHaveValue(5);
    expect(creates()).toHaveLength(before);
    fireEvent.click(createButton());
    await waitFor(() => expect(creates()).toHaveLength(before + 1), { timeout: 3000 });
    expect((creates()[before].args as { p_items: unknown[] }).p_items).toEqual([expect.objectContaining({ product_id: 'p-atr', price_per_unit: 5 })]);
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('success', expect.anything()), { timeout: 3000 });
  });

  it('a failed check gives Create back with the reason on screen; nothing was sent', async () => {
    const before = creates().length;
    const answer = await startCheck();
    expect(screen.getAllByRole('button', { name: 'Checking price…' })[0]).toBeDisabled();
    await act(async () => { answer.reject(new Error('fake outage')); });
    await waitFor(() => expect(createButton()).toBeEnabled());
    expect(screen.getByText("Couldn't check the quote. Try again.")).toBeInTheDocument();
    expect(priceBox()).toHaveValue(5.45);
    expect(creates()).toHaveLength(before);
  });

  it('a check with no answer in 10 seconds has failed: Create comes back, and a late answer changes nothing', async () => {
    H.bookings = [];
    H.lookup.mockResolvedValue(quoted);
    renderPage([line()]);
    const use = await screen.findByRole('button', { name: 'Use the quoted $5.00 for Atrazine 4L' }, { timeout: 3000 });
    const answer = deferred<unknown>();
    H.lookup.mockImplementationOnce(() => answer.promise);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      fireEvent.click(use);
      await act(async () => { vi.advanceTimersByTime(9_900); });
      expect(screen.getAllByRole('button', { name: 'Checking price…' })[0]).toBeDisabled();
      await act(async () => { vi.advanceTimersByTime(200); });
      await act(async () => { vi.advanceTimersByTime(1); });
      expect(createButton()).toBeEnabled();
    } finally { vi.useRealTimers(); }
    expect(screen.getByText("Couldn't check the quote. Try again.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Use the quoted $5.00 for Atrazine 4L' })).toBeEnabled();
    await act(async () => { answer.resolve(quoted); });
    expect(priceBox()).toHaveValue(5.45);
  });

  // Create waits only while the answer could still change a price on the order.
  it.each([
    ['the order becomes a rush order', () => fireEvent.click(screen.getByRole('checkbox', { name: /price later/i }))],
    ['the line is removed', () => fireEvent.click(screen.getAllByRole('button', { name: 'Remove Atrazine 4L' })[0])],
    ['another price is typed', () => fireEvent.change(priceBox(), { target: { value: '6' } })],
  ])('Create does not wait for a running check once %s', async (_what, change) => {
    const answer = await startCheck();
    change();
    expect(createButton()).toBeEnabled();
    await act(async () => { answer.resolve(quoted); });
    expect(createButton()).toBeEnabled();
  });

  // Sol, last round (MED 8): only a line the order will send, and only the press still in force, hold Create.
  it('a check on a line with no quantity does not hold the other lines; it does once a quantity is typed', async () => {
    H.bookings = [];
    H.lookup.mockResolvedValue(quoted);
    renderPage([line({ quantity: 0, total_price: 0, profit: 0 }), glyLine]);
    const use = await screen.findByRole('button', { name: 'Use the quoted $5.00 for Atrazine 4L' }, { timeout: 3000 });
    const answer = deferred<unknown>();
    H.lookup.mockImplementationOnce(() => answer.promise);
    fireEvent.click(use);
    expect(createButton()).toBeEnabled();
    fireEvent.change(screen.getAllByRole('spinbutton', { name: 'Quantity' })[0], { target: { value: '3' } });
    expect(screen.getAllByRole('button', { name: 'Checking price…' })[0]).toBeDisabled();
    await act(async () => { answer.resolve(quoted); });
    await waitFor(() => expect(createButton()).toBeEnabled());
  });

  it('a price typed and put back during a check has cancelled that check: Create does not wait for it', async () => {
    const answer = await startCheck();
    fireEvent.change(priceBox(), { target: { value: '6' } });
    fireEvent.change(priceBox(), { target: { value: '5.45' } });
    expect(createButton()).toBeEnabled();
    await act(async () => { answer.resolve(quoted); });
    expect(priceBox()).toHaveValue(5.45);
  });

  // Sol, last round (MED 9): the answer belongs to the line and price, so a quantity typed meanwhile does not hide it.
  it('Use, a layout switch and a quantity typed before the answer: the line still says the price was not changed', async () => {
    atWidth(1280);
    const answer = await startCheck();
    await resizeTo(900);
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Quantity' }), { target: { value: '11' } });
    await act(async () => { answer.resolve(quoted); });
    expect(await screen.findByText(NOT_CHANGED)).toBeInTheDocument();
    expect(priceBox()).toHaveValue(5.45);
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Quantity' }), { target: { value: '12' } });
    await waitFor(() => expect(screen.queryByText(NOT_CHANGED)).toBeNull());
  });

  // R3 MED: two checks open across a layout switch; the older one answers last.
  it('an older check cannot replace the message of a newer one after the layout switched', async () => {
    atWidth(1280);
    H.bookings = [];
    H.lookup.mockResolvedValue(quoted);
    renderPage([line()]);
    const name = 'Use the quoted $5.00 for Atrazine 4L';
    const use = await screen.findByRole('button', { name }, { timeout: 3000 });
    const older = deferred<unknown>();
    H.lookup.mockImplementationOnce(() => older.promise);
    fireEvent.click(use);
    await resizeTo(900);
    H.lookup.mockResolvedValue({ ...quoted, price_cents: 525 });
    fireEvent.click(screen.getByRole('button', { name }));
    expect(await screen.findByText(CHANGED)).toBeInTheDocument();
    await act(async () => { older.reject(new Error('fake outage')); });
    expect(screen.getByText(CHANGED)).toBeInTheDocument();
    expect(screen.queryByText("Couldn't check the quote. Try again.")).toBeNull();
  });

  // LOW 3b: a kept message is cleared on the first change of the line's price, quantity or unit.
  it.each([
    ['quantity', () => fireEvent.change(screen.getByRole('spinbutton', { name: 'Quantity' }), { target: { value: '11' } }), () => fireEvent.change(screen.getByRole('spinbutton', { name: 'Quantity' }), { target: { value: '10' } })],
    ['price', () => fireEvent.change(priceBox(), { target: { value: '5.5' } }), () => fireEvent.change(priceBox(), { target: { value: '5.45' } })],
  ])('a kept Use message is cleared by a %s change and does not come back when it is changed back', async (_what, change, back) => {
    H.bookings = [];
    H.lookup.mockResolvedValue(quoted);
    renderPage([line()]);
    const use = await screen.findByRole('button', { name: 'Use the quoted $5.00 for Atrazine 4L' }, { timeout: 3000 });
    H.lookup.mockResolvedValue(null);
    fireEvent.click(use);
    expect(await screen.findByText(CHANGED)).toBeInTheDocument();
    change();
    await waitFor(() => expect(screen.queryByText(CHANGED)).toBeNull());
    back();
    await act(async () => {});
    expect(screen.queryByText(CHANGED)).toBeNull();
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

  // R3 LOW: the message no longer hides the booking notice.
  it('a booked line shows the quote-changed message and the booking notice together', async () => {
    H.lookup.mockResolvedValue(quoted);
    renderPage([line()]);
    const use = await screen.findByRole('button', { name: 'Use the quoted $5.00 for Atrazine 4L' }, { timeout: 3000 });
    H.lookup.mockResolvedValue(null);
    fireEvent.click(use);
    // Its own amber box, above the blue notice.
    const box = (await screen.findByText(CHANGED)).closest('[role="alert"]') as HTMLElement;
    expect(box.className).toContain('bg-amber-50');
    const booked = screen.getByText(/This product is on open booking/);
    expect(booked).toHaveTextContent('Q-1042');
    expect(box.compareDocumentPosition(booked) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // MED: stock caption.
  it('the stock caption uses the product stock unit, never the line unit; no stock unit shows the number alone', async () => {
    renderPage([line({ unit_size: '2.5 gal' }), line({ _key: 'k3', product_id: 'p-zz', product_name: 'ZZ Unpriced (fake)', price_per_unit: 2 })]);
    expect(await screen.findByText(/On Floor: 300 gal/, undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.queryByText(/300 2\.5 gal/)).toBeNull();
    expect(screen.getByText(/^On Floor: 40 ·/)).toBeInTheDocument();
  });

  // R3 HIGH: Net tells the rep what is free; stock already promised to others is not.
  it('the picker row shows On Floor and Net, and the line shows Net too; a product with no stock row shows 0', async () => {
    renderPage([line()]);
    expect(await screen.findByText('Net: -10 gal', undefined, { timeout: 3000 })).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Add products' })[0]);
    const dialog = await screen.findByRole('dialog');
    const row = within(dialog).getByRole('button', { name: /^Atrazine 4L/ });
    expect(row).toHaveTextContent('On Floor: 300');
    expect(row).toHaveTextContent('Net: -10');
    const none = within(dialog).getByRole('button', { name: /^Glyphosate 5\.5/ });
    expect(none).toHaveTextContent('On Floor: 0');
    expect(none).toHaveTextContent('Net: 0');
  });

  // R3 MED: a draft from the page before T1.6 can hold a line with a quantity and a note but no product yet.
  it('a pick that fills an old draft\'s line with no product keeps its typed quantity, at the tier price', async () => {
    renderPage([line({ _key: 'k0', product_id: '', product_name: '', quantity: 7, price_per_unit: 9, notes: 'old note', total_price: 63 })]);
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Add products' })[0]).toBeEnabled(), { timeout: 3000 });
    fireEvent.click(screen.getAllByRole('button', { name: 'Add products' })[0]);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /^Glyphosate 5\.5/ }));
    expect(screen.getByRole('spinbutton', { name: 'Quantity' })).toHaveValue(7);
    expect(screen.getByRole('spinbutton', { name: 'Price per unit' })).toHaveValue(4.25);
    // The next pick is a fresh line: nothing carries over twice.
    fireEvent.click(within(dialog).getByRole('button', { name: /^Atrazine 4L/ }));
    expect(screen.getAllByRole('spinbutton', { name: 'Quantity' }).map((box) => (box as HTMLInputElement).value)).toEqual(['7', '']);
  });

  it('with several product-less lines in an old draft, the first pick takes the one with typed entries', async () => {
    const blank = { product_id: '', product_name: '', price_per_unit: 0, total_price: 0, profit: 0 };
    renderPage([line({ ...blank, _key: 'k0', quantity: 0 }), line({ ...blank, _key: 'k1', quantity: 7, notes: 'old note' })]);
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Add products' })[0]).toBeEnabled(), { timeout: 3000 });
    fireEvent.click(screen.getAllByRole('button', { name: 'Add products' })[0]);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /^Glyphosate 5\.5/ }));
    expect(screen.getByRole('spinbutton', { name: 'Quantity' })).toHaveValue(7);
  });

  it('a failed stock read shows no stock figures, never a 0 nobody read', async () => {
    H.stockReadFails.on = true;
    renderPage([line()]);
    expect(await screen.findByText('ZZ Maker (fake)', undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.queryByText(/On Floor:|^Net:/)).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: 'Add products' })[0]);
    const row = within(await screen.findByRole('dialog')).getByRole('button', { name: /^Atrazine 4L/ });
    expect(row).not.toHaveTextContent(/On Floor|Net:/);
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

  // Item 32: the address still names the customer after a reload, and applying it cleared the draft's typed prices.
  it('a reload of a page opened from a customer keeps that customer\'s typed prices, and the order gets them', async () => {
    renderPage([line({ price_per_unit: 4.95, price_override: 4.95, total_price: 49.5 }), glyLine], 'cust-1', '/orders/new?customer_id=cust-1');
    await waitFor(() => expect(createButton()).toBeEnabled(), { timeout: 3000 });
    // The other line, whose price was not typed, stays at the customer's own tier price.
    expect(screen.getAllByRole('spinbutton', { name: 'Price per unit' }).map((box) => (box as HTMLInputElement).value)).toEqual(['4.95', '4.25']);
    fireEvent.click(createButton());
    await waitFor(() => expect(H.navigate).toHaveBeenCalledWith('/orders/ord-1'), { timeout: 3000 });
    expect(JSON.stringify(creates()[0].args)).toContain('4.95');
  });

  it('a link to another customer than the draft\'s still clears the typed prices', async () => {
    renderPage([line({ price_per_unit: 4.95, price_override: 4.95, total_price: 49.5 })], 'cust-other', '/orders/new?customer_id=cust-1');
    await waitFor(() => expect(createButton()).toBeEnabled(), { timeout: 3000 });
    expect(priceBox()).toHaveValue(5.45);
  });
});
