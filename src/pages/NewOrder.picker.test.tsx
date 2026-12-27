// T1.6: New Order adds lines through the quote page's product picker, kept open for several picks. Fake data only.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { IDBFactory } from 'fake-indexeddb';
import NewOrder from './NewOrder';

const H = vi.hoisted(() => {
  const products = [
    { id: 'p-gly', product_name: 'Glyphosate 5.5', manufacturer: 'ZZ Maker (fake)', unit_size: 'gal', current_cost: 3.2, tier1_price: 4.25, tier2_price: null, tier3_price: null, category: 'Herbicide', sku: 'HERB-GLY' },
    { id: 'p-atr', product_name: 'Atrazine 4L', manufacturer: 'ZZ Maker (fake)', unit_size: 'gal', current_cost: 4.05, tier1_price: 5.45, tier2_price: null, tier3_price: null, category: 'Herbicide', sku: 'HERB-ATR' },
  ];
  const customer = { id: 'cust-1', name: 'ZZ Test Farms (fake)', farm_name: 'ZZ Test Farms (fake)', assigned_tier: 1, assigned_sales_rep: null };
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
  return {
    supabase: {
      from: (table: string) => builder(table === 'products' ? products : table === 'customers' ? [customer] : []),
      rpc: () => builder([]),
    },
    toast: vi.fn(),
    bookings: [] as unknown[],
    lookup: vi.fn(),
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
vi.mock('../lib/productUseTimings', () => ({ listProductUseTimingOptions: () => Promise.resolve([]) }));
vi.mock('../lib/productParents', () => ({ useProductParents: () => ({ index: new Map() }) }));
vi.mock('../components/products/CostAgeDot', () => ({ CostAgeDot: () => null }));

function renderPage(draftItems?: unknown[], customerId = '') {
  if (draftItems) {
    localStorage.setItem('crx_form_draft_new-order', JSON.stringify({ savedAt: Date.now(), data: {
      customerId, orderName: '', orderDate: '2026-12-23', customerPoNumber: '', notes: '', priceLater: false, items: draftItems,
    } }));
  }
  return render(<MemoryRouter initialEntries={['/orders/new']}><NewOrder /></MemoryRouter>);
}

const atrazineLine = { _key: 'k1', product_id: 'p-atr', product_name: 'Atrazine 4L', quantity: 10, price_per_unit: 5.45, unit_cost: 4.05,
  unit_size: 'gal', notes: null, profit: 14, net_margin: 25.7, total_price: 54.5, price_override: null };

const openPicker = async () => {
  await waitFor(() => expect(screen.getAllByRole('button', { name: 'Add products' })[0]).toBeEnabled());
  fireEvent.click(screen.getAllByRole('button', { name: 'Add products' })[0]);
  return screen.findByRole('dialog');
};
const pick = (dialog: HTMLElement, name: string) =>
  fireEvent.click(within(dialog).getByRole('button', { name: new RegExp(`^${name}`) }));
const quantities = () => screen.queryAllByRole('spinbutton', { name: 'Quantity' });

describe('NewOrder picker (T1.6)', () => {
  beforeEach(() => {
    H.toast.mockReset();
    H.bookings = [];
    H.lookup.mockReset();
    H.lookup.mockResolvedValue(null);
    localStorage.clear();
    sessionStorage.clear();
    globalThis.indexedDB = new IDBFactory();
  });

  it('shows the empty state with no starting line drawn', async () => {
    renderPage();
    expect(await screen.findByText('No products yet')).toBeInTheDocument();
    expect(screen.getByText('Search the catalog, filter by manufacturer or type, and keep the picker open to add several in one go.')).toBeInTheDocument();
    expect(screen.getByText('Tip: arrow keys move through results, Enter adds.')).toBeInTheDocument();
    expect(quantities()).toHaveLength(0);
  });

  it('lists products A to Z; the first pick fills the empty line, the second appends, and the picker stays open', async () => {
    renderPage();
    const dialog = await openPicker();
    const rows = within(dialog).getAllByRole('button').filter((b) => /^(Atrazine|Glyphosate)/.test(b.textContent ?? ''));
    expect(rows.map((r) => r.textContent?.slice(0, 7))).toEqual(['Atrazin', 'Glyphos']);
    pick(dialog, 'Glyphosate 5.5');
    expect(quantities()).toHaveLength(1);
    pick(dialog, 'Atrazine 4L');
    expect(quantities()).toHaveLength(2);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /^Glyphosate 5\.5/ })).toHaveTextContent('On order · line 1');
  });

  it('with Keep open off, a pick closes the picker', async () => {
    renderPage();
    const dialog = await openPicker();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Keep open/ }));
    pick(dialog, 'Atrazine 4L');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(quantities()).toHaveLength(1);
  });

  it('a repeat pick that fills an old draft\'s empty line above names both lines where they are now', async () => {
    const typed = { ...atrazineLine, _key: 'k2', product_id: '', product_name: '', quantity: 7, price_per_unit: 0, total_price: 0, profit: 0 };
    const glyLine = { ...atrazineLine, _key: 'k3', product_id: 'p-gly', product_name: 'Glyphosate 5.5', price_per_unit: 4.25 };
    renderPage([atrazineLine, typed, glyLine]);
    const dialog = await openPicker();
    pick(dialog, 'Glyphosate 5.5');
    expect(quantities().map((box) => (box as HTMLInputElement).value)).toEqual(['10', '7', '10']);
    expect(within(dialog).getByRole('status')).toHaveTextContent('Glyphosate 5.5 is already on line 3: added again as line 2.');
  });

  it('with Keep open off, a repeat pick says so in a pop-up message, because the picker is closed', async () => {
    renderPage([atrazineLine]);
    const dialog = await openPicker();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Keep open to add several' }));
    pick(dialog, 'Atrazine 4L');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(H.toast).toHaveBeenCalledWith('info', 'Atrazine 4L is already on line 1: added again as line 2. Change one quantity or remove a line if that was a slip.');
  });

  it('with Keep open on, a repeat pick shows its line in the picker and no pop-up', async () => {
    renderPage([atrazineLine]);
    pick(await openPicker(), 'Atrazine 4L');
    expect(H.toast).not.toHaveBeenCalledWith('info', expect.stringContaining('already on line'));
  });

  it('a repeat pick adds a second line and the status names both line numbers', async () => {
    renderPage([atrazineLine]);
    const dialog = await openPicker();
    expect(within(dialog).getByRole('status')).toHaveTextContent('Picking a product that is already on the order adds a second line and says so here.');
    pick(dialog, 'Atrazine 4L');
    expect(quantities()).toHaveLength(2);
    expect(within(dialog).getByRole('status')).toHaveTextContent('Atrazine 4L is already on line 1: added again as line 2. Change one quantity or remove a line if that was a slip.');
    expect(within(dialog).getByRole('button', { name: /^Atrazine 4L/ })).toHaveTextContent('On order · line 2');
  });

  it('the footer counts lines with a product and shows the total; Done moves focus to the first new Quantity', async () => {
    renderPage([atrazineLine]);
    const dialog = await openPicker();
    expect(within(dialog).getByText(/1 line/)).toHaveTextContent('1 line on this order · $54.50');
    pick(dialog, 'Glyphosate 5.5');
    pick(dialog, 'Atrazine 4L');
    expect(within(dialog).getByText(/3 lines/)).toHaveTextContent('3 lines on this order · $54.50');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(quantities()[1]));
  });

  it('Done with nothing added hands focus back to Add products', async () => {
    renderPage([atrazineLine]);
    const dialog = await openPicker();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add products' })));
  });

  it('a picked line is built from the product: tier price, catalog cost and unit size', async () => {
    renderPage();
    const dialog = await openPicker();
    pick(dialog, 'Glyphosate 5.5');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('spinbutton', { name: 'Price per unit' })).toHaveValue(4.25);
    expect(screen.getByDisplayValue('gal')).toBeInTheDocument();
    expect(screen.getByDisplayValue('3.2')).toBeInTheDocument();
  });

  it('booking: row tags read On booking then On order; the line gets the blue notice tied to its Qty and Price', async () => {
    H.bookings = [{ id: 'quote-1', quote_number: 'Q-1042', status: 'sent', product_ids: ['p-gly'] }];
    const glyLine = { ...atrazineLine, _key: 'k2', product_id: 'p-gly', product_name: 'Glyphosate 5.5', price_per_unit: 4.25 };
    renderPage([atrazineLine, glyLine], 'cust-1');
    const note = await screen.findByText(/This product is on open booking/);
    const notice = note.closest('[id]')!;
    expect(notice.id).toMatch(/^order-line-notice-/);
    expect(notice).toHaveTextContent(/^This product is on open booking Q-1042\.$/);
    expect(within(notice as HTMLElement).queryByRole('button')).toBeNull();
    expect(screen.getAllByText(/This product is on open booking/)).toHaveLength(1);
    expect(quantities()[1]).toHaveAttribute('aria-describedby', notice.id);
    expect(screen.getAllByRole('spinbutton', { name: 'Price per unit' })[1]).toHaveAttribute('aria-describedby', notice.id);
    expect(quantities()[0]).not.toHaveAttribute('aria-describedby');

    const dialog = await openPicker();
    const tags = within(within(dialog).getByRole('button', { name: /^Glyphosate 5\.5/ })).getAllByText(/^On (booking|order)/).map((t) => t.textContent);
    expect(tags).toEqual(['On booking Q-1042', 'On order · line 2']);
    expect(within(dialog).getByRole('button', { name: /^Atrazine 4L/ })).not.toHaveTextContent('On booking');
  });

  it('the customer banner keeps its same-tab booking button', async () => {
    H.bookings = [{ id: 'quote-1', quote_number: 'Q-1042', status: 'sent', product_ids: [] }];
    renderPage([atrazineLine], 'cust-1');
    expect(await screen.findByRole('button', { name: /^(Draw from booking|Create order from) Q-1042$/ })).toBeInTheDocument();
    expect(screen.queryByText(/This product is on open booking/)).toBeNull();
  });

  // Fix round 1 (I-1): a wrong first pick can be removed; the page goes back to its fresh state, draft included.
  it.each([1280, 390])('at %i: removing the only line brings back the empty state, no toast, and a fresh draft line', async (w) => {
    window.matchMedia = ((query: string) => ({
      matches: w <= Number(/max-width:\s*(\d+)px/.exec(query)?.[1] ?? Infinity), media: query,
      addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {},
    })) as unknown as typeof window.matchMedia;
    try {
      renderPage();
      const dialog = await openPicker();
      pick(dialog, 'Atrazine 4L');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(w < 1024 ? screen.getByRole('article', { name: 'Line 1: Atrazine 4L' }) : screen.getByRole('table')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Remove Atrazine 4L' }));
      expect(await screen.findByText('No products yet')).toBeInTheDocument();
      expect(quantities()).toHaveLength(0);
      expect(H.toast).not.toHaveBeenCalledWith('error', 'Cannot remove last item');
      await waitFor(() => {
        const saved = JSON.parse(localStorage.getItem('crx_form_draft_new-order') ?? 'null');
        expect(saved?.data.items.map(({ _key, ...rest }: { _key: string }) => rest)).toEqual([{
          product_id: '', product_name: '', quantity: 0, price_per_unit: 0, price_override: null, unit_cost: 0,
          unit_size: null, notes: null, profit: 0, net_margin: 0, total_price: 0,
        }]);
      });
    } finally {
      delete (window as { matchMedia?: unknown }).matchMedia;
    }
  });

  it('the Order Items heading counts the lines with a product', async () => {
    renderPage([atrazineLine]);
    expect(await screen.findByRole('heading', { name: 'Order Items · 1 product' })).toBeInTheDocument();
    const dialog = await openPicker();
    pick(dialog, 'Glyphosate 5.5');
    expect(screen.getByRole('heading', { name: 'Order Items · 2 products' })).toBeInTheDocument();
  });

  // Ruling R67: a booked line whose quote is in another unit shows the blue booking notice, not the grey note.
  it('booking plus a "different unit" quote: the blue notice, and no grey note', async () => {
    H.bookings = [{ id: 'quote-1', quote_number: 'Q-1042', status: 'sent', product_ids: ['p-atr'] }];
    H.lookup.mockResolvedValue({ quote_id: 'quote-1', quote_number: 'Q-1042', quote_item_id: 'qi1', price_cents: 1300, unit_size: '2.5 gal', comparable: false, not_comparable_reason: 'different_unit' });
    renderPage([atrazineLine], 'cust-1');
    expect(await screen.findByText(/This product is on open booking/)).toBeInTheDocument();
    await waitFor(() => expect(H.lookup).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByText(/This product is on open booking/)).toHaveTextContent('Q-1042');
    expect(screen.queryByText(/different unit, not compared/)).toBeNull();
  });

  // M-2: the picker tag names the same booking as the line's notice when two bookings list the product.
  it('two bookings list the product: the tag and the notice both name the one the quote lookup picks', async () => {
    H.bookings = [
      { id: 'quote-1', quote_number: 'Q-1001', status: 'sent', product_ids: ['p-atr'] },
      { id: 'quote-2', quote_number: 'Q-1002', status: 'sent', product_ids: ['p-atr'] },
    ];
    H.lookup.mockResolvedValue({ quote_id: 'quote-2', quote_number: 'Q-1002', quote_item_id: 'qi2', price_cents: 545, unit_size: 'gal', comparable: true, not_comparable_reason: null });
    renderPage([atrazineLine], 'cust-1');
    await waitFor(() => expect(screen.getByText(/This product is on open booking/)).toHaveTextContent('This product is on open booking Q-1002.'));
    const dialog = await openPicker();
    expect(within(dialog).getByRole('button', { name: /^Atrazine 4L/ })).toHaveTextContent('On booking Q-1002');
  });

  // Fix round 2 (Luna r1).
  it('at 390: the phone bar shows the profit too', async () => {
    window.matchMedia = ((query: string) => ({
      matches: 390 <= Number(/max-width:\s*(\d+)px/.exec(query)?.[1] ?? Infinity), media: query,
      addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {},
    })) as unknown as typeof window.matchMedia;
    try {
      renderPage([atrazineLine]);
      const bar = await screen.findByTestId('order-bottom-bar');
      expect(bar).toHaveTextContent('Profit');
      expect(bar).toHaveTextContent('$14.00');
    } finally {
      delete (window as { matchMedia?: unknown }).matchMedia;
    }
  });

  it('price-later mode: the picker footer says Priced later and shows no dollar total', async () => {
    renderPage([atrazineLine]);
    fireEvent.click(await screen.findByRole('checkbox', { name: /Ship now, price later/ }));
    const dialog = await openPicker();
    const footer = within(dialog).getByText(/1 line/);
    expect(footer).toHaveTextContent('1 line on this order · Priced later');
    expect(footer).not.toHaveTextContent('$');
  });

  it('reopening the picker starts with a clean search', async () => {
    renderPage([atrazineLine]);
    let dialog = await openPicker();
    fireEvent.change(within(dialog).getByLabelText('Search products'), { target: { value: 'Atra' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    dialog = await openPicker();
    expect(within(dialog).getByLabelText('Search products')).toHaveValue('');
  });

  // R2-2: a Use answer that lands just before a pick or a remove, in the same batch, is kept (lines set from the latest list).
  const QUOTE_500 = { quote_id: 'q-9', quote_number: 'Q-1900', quote_item_id: 'qi9', price_cents: 500, unit_size: 'gal', comparable: true, not_comparable_reason: null };
  const pressUseThen = async (other: () => void) => {
    H.lookup.mockResolvedValue(QUOTE_500);
    const use = await screen.findByRole('button', { name: 'Use the quoted $5.00 for Atrazine 4L' }, { timeout: 3000 });
    let answer: (v: unknown) => void = () => {};
    H.lookup.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    fireEvent.click(use);
    await act(async () => {
      answer(QUOTE_500);
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
      other();
    });
  };

  it('R2-2: a Use answer and a pick in one batch: the price is applied and the new line is added', async () => {
    renderPage([atrazineLine], 'cust-1');
    const dialog = await openPicker();
    await pressUseThen(() => pick(dialog, 'Glyphosate 5.5'));
    expect(quantities()).toHaveLength(2);
    expect(screen.getAllByRole('spinbutton', { name: 'Price per unit' }).map((b) => (b as HTMLInputElement).value)).toEqual(['5', '4.25']);
    expect(screen.queryByText(/Quoted \$5\.00/)).toBeNull();
  });

  it('R2-2: a Use answer and a remove of another line in one batch: the price is applied and the line is removed', async () => {
    renderPage([atrazineLine, { ...atrazineLine, _key: 'k2', product_id: 'p-gly', product_name: 'Glyphosate 5.5', price_per_unit: 4.25, unit_cost: 3.2 }], 'cust-1');
    await pressUseThen(() => fireEvent.click(screen.getAllByRole('button', { name: 'Remove Glyphosate 5.5' })[0]));
    expect(quantities()).toHaveLength(1);
    expect(screen.getAllByRole('spinbutton', { name: 'Price per unit' }).map((b) => (b as HTMLInputElement).value)).toEqual(['5']);
    expect(screen.queryByText(/Quoted \$5\.00/)).toBeNull();
  });
});
