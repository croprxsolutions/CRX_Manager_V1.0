// T1.6: "Change product" on a New Order line: one pick swaps the product in place (boards NoChg, NoAfter, NoSame).
// Fake data only.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { IDBFactory } from 'fake-indexeddb';
import NewOrder from './NewOrder';

const H = vi.hoisted(() => {
  const product = (id: string, product_name: string, unit_size: string, current_cost: number, tier1_price: number | null) =>
    ({ id, product_name, manufacturer: 'ZZ Maker (fake)', unit_size, current_cost, tier1_price, tier2_price: null, tier3_price: null, category: 'Herbicide', sku: `SKU-${id}` });
  const products = [
    product('p-gly', 'Glyphosate 5.5', 'gal', 3.2, 4.25), product('p-atr', 'Atrazine 4L', 'gal', 4.05, 5.45),
    { ...product('p-dic', 'Dicamba DGA 4', '2.5 gal', 16.9, 21.75), tier3_price: 19 }, product('p-non', 'Nameless 1', 'gal', 2, null),
    { ...product('p-blank', 'ZZ Blank Unit (fake)', '', 2, 3), inventory_unit: 'Gal' },
    { ...product('p-blanklb', 'ZZ Blank Pounds', '', 2, 3), inventory_unit: 'Lb' },
    { ...product('p-floz', 'ZZ Odd Ounces', 'Gal', 2, 3), inventory_unit: 'fl oz' },
    product('p-lb1', 'ZZ Pound One', 'lb', 2, 3), product('p-lb2', 'ZZ Pound Two', 'Lb', 2, 3),
    { ...product('p-jug', 'ZZ Jug', '2.5 gal', 2, 3), inventory_unit: 'Gal' },
    { ...product('p-each', 'ZZ Each', 'Unit', 2, 3), inventory_unit: 'Ea' },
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
  const sent: { name: string; args?: unknown }[] = [];
  return {
    supabase: {
      from: (table: string) => builder(table === 'products' ? products : table === 'customers' ? [customer] : []),
      rpc: (name: string, args?: unknown) => {
        sent.push({ name, args });
        if (name === 'get_inventory_position' && H.stock.length > 0) return H.stock.shift();
        return builder(name === 'create_direct_order_with_credit_notice' ? { order_id: 'ord-1', order_number: 'ORD-2210', warnings: [] } : []);
      },
    },
    sent,
    customer,
    role: 'admin',
    toast: vi.fn(),
    bookings: [] as unknown[],
    stock: [] as Promise<unknown>[],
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
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'u1', role: H.role, full_name: 'Casey (test)' } }) }));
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

const line = (key: string, id: string, name: string, over: Record<string, unknown> = {}) => ({ _key: key, product_id: id, product_name: name, quantity: 100,
  price_per_unit: 4.25, unit_cost: 3.2, unit_size: 'gal', notes: null, profit: 105, net_margin: 24.7, total_price: 425, price_override: null, ...over });
const GLY = line('k1', 'p-gly', 'Glyphosate 5.5');
const ATR = line('k3', 'p-atr', 'Atrazine 4L', { quantity: 60, price_per_unit: 5.25, price_override: 5.25, unit_cost: 4.05, notes: 'Split between the two north fields', total_price: 315, profit: 72 });

function renderPage(items: unknown[], priceLater = false, customerId = '') {
  localStorage.setItem('crx_form_draft_new-order', JSON.stringify({ savedAt: Date.now(), data: {
    customerId, orderName: '', orderDate: '2026-12-23', customerPoNumber: '', notes: '', priceLater, items,
  } }));
  return render(<MemoryRouter initialEntries={['/orders/new']}><NewOrder /></MemoryRouter>);
}
const changeButton = (n: number, name: string) => screen.findByRole('button', { name: `Change product on line ${n}: ${name}` });
const openChange = async (n: number, name: string) => {
  await waitFor(() => expect(screen.getAllByRole('button', { name: 'Add products' })[0]).toBeEnabled());
  fireEvent.click(await changeButton(n, name));
  return screen.findByRole('dialog', { name: `Change Product on line ${n}` });
};
const row = (dialog: HTMLElement, name: string) => within(dialog).getByRole('button', { name: new RegExp(`^${name}`) });
const boxes = (name: string) => screen.getAllByRole('spinbutton', { name }).map((b) => (b as HTMLInputElement).value);
const change = async (n: number, from: string, to: string) => {
  fireEvent.click(row(await openChange(n, from), to));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
};
const STAYS = 'Was Atrazine 4L. Quantity kept. Your typed price $5.25 is now the tier price';

describe('New Order: Change product (T1.6)', () => {
  beforeEach(() => {
    H.role = 'admin';
    H.customer.assigned_tier = 1;
    H.sent.length = 0;
    H.toast.mockReset();
    H.bookings = [];
    H.lookup.mockReset();
    H.lookup.mockResolvedValue(null);
    localStorage.clear();
    sessionStorage.clear();
    globalThis.indexedDB = new IDBFactory();
  });

  it('the picker in change mode: its title, what is kept and what changes, one pick, and the current product cannot be picked', async () => {
    renderPage([GLY, ATR]);
    const dialog = await openChange(2, 'Atrazine 4L');
    expect(dialog).toHaveTextContent('Replacing Atrazine 4L. Keeps quantity (60). Your typed price $5.25, unit size and cost will change.');
    expect(dialog).toHaveTextContent('Pick a product to change the line.');
    expect(within(dialog).queryByRole('checkbox', { name: /Keep open/ })).toBeNull();
    expect(row(dialog, 'Glyphosate 5.5')).toHaveTextContent('On order · line 1');
    const now = row(dialog, 'Atrazine 4L');
    expect(now).toHaveTextContent('This line now');
    expect(now).not.toHaveTextContent('On order');
    expect(now).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(now);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(boxes('Price per unit')).toEqual(['4.25', '5.25']);
  });

  it('a pick changes the line in place: the quantity stays, price, unit size and cost are the new product\'s', async () => {
    renderPage([GLY, ATR]);
    await change(2, 'Atrazine 4L', 'Dicamba DGA 4');
    expect(boxes('Quantity')).toEqual(['100', '60']);
    expect(boxes('Price per unit')).toEqual(['4.25', '21.75']);
    expect(boxes('Unit cost')).toEqual(['3.2', '16.9']);
    expect((screen.getAllByRole('textbox', { name: 'Unit size' })[1] as HTMLInputElement).value).toBe('2.5 gal');
    expect(screen.queryByText('Edited from tier $21.75')).toBeNull();
    expect(screen.getAllByText('$1,305.00').length).toBeGreaterThan(0);
    const quantity = screen.getAllByRole('spinbutton', { name: 'Quantity' })[1];
    await waitFor(() => expect(quantity).toHaveFocus());
    // Another unit size: amber, and the boxes point at it.
    const message = screen.getByText('Check the quantity: the unit size was gal, now 2.5 gal.').closest('[role="status"]') as HTMLElement;
    expect(message).toHaveTextContent(`${STAYS} $21.75.`);
    expect(message.className).toContain('bg-amber-50');
    expect(document.getElementById(quantity.getAttribute('aria-describedby') ?? '')).toContainElement(message);
    expect(H.toast).not.toHaveBeenCalledWith('warning', expect.anything());
  });

  it('Cancel changes nothing and hands focus back to the line\'s button', async () => {
    renderPage([GLY, ATR]);
    const dialog = await openChange(2, 'Atrazine 4L');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(boxes('Price per unit')).toEqual(['4.25', '5.25']);
    const button = await changeButton(2, 'Atrazine 4L');
    await waitFor(() => expect(button).toHaveFocus());
    expect(screen.queryByText(/^Was /)).toBeNull();
  });

  it('a product already on another line: a pop-up, and an amber line with the sum that follows that line', async () => {
    renderPage([GLY, ATR]);
    await change(2, 'Atrazine 4L', 'Glyphosate 5.5');
    expect(H.toast).toHaveBeenCalledWith('warning', "Glyphosate 5.5 is already on line 1. Line 2 now has it too. If you didn't mean this, change line 2 or remove it.");
    const message = screen.getByText('Also on line 1: 160 gal together on this order.').closest('[role="status"]') as HTMLElement;
    expect(message).toHaveTextContent(`${STAYS} $4.25.`);
    expect(message.className).toContain('bg-amber-50');
    fireEvent.change(screen.getAllByRole('spinbutton', { name: 'Quantity' })[0], { target: { value: '40' } });
    expect(screen.getByText('Also on line 1: 100 gal together on this order.')).toBeInTheDocument();
    fireEvent.change(screen.getAllByRole('textbox', { name: 'Unit size' })[0], { target: { value: '2.5 gal' } });
    expect(screen.getByText('Also on line 1 of this order.')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove Glyphosate 5.5' })[0]);
    expect(screen.queryByText(/Also on line/)).toBeNull();
    expect((screen.getByText(new RegExp('^Was Atrazine 4L')).closest('[role="status"]') as HTMLElement).className).toContain('bg-gray-50');
  });

  it('the message stays on a price edit and goes when the quantity, the unit size or the product changes', async () => {
    renderPage([ATR]);
    await change(1, 'Atrazine 4L', 'Dicamba DGA 4');
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Price per unit' }), { target: { value: '20' } });
    // The line is no longer at that tier price, so the message names no price (Sol r1 MED 10).
    expect(screen.getByText('Was Atrazine 4L. Quantity kept.')).toBeInTheDocument();
    await change(1, 'Dicamba DGA 4', 'Glyphosate 5.5');
    expect(screen.queryByText(/Was Atrazine 4L/)).toBeNull();
    expect(screen.getByText(/Was Dicamba DGA 4/)).toBeInTheDocument();
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Quantity' }), { target: { value: '61' } });
    await waitFor(() => expect(screen.queryByText(/Was Dicamba DGA 4/)).toBeNull());
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Quantity' }), { target: { value: '60' } });
    expect(screen.queryByText(/Was Dicamba DGA 4/)).toBeNull();
  });

  it('the check stays when only the order type or the customer changes; the price words follow', async () => {
    renderPage([ATR], false, 'cust-1');
    await change(1, 'Atrazine 4L', 'Dicamba DGA 4');
    const check = 'Check the quantity: the unit size was gal, now 2.5 gal.';
    const rush = screen.getByRole('checkbox', { name: /price later/i });
    fireEvent.click(rush);
    expect(screen.getByText(check)).toBeInTheDocument();
    expect(screen.getByText('Was Atrazine 4L. Quantity kept. Priced later.')).toBeInTheDocument();
    fireEvent.click(rush);
    expect(screen.getByText(`${STAYS} $21.75.`)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /clear customer/i }));
    await waitFor(() => expect(screen.getByText('Was Atrazine 4L. Quantity kept.')).toBeInTheDocument());
    expect(screen.getByText(check)).toBeInTheDocument();
  });

  it('the price words never come back untrue: a customer on another tier is chosen, then cleared', async () => {
    H.customer.assigned_tier = 3;
    renderPage([ATR]);
    await change(1, 'Atrazine 4L', 'Dicamba DGA 4');
    expect(screen.getByText(`${STAYS} $21.75.`)).toBeInTheDocument();
    const search = screen.getByRole('combobox', { name: 'Customer' });
    fireEvent.focus(search);
    fireEvent.change(search, { target: { value: 'ZZ Test' } });
    fireEvent.click(await screen.findByRole('option', { name: /ZZ Test Farms/ }, { timeout: 3000 }));
    await waitFor(() => expect(boxes('Price per unit')).toEqual(['19']));
    fireEvent.click(screen.getByRole('button', { name: /clear customer/i }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /clear customer/i })).toBeNull());
    expect(boxes('Price per unit')).toEqual(['19']);
    expect(screen.queryByText(/is now the tier price/)).toBeNull();
    expect(screen.getByText('Was Atrazine 4L. Quantity kept.')).toBeInTheDocument();
  });

  it('Create sends the new product at its own price and unit, with the quantity kept', async () => {
    renderPage([ATR], false, 'cust-1');
    await change(1, 'Atrazine 4L', 'Dicamba DGA 4');
    fireEvent.click(screen.getAllByRole('button', { name: 'Create Order' })[0]);
    await waitFor(() => expect(H.sent.some((c) => c.name === 'create_direct_order_with_credit_notice')).toBe(true), { timeout: 3000 });
    // Settled, not only sent, so nothing of this order reaches the next test.
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('success', expect.anything()), { timeout: 3000 });
    const { args } = H.sent.find((c) => c.name === 'create_direct_order_with_credit_notice')!;
    expect((args as { p_items: unknown[] }).p_items).toEqual([expect.objectContaining({
      product_id: 'p-dic', quantity: 60, price_per_unit: 21.75, unit_size: '2.5 gal' })]);
    expect(JSON.stringify(args)).not.toMatch(/p-atr|Was Atrazine|5\.25/);
  });

  it('a quoted price that arrives after the product changed never lands on the new product', async () => {
    const quoted = { quote_id: 'q-9', quote_number: 'Q-1900', quote_item_id: 'qi9', price_cents: 500, unit_size: 'gal', comparable: true, not_comparable_reason: null };
    H.lookup.mockResolvedValue(quoted);
    renderPage([ATR], false, 'cust-1');
    const use = await screen.findByRole('button', { name: 'Use the quoted $5.00 for Atrazine 4L' }, { timeout: 3000 });
    let answer = (_: unknown) => {};
    H.lookup.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    fireEvent.click(use);
    const late = answer;
    H.lookup.mockResolvedValue(null);
    await change(1, 'Atrazine 4L', 'Glyphosate 5.5');
    await act(async () => { late(quoted); });
    expect(boxes('Price per unit')).toEqual(['4.25']);
  });

  it('an older stock answer never replaces a newer one on the lines (Sol r1 MED 8)', async () => {
    const stock = (quantity_available: number) => ({ error: null, data: [{ product_id: 'p-gly', product_name: 'Glyphosate 5.5', quantity_available, quantity_prebooked: 0,
      quantity_on_order: 0, holds_qty: 0, job_holds_qty: 0, planned_qty: 0, delivered_ytd: 0, net_position: quantity_available, reorder_point: 0, min_stock_level: 0, is_low_stock: false, location: null }] });
    let older = (_: unknown) => {};
    H.stock = [new Promise((resolve) => { older = resolve; }), Promise.resolve(stock(10))];
    H.role = 'sales_rep';
    const page = renderPage([GLY]);
    await waitFor(() => expect(H.stock).toHaveLength(1));
    H.role = 'admin';
    page.rerender(<MemoryRouter initialEntries={['/orders/new']}><NewOrder /></MemoryRouter>);
    expect(await screen.findByText(/Net: 10\b/, undefined, { timeout: 3000 })).toBeInTheDocument();
    await act(async () => { older(stock(30)); });
    expect(screen.getByText(/Net: 10\b/)).toBeInTheDocument();
    expect(screen.queryByText(/Net: 30/)).toBeNull();
  });

  it('no tier price for the new product: the existing warning shows and the message names no price', async () => {
    renderPage([ATR]);
    await change(1, 'Atrazine 4L', 'Nameless 1');
    expect(screen.getByText('Nameless 1 has no tier 1 price. Type a price per unit before saving.')).toBeInTheDocument();
    expect(screen.getByText('Was Atrazine 4L. Quantity kept.')).toBeInTheDocument();
  });

  it('a rush order: Priced later and no price figure', async () => {
    renderPage([ATR], true);
    const dialog = await openChange(1, 'Atrazine 4L');
    expect(dialog).toHaveTextContent('Replacing Atrazine 4L. Keeps quantity (60). Unit size and cost will change. Priced later.');
    fireEvent.click(row(dialog, 'Glyphosate 5.5'));
    expect(await screen.findByText('Was Atrazine 4L. Quantity kept. Priced later.')).toBeInTheDocument();
  });

  it('field staff see no price words in the picker or in the message', async () => {
    H.role = 'driver';
    renderPage([ATR]);
    const dialog = await openChange(1, 'Atrazine 4L');
    expect(dialog).toHaveTextContent('Replacing Atrazine 4L. Keeps quantity (60). Unit size will change.');
    expect(dialog).not.toHaveTextContent(/price|cost|\$/i);
    fireEvent.click(row(dialog, 'Glyphosate 5.5'));
    expect(await screen.findByText('Was Atrazine 4L. Quantity kept.')).toBeInTheDocument();
  });

  // A rush order saves the number in the product's own unit, whatever was typed; live saved 10 "2.5 gal" as 10 gal.
  const JUGS = line('k1', 'p-gly', 'Glyphosate 5.5', { quantity: 10, unit_size: '2.5 gal' });
  const JUGS_NOTE = "Check the quantity: a rush order uses the product's own unit, gal, not 2.5 gal.";
  const rushBox = () => screen.getByRole('checkbox', { name: /price later/i });
  const units = () => screen.getAllByLabelText('Unit size').map((b) => (b as HTMLInputElement).value);

  it('rush ticked after a unit was typed: the line shows the product\'s own unit, keeps the number and says so; unticked, the typed unit is back', async () => {
    renderPage([JUGS], false, 'cust-1');
    await screen.findByLabelText('Unit size');
    expect(screen.queryByText(JUGS_NOTE)).toBeNull();
    fireEvent.click(rushBox());
    expect(units()).toEqual(['gal']);
    expect(screen.getByLabelText('Unit size')).toBeDisabled();
    expect(boxes('Quantity')).toEqual(['10']);
    const message = screen.getByText(JUGS_NOTE).closest('[role="status"]') as HTMLElement;
    expect(message.className).toContain('bg-amber-50');
    expect(document.getElementById(screen.getByRole('spinbutton', { name: 'Quantity' }).getAttribute('aria-describedby') ?? '')).toContainElement(message);
    fireEvent.click(rushBox());
    expect(units()).toEqual(['2.5 gal']);
    expect(screen.queryByText(JUGS_NOTE)).toBeNull();
  });

  it('a quantity typed on the rush order is in the unit shown: the message goes and the typed unit does not come back', async () => {
    renderPage([JUGS], true, 'cust-1');
    expect(await screen.findByText(JUGS_NOTE)).toBeInTheDocument();
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Quantity' }), { target: { value: '25' } });
    expect(screen.queryByText(JUGS_NOTE)).toBeNull();
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Quantity' }), { target: { value: '10' } });
    expect(screen.queryByText(JUGS_NOTE)).toBeNull();
    fireEvent.click(rushBox());
    expect(units()).toEqual(['gal']);
  });

  it('a rush order sends the product and the number only, as before', async () => {
    renderPage([JUGS], true, 'cust-1');
    await screen.findByText(JUGS_NOTE);
    fireEvent.click(screen.getAllByRole('button', { name: 'Create Order' })[0]);
    await waitFor(() => expect(H.sent.some((c) => c.name === 'create_rush_order')).toBe(true), { timeout: 3000 });
    expect((H.sent.find((c) => c.name === 'create_rush_order')!.args as { p_items: unknown[] }).p_items).toEqual([{ product_id: 'p-gly', qty: 10 }]);
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('success', expect.anything()), { timeout: 3000 });
  });

  it('no message when the unit differs only in capitals or spaces, or when none was typed', async () => {
    renderPage([{ ...JUGS, unit_size: ' Gal ' }, { ...JUGS, _key: 'k2', unit_size: null }], true, 'cust-1');
    await waitFor(() => expect(units()).toEqual(['gal', 'gal']));
    expect(screen.queryByText(/a rush order uses/)).toBeNull();
  });

  it('a product no longer in the list: no unit is shown as if it were saved, and the message says it may differ', async () => {
    renderPage([{ ...JUGS, product_id: 'p-gone', product_name: 'ZZ Gone (fake)' }], true, 'cust-1');
    expect(await screen.findByText("Check the quantity: a rush order uses the product's own unit, which may not be 2.5 gal.")).toBeInTheDocument();
    expect(units()).toEqual(['']);
  });

  it('on a rush order the messages of Change product use the units shown', async () => {
    renderPage([JUGS, ATR], true, 'cust-1');
    await change(2, 'Atrazine 4L', 'Glyphosate 5.5');
    expect(screen.getByText('Also on line 1: 70 gal together on this order.')).toBeInTheDocument();
  });

  it('Change product on a rush order asks about the unit the quantity was typed in, not the one shown', async () => {
    renderPage([JUGS], true, 'cust-1');
    await change(1, 'Glyphosate 5.5', 'Atrazine 4L');
    expect(screen.getByText('Check the quantity: the unit size was 2.5 gal, now gal.')).toBeInTheDocument();
    expect(screen.queryByText(/a rush order uses/)).toBeNull();
  });

  it('... and says nothing when the new product is sold in that typed unit', async () => {
    renderPage([JUGS], true, 'cust-1');
    await change(1, 'Glyphosate 5.5', 'Dicamba DGA 4');
    expect(screen.getByText('Was Glyphosate 5.5. Quantity kept. Priced later.')).toBeInTheDocument();
    expect(screen.queryByText(/Check the quantity/)).toBeNull();
  });

  it('a price typed for the old unit does not stay when the rush order\'s quantity moves the line to the product\'s unit', async () => {
    renderPage([{ ...JUGS, price_per_unit: 50, price_override: 50 }], true, 'cust-1');
    await screen.findByText(JUGS_NOTE);
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Quantity' }), { target: { value: '25' } });
    fireEvent.click(rushBox());
    expect(boxes('Price per unit')).toEqual(['4.25']);
    fireEvent.click(screen.getAllByRole('button', { name: 'Create Order' })[0]);
    await waitFor(() => expect(H.sent.some((c) => c.name === 'create_direct_order_with_credit_notice')).toBe(true), { timeout: 3000 });
    expect((H.sent.find((c) => c.name === 'create_direct_order_with_credit_notice')!.args as { p_items: unknown[] }).p_items)
      .toEqual([expect.objectContaining({ product_id: 'p-gly', quantity: 25, unit_size: 'gal', price_per_unit: 4.25 })]);
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('success', expect.anything()), { timeout: 3000 });
  });

  it('a typed price stays when the units are the same; rush ticked and unticked sends the line as it was', async () => {
    renderPage([{ ...JUGS, unit_size: 'Gal', price_per_unit: 4, price_override: 4 }], true, 'cust-1');
    await waitFor(() => expect(units()).toEqual(['gal']));
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Quantity' }), { target: { value: '25' } });
    fireEvent.click(rushBox());
    expect(boxes('Price per unit')).toEqual(['4']);
    expect(units()).toEqual(['Gal']);
  });

  it('a product with no unit size shows its stock unit, which is what the database saves', async () => {
    renderPage([{ ...JUGS, product_id: 'p-blank', product_name: 'ZZ Blank Unit (fake)', unit_size: 'gal' }], true, 'cust-1');
    await waitFor(() => expect(units()).toEqual(['Gal']));
    expect(screen.queryByText(/a rush order uses/)).toBeNull();
  });

  // Sol, last round (HIGH): the unit the quantity was typed in was forgotten at the second change.
  const TYPED = line('k1', 'p-gly', 'Glyphosate 5.5', { quantity: 10 });
  const typeQuantity = (value: string) => fireEvent.change(screen.getByRole('spinbutton', { name: 'Quantity' }), { target: { value } });
  const WAS_GAL = /^Check the quantity: the unit size was gal, now lb\.$/i;
  it('a second and a third change still ask about the unit the quantity was typed in', async () => {
    renderPage([TYPED]);
    await change(1, 'Glyphosate 5.5', 'ZZ Pound One');
    expect(screen.getByText(WAS_GAL)).toBeInTheDocument();
    await change(1, 'ZZ Pound One', 'ZZ Pound Two');
    expect(screen.getByText(WAS_GAL)).toBeInTheDocument();
    expect(screen.getByText(/^Was ZZ Pound One/)).toBeInTheDocument();
    await change(1, 'ZZ Pound Two', 'ZZ Pound One');
    expect(screen.getByText(WAS_GAL)).toBeInTheDocument();
  });

  it('changed back to a product in the typed unit, there is nothing to ask; the first product back too', async () => {
    renderPage([TYPED]);
    await change(1, 'Glyphosate 5.5', 'ZZ Pound One');
    await change(1, 'ZZ Pound One', 'Glyphosate 5.5');
    expect(screen.queryByText(/Check the quantity/)).toBeNull();
    await change(1, 'Glyphosate 5.5', 'Atrazine 4L');
    expect(screen.queryByText(/Check the quantity/)).toBeNull();
  });

  it('a quantity typed between two changes is in the unit then shown', async () => {
    renderPage([TYPED]);
    await change(1, 'Glyphosate 5.5', 'ZZ Pound One');
    typeQuantity('12');
    expect(screen.queryByText(/Check the quantity/)).toBeNull();
    await change(1, 'ZZ Pound One', 'ZZ Pound Two');
    expect(screen.queryByText(/Check the quantity/)).toBeNull();
    await change(1, 'ZZ Pound Two', 'Glyphosate 5.5');
    expect(screen.getByText('Check the quantity: the unit size was lb, now gal.')).toBeInTheDocument();
  });

  it('products with no package size are compared by their stock units', async () => {
    renderPage([{ ...TYPED, product_id: 'p-blank', product_name: 'ZZ Blank Unit (fake)', unit_size: null }]);
    await change(1, 'ZZ Blank Unit (fake)', 'ZZ Blank Pounds');
    expect(screen.getByText('Check the quantity: the unit size was Gal, now Lb.')).toBeInTheDocument();
    fireEvent.click(rushBox());
    expect(screen.getByText('Check the quantity: the unit size was Gal, now Lb.')).toBeInTheDocument();
    expect(screen.getByText(/^Was ZZ Blank Unit/)).toBeInTheDocument();
    fireEvent.click(rushBox());
    await change(1, 'ZZ Blank Pounds', 'Glyphosate 5.5');
    expect(screen.queryByText(/Check the quantity/)).toBeNull();
  });

  it('the question is still there in a restored draft, after another change too, and goes with an edit', async () => {
    const page = renderPage([TYPED]);
    await change(1, 'Glyphosate 5.5', 'ZZ Pound One');
    await waitFor(() => expect(localStorage.getItem('crx_form_draft_new-order')).toContain('p-lb1'), { timeout: 5000 });
    page.unmount();
    render(<MemoryRouter initialEntries={['/orders/new']}><NewOrder /></MemoryRouter>);
    expect(await screen.findByText(WAS_GAL)).toBeInTheDocument();
    await change(1, 'ZZ Pound One', 'ZZ Pound Two');
    expect(screen.getByText(WAS_GAL)).toBeInTheDocument();
    typeQuantity('80');
    await waitFor(() => expect(screen.queryByText(/Check the quantity/)).toBeNull());
  });

  // The last separate review: a unit size edit ended the question, so 10 gal could go out as 10 lb.
  const typeUnit = (value: string) => fireEvent.change(screen.getByPlaceholderText('e.g., 2.5 gal'), { target: { value } });
  it('only a quantity edit ends the question: the unit size cleared, or put back, still asks; in the typed unit there is nothing to ask', async () => {
    renderPage([TYPED]);
    await change(1, 'Glyphosate 5.5', 'ZZ Pound One');
    typeUnit('');
    expect(screen.getByText(WAS_GAL)).toBeInTheDocument();
    typeUnit('gal');
    expect(screen.queryByText(/Check the quantity/)).toBeNull();
    typeUnit('lb');
    expect(screen.getByText(WAS_GAL)).toBeInTheDocument();
    typeUnit('');
    await change(1, 'ZZ Pound One', 'Atrazine 4L');
    expect(screen.queryByText(/Check the quantity/)).toBeNull();
    await change(1, 'Atrazine 4L', 'ZZ Pound One');
    typeUnit('');
    fireEvent.click(rushBox());
    expect(screen.getByText(WAS_GAL)).toBeInTheDocument();
    typeQuantity('80');
    expect(screen.queryByText(/Check the quantity/)).toBeNull();
  });

  // Mason, 30 Dec (item 22): an emptied unit size box let the database read 10 jugs as 10 gallons, with no message.
  const JUG = { ...TYPED, product_id: 'p-jug', product_name: 'ZZ Jug', unit_size: '2.5 gal' };
  const unitBox = () => screen.getByRole('textbox', { name: 'Unit size' });
  const openJug = async () => { renderPage([JUG], false, 'cust-1'); await changeButton(1, 'ZZ Jug'); };
  const sentUnit = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Create Order' }));
    const call = () => H.sent.find((c) => c.name === 'create_direct_order_with_credit_notice');
    await waitFor(() => expect(call()).toBeDefined());
    return (call()!.args as { p_items: { quantity: number; unit_size: string | null }[] }).p_items.map((i) => [i.quantity, i.unit_size]);
  };
  // The last outside review, MED 1: the unit was forgotten when the new product's unit size matched it.
  it('changed to a product in the same unit size, the unit size cleared: it goes out in that unit, not in the stock unit', async () => {
    renderPage([TYPED], false, 'cust-1');
    await change(1, 'Glyphosate 5.5', 'ZZ Odd Ounces');
    typeUnit('');
    expect(screen.queryByText(/Check the quantity/)).toBeNull();
    fireEvent.click(rushBox());
    expect(screen.getByText('Check the quantity: the unit size was gal, now fl oz.')).toBeInTheDocument();
    fireEvent.click(rushBox());
    expect(await sentUnit()).toEqual([[10, 'Gal']]);
  });

  it('an emptied unit size box takes its unit back when it is left, so there is nothing to ask', async () => {
    await openJug();
    for (const empty of ['', ' ']) {
      fireEvent.focus(unitBox());
      typeUnit(empty);
      fireEvent.blur(unitBox());
      expect(unitBox()).toHaveValue('2.5 gal');
    }
    expect(screen.queryByText(/Check the quantity/)).toBeNull();
    typeUnit('Gal');
    fireEvent.focus(unitBox());
    typeUnit('');
    fireEvent.blur(unitBox());
    expect(unitBox()).toHaveValue('Gal');
    expect(await sentUnit()).toEqual([[10, 'Gal']]);
  });

  // A tap on Create can leave the box focused: the unit coming back later is not an edit, so no second copy of the order stays.
  it('Create pressed with the box still empty sends its unit, and leaving the box afterwards changes nothing', async () => {
    await openJug();
    fireEvent.focus(unitBox());
    typeUnit('');
    expect(unitBox()).toHaveValue('');
    const sent = sentUnit();
    fireEvent.blur(unitBox());
    expect(unitBox()).toHaveValue('2.5 gal');
    expect(await sent).toEqual([[10, '2.5 gal']]);
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('success', 'Order created successfully'), { timeout: 3000 });
    expect(H.toast).not.toHaveBeenCalledWith('warning', expect.anything());
  });

  it('the box emptied, then Rush ticked and unticked with the box never left: it shows the unit the line holds', async () => {
    await openJug();
    fireEvent.focus(unitBox());
    typeUnit('');
    fireEvent.click(rushBox());
    fireEvent.click(rushBox());
    expect(unitBox()).toHaveValue('2.5 gal');
  });

  it('a unit typed by hand, deleted key by key and still empty at Create: the unit it held is sent', async () => {
    renderPage([{ ...TYPED, unit_size: '2.5 gal' }], false, 'cust-1');
    await changeButton(1, 'Glyphosate 5.5');
    fireEvent.focus(unitBox());
    for (const left of ['2.5', '2', '']) typeUnit(left);
    expect(await sentUnit()).toEqual([[10, '2.5 gal']]);
  });

  it('an older draft whose box is empty goes out as the product\'s own unit size', async () => {
    renderPage([{ ...JUG, unit_size: null }], false, 'cust-1');
    await changeButton(1, 'ZZ Jug');
    expect(await sentUnit()).toEqual([[10, '2.5 gal']]);
  });

  it('a quantity typed while the box is empty is in the product\'s own unit size, whatever is touched next', async () => {
    await openJug();
    typeUnit('');
    typeQuantity('12');
    typeUnit(' ');
    expect(screen.queryByText(/Check the quantity/)).toBeNull();
    await change(1, 'ZZ Jug', 'Glyphosate 5.5');
    expect(screen.getByText('Check the quantity: the unit size was 2.5 gal, now gal.')).toBeInTheDocument();
  });

  it('a unit size typed by hand asks about the quantity until it is edited, and is what is sent', async () => {
    await openJug();
    typeUnit('Gal');
    expect(screen.getByText('Check the quantity: the unit size was 2.5 gal, now Gal.')).toBeInTheDocument();
    typeUnit('2.5 gal');
    expect(screen.queryByText(/Check the quantity/)).toBeNull();
    typeUnit('Gal');
    typeQuantity('25');
    expect(screen.queryByText(/Check the quantity/)).toBeNull();
    expect(await sentUnit()).toEqual([[25, 'Gal']]);
  });

  it('a quantity typed on a rush order with the box empty is in the unit shown there, also as a normal order again', async () => {
    await openJug();
    typeUnit('');
    fireEvent.click(rushBox());
    expect(units()).toEqual(['Gal']);
    typeQuantity('25');
    fireEvent.click(rushBox());
    expect(await sentUnit()).toEqual([[25, 'Gal']]);
  });

  it('a product with no unit size of its own still sends none: the database fills in its stock unit', async () => {
    renderPage([{ ...TYPED, product_id: 'p-blank', product_name: 'ZZ Blank Unit (fake)', unit_size: null }], false, 'cust-1');
    await changeButton(1, 'ZZ Blank Unit (fake)');
    expect(await sentUnit()).toEqual([[10, null]]);
  });

  it('a changed line whose unit size is then typed by hand still says what a rush order uses', async () => {
    renderPage([TYPED]);
    await change(1, 'Glyphosate 5.5', 'Atrazine 4L');
    typeUnit('2.5 gal');
    fireEvent.click(rushBox());
    expect(screen.getByText(/^Check the quantity: a rush order uses the product's own unit, gal, not 2\.5 gal\.$/i)).toBeInTheDocument();
  });

  it('a draft line whose product is no longer in the catalog: its total follows the quantity and price it sends', async () => {
    renderPage([{ ...TYPED, product_id: 'p-gone', product_name: 'ZZ Gone', price_per_unit: 5, unit_cost: 3, total_price: 50, profit: 20 }]);
    fireEvent.change(await screen.findByRole('spinbutton', { name: 'Quantity' }), { target: { value: '100' } });
    expect(screen.getAllByText('$500.00').length).toBeGreaterThan(0);
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Price per unit' }), { target: { value: '7' } });
    expect(screen.getAllByText('$700.00').length).toBeGreaterThan(0);
  });

  it('a line with no quantity yet asks nothing, whatever is typed after the change', async () => {
    renderPage([{ ...TYPED, quantity: 0 }]);
    await change(1, 'Glyphosate 5.5', 'ZZ Pound One');
    expect(screen.queryByText(/Check the quantity/)).toBeNull();
    typeQuantity('80');
    expect(screen.queryByText(/Check the quantity/)).toBeNull();
  });

  it('what is asked is never sent with the order', async () => {
    renderPage([TYPED], false, 'cust-1');
    await change(1, 'Glyphosate 5.5', 'ZZ Pound One');
    fireEvent.click(screen.getAllByRole('button', { name: 'Create Order' })[0]);
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('success', expect.anything()), { timeout: 3000 });
    const { args } = H.sent.find((c) => c.name === 'create_direct_order_with_credit_notice')!;
    expect(Object.keys((args as { p_items: object[] }).p_items[0]).sort()).toEqual(['price_per_unit', 'product_id', 'product_name', 'quantity', 'unit_cost', 'unit_size']);
  });

  // Sol, last round (MED 3): the database saves a rush line in the stock unit, and refuses a package label that is another unit.
  it('a rush order for a product packaged in another unit than it is stocked in shows the stock unit and says it cannot be saved', async () => {
    renderPage([{ ...TYPED, product_id: 'p-jug', product_name: 'ZZ Jug', unit_size: '2.5 gal' }], true, 'cust-1');
    const refused = "ZZ Jug can't be on a rush order: its unit size is 2.5 gal, but it is stocked in Gal. Make it a normal order, with the quantity and unit size in Gal.";
    expect(await screen.findByText(refused)).toBeInTheDocument();
    expect(units()).toEqual(['Gal']);
    fireEvent.click(rushBox());
    expect(screen.queryByText(refused)).toBeNull();
    expect(units()).toEqual(['2.5 gal']);
  });

  it('Ea and Unit are one unit, as in the database: no message, and a typed price stays when the rush quantity is edited', async () => {
    renderPage([{ ...TYPED, product_id: 'p-each', product_name: 'ZZ Each', unit_size: 'Unit', price_per_unit: 2.5, price_override: 2.5 }], true, 'cust-1');
    await waitFor(() => expect(units()).toEqual(['Ea']));
    expect(screen.queryByText(/a rush order|Check the quantity/)).toBeNull();
    typeQuantity('12');
    fireEvent.click(rushBox());
    expect(boxes('Price per unit')).toEqual(['2.5']);
  });

  it('the draft keeps the changed line and, of the change itself, only the unit the quantity was typed in', async () => {
    renderPage([ATR]);
    await change(1, 'Atrazine 4L', 'Dicamba DGA 4');
    await waitFor(() => expect(localStorage.getItem('crx_form_draft_new-order')).toContain('p-dic'), { timeout: 5000 });
    const saved = localStorage.getItem('crx_form_draft_new-order') ?? '';
    expect(saved).not.toMatch(/Was Atrazine|p-atr/);
    expect(Object.keys(JSON.parse(saved).data.items[0]).sort()).toEqual([...Object.keys(ATR), 'typed_unit'].sort());
    expect(JSON.parse(saved).data.items[0].typed_unit).toBe('gal');
  });
});
