// T1.4 on New Order: the quote-price note and "Use $X" on a line. Advisory only: nothing is asked or saved, the
// create unchanged. Fake data only.
import { cantTell } from '../test-utils/priceMismatchSample';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { IDBFactory } from 'fake-indexeddb';
import NewOrder from './NewOrder';
import { buildDirectArgs } from '../lib/newOrderIntent';

const H = vi.hoisted(() => {
  const customer = { id: 'cust-1', name: 'ZZ Test Farms (fake)', farm_name: 'ZZ Test Farms (fake)', assigned_tier: 1, assigned_sales_rep: 'rep-1' };
  const reps = [{ id: 'rep-1', full_name: 'Casey (test)' }];
  const calls: Array<{ name: string; args?: unknown }> = [];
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
      from: (table: string) => builder(table === 'customers' ? [customer] : table === 'profile_public_view' ? reps : []),
      rpc: (name: string, args?: unknown) => {
        calls.push({ name, args });
        if (name === 'create_direct_order_with_credit_notice' && H.loseReply.next) { H.loseReply.next = false; return Promise.reject(new TypeError('Failed to fetch')); }
        if (name === 'create_direct_order_with_credit_notice' && H.otherReceipt.next) {
          H.otherReceipt.next = false;
          return Promise.resolve({ data: null, error: { message: 'IDEMPOTENCY_INTENT_MISMATCH', details: JSON.stringify({ operation: 'create_direct_order', result: { order_id: 'ord-other' } }) } });
        }
        return builder(name === 'create_direct_order_with_credit_notice' ? { order_id: 'ord-1', order_number: 'ORD-2210', warnings: [] } : []);
      },
    },
    calls,
    loseReply: { next: false },
    otherReceipt: { next: false },
    toast: vi.fn(),
    navigate: vi.fn(),
    role: 'admin',
    lookup: vi.fn(),
    saveReasons: vi.fn(() => Promise.resolve(true)),
  };
});

vi.mock('../lib/db', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  supabase: H.supabase,
  supabaseUntyped: H.supabase,
  assertRpcResult: (d: unknown) => d,
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'u1', role: H.role, full_name: 'Casey (test)' } }) }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn(), addBreadcrumb: vi.fn() } }));
vi.mock('../lib/orderConfirmedEmail', () => ({ sendOrderConfirmedEmail: vi.fn() }));
vi.mock('../hooks/useGuardrails', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useCreditLimitCheck: () => ({ warning: null, check: () => Promise.resolve(true), dismiss: () => {} }),
}));
vi.mock('../lib/openBookings', () => ({ fetchOpenBookings: () => Promise.resolve([]) }));
vi.mock('../lib/quotePriceScreens', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchQuotePriceForLine: H.lookup,
  trySaveOrderLineReasons: H.saveReasons,
}));
vi.mock('../components/customers/CustomerSearchPicker', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  default: ({ onSelect }: { onSelect: (c: Record<string, unknown>) => void }) => (
    <button type="button" onClick={() => onSelect({ id: 'cust-2', name: 'YY Test Farms (fake)', farm_name: 'YY Test Farms (fake)', assigned_tier: 1 })}>Pick another customer</button>
  ),
}));
vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useNavigate: () => H.navigate,
}));

const QUOTE = { quote_id: 'q1', quote_number: 'Q-1042', quote_item_id: 'qi1', price_cents: 850, unit_size: 'gal', comparable: true, not_comparable_reason: null };
const line = (price: number, quantity = 50) => ({
  _key: 'k1', product_id: 'prod-1', product_name: 'Clethodim 2EC', quantity, price_per_unit: price, unit_cost: 6.1,
  unit_size: 'gal', notes: null, profit: 0, net_margin: 0, total_price: price * 50, price_override: null,
});

function renderWithDraft(price: number, quantity = 50, draftId?: string) {
  localStorage.setItem('crx_form_draft_new-order', JSON.stringify({ savedAt: Date.now(), data: {
    draftId, customerId: 'cust-1', orderName: '', orderDate: '2026-12-23', customerPoNumber: '', notes: '', priceLater: false,
    items: [line(price, quantity)],
  } }));
  return render(<MemoryRouter initialEntries={['/orders/new']}><NewOrder /></MemoryRouter>);
}

const creates = () => H.calls.filter((c) => c.name.startsWith('create_'));
const pressCreate = async () => {
  await waitFor(() => expect(screen.getByRole('button', { name: 'Create Order' })).toBeEnabled(), { timeout: 3000 });
  fireEvent.click(screen.getByRole('button', { name: 'Create Order' }));
};

describe('NewOrder price mismatch (T1.4)', () => {
  beforeEach(() => {
    H.navigate.mockReset();
    H.toast.mockReset();
    H.lookup.mockReset();
    H.lookup.mockResolvedValue(QUOTE);
    H.role = 'admin';
    H.calls.length = 0;
    H.loseReply.next = false;
    H.otherReceipt.next = false;
    localStorage.clear();
    sessionStorage.clear();
    globalThis.indexedDB = new IDBFactory();
  });

  it('I4: a nonsense price (cents past a safe integer) renders with no note and no throw', async () => {
    renderWithDraft(1e14);
    await waitFor(() => expect(H.lookup).toHaveBeenCalled(), { timeout: 3000 });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByRole('button', { name: 'Create Order' })).toBeInTheDocument();
    expect(screen.queryByText(/Quoted \$8\.50/)).toBeNull();
    expect(screen.queryByText(/differs? from the quote/)).toBeNull();
  });

  it('M1: a line with quantity 0 keeps its note but is not counted', async () => {
    renderWithDraft(7.25, 0);
    await screen.findByText('Quoted $8.50 on Q-1042; this line $7.25', undefined, { timeout: 3000 });
    expect(screen.queryByText(/differs? from the quote; you can still save/)).toBeNull();
  });

  it('a line under the quote shows the note; Use $8.50 sets the price like typing and the note goes', async () => {
    renderWithDraft(7.25);
    expect(await screen.findByText('Quoted $8.50 on Q-1042; this line $7.25', undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(H.lookup).toHaveBeenCalledWith('cust-1', { productId: 'prod-1', unitSize: 'gal', quoteItemId: null });
    expect(screen.getByText('1 price differs from the quote; you can still save')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Use the quoted $8.50 for Clethodim 2EC' }));
    await waitFor(() => expect(screen.getByRole('spinbutton', { name: 'Price per unit' })).toHaveValue(8.5), { timeout: 3000 });
    expect(screen.queryByText(/Quoted \$8\.50 on Q-1042/)).toBeNull();
    expect(H.lookup).toHaveBeenCalledTimes(2);
  });

  it('R74 (outside review): Quoted $12, the quote lowered to $10 meanwhile: Use $12 applies nothing, says so, and the $10 note is the one offered', async () => {
    H.lookup.mockResolvedValue({ ...QUOTE, price_cents: 1200 });
    renderWithDraft(15);
    await screen.findByText('Quoted $12.00 on Q-1042; this line $15.00', undefined, { timeout: 3000 });
    H.lookup.mockResolvedValue({ ...QUOTE, price_cents: 1000 });
    fireEvent.click(screen.getByRole('button', { name: 'Use the quoted $12.00 for Clethodim 2EC' }));
    expect(await screen.findByRole('alert', {}, { timeout: 3000 })).toHaveTextContent('The quote changed. Check the new price.');
    expect(screen.getByRole('spinbutton', { name: 'Price per unit' })).toHaveValue(15);
    fireEvent.click(screen.getByRole('button', { name: 'Use the quoted $10.00 for Clethodim 2EC' }));
    await waitFor(() => expect(screen.getByRole('spinbutton', { name: 'Price per unit' })).toHaveValue(10), { timeout: 3000 });
  });

  it('the fresh lookup fails: Use applies nothing and says so', async () => {
    renderWithDraft(7.25);
    await screen.findByText('Quoted $8.50 on Q-1042; this line $7.25', undefined, { timeout: 3000 });
    H.lookup.mockRejectedValue(new Error('network'));
    fireEvent.click(screen.getByRole('button', { name: 'Use the quoted $8.50 for Clethodim 2EC' }));
    expect(await screen.findByRole('alert', {}, { timeout: 3000 })).toHaveTextContent("Couldn't check the quote. Try again.");
    expect(screen.getByRole('spinbutton', { name: 'Price per unit' })).toHaveValue(7.25);
  });

  it.each([999999998, 999999999, 1000000000])('Use sets exactly %i cents and Create sends it', async (cents) => {
    H.lookup.mockResolvedValue({ ...QUOTE, price_cents: cents });
    renderWithDraft(7.25);
    fireEvent.click(await screen.findByRole('button', { name: /^Use the quoted/ }, { timeout: 3000 }));
    await waitFor(() => expect(screen.getByRole('spinbutton', { name: 'Price per unit' })).toHaveValue(cents / 100), { timeout: 3000 });
    await pressCreate();
    await waitFor(() => expect(creates()).toHaveLength(1), { timeout: 3000 });
    await waitFor(() => expect(H.navigate).toHaveBeenCalledWith('/orders/ord-1'), { timeout: 3000 });
    expect(JSON.stringify(creates()[0])).toContain(`"price_per_unit":${String(cents / 100)}`);
  });

  const reasonBox = () => screen.findByRole('textbox', { name: 'Reason for Clethodim 2EC price' }, { timeout: 3000 });

  it('a sales rep on their own new order is asked too, and the reason is sent', async () => {
    H.role = 'sales_rep';
    H.saveReasons.mockClear();
    renderWithDraft(7.25);
    await screen.findByText('Quoted $8.50 on Q-1042; this line $7.25', undefined, { timeout: 3000 });
    await pressCreate();
    fireEvent.change(await reasonBox(), { target: { value: 'Matched a competitor' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save order' }));
    await waitFor(() => expect(H.saveReasons).toHaveBeenCalledWith('ord-1', [expect.objectContaining({ reason: 'Matched a competitor' })], 'u1', []), { timeout: 3000 });
    await waitFor(() => expect(H.navigate).toHaveBeenCalledWith('/orders/ord-1'), { timeout: 3000 });
  });

  it('a line off the quote: one optional reason is asked first; Back sends nothing; Save creates exactly what it sends today, then sends the reason', async () => {
    renderWithDraft(7.25);
    await screen.findByText('Quoted $8.50 on Q-1042; this line $7.25', undefined, { timeout: 3000 });
    await pressCreate();
    await reasonBox();
    fireEvent.click(screen.getByRole('button', { name: 'Back to the order' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(creates()).toHaveLength(0);
    await pressCreate();
    fireEvent.change(await reasonBox(), { target: { value: 'Matched a competitor' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save order' }));
    await waitFor(() => expect(H.navigate).toHaveBeenCalledWith('/orders/ord-1'), { timeout: 3000 });
    expect(creates()).toHaveLength(1);
    const { p_idempotency_key: key, ...sent } = creates()[0].args as Record<string, unknown>;
    expect(key).toEqual(expect.any(String));
    const today = buildDirectArgs({ customerId: 'cust-1', orderDate: '2026-12-23', orderName: '', notes: '', customerPoNumber: '', salesmanId: 'rep-1', items: [line(7.25)] }, 'u1');
    expect(JSON.parse(JSON.stringify(sent))).toEqual(JSON.parse(JSON.stringify(today)));
    expect(H.saveReasons).toHaveBeenCalledWith('ord-1', [{ lineId: undefined, productId: 'prod-1', unitSize: 'gal', quantity: line(7.25).quantity, chargedCents: 725, quotedCents: 850, reason: 'Matched a competitor' }], 'u1', []);
    expect(H.toast).toHaveBeenCalledWith('success', 'Order created successfully');
  });

  it('Use answers while the reason window is open: the window closes, nothing is created, and the next Create sends the quoted price', async () => {
    renderWithDraft(7.25);
    await screen.findByText('Quoted $8.50 on Q-1042; this line $7.25', undefined, { timeout: 3000 });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create Order' })).toBeEnabled(), { timeout: 3000 });
    let answer!: (q: unknown) => void;
    H.lookup.mockImplementationOnce(() => new Promise((res) => { answer = res; }));
    fireEvent.click(screen.getByRole('button', { name: 'Use the quoted $8.50 for Clethodim 2EC' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create Order' }));
    await reasonBox();
    await act(async () => { answer(QUOTE); });
    await waitFor(() => expect(screen.getByRole('spinbutton', { name: 'Price per unit' })).toHaveValue(8.5), { timeout: 3000 });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(creates()).toHaveLength(0);
    await pressCreate();
    await waitFor(() => expect(creates()).toHaveLength(1), { timeout: 3000 });
    expect(JSON.stringify(creates()[0])).toContain('"price_per_unit":8.5');
  });

  it('saved with no reason: the order is created and nothing more is sent', async () => {
    H.saveReasons.mockClear();
    renderWithDraft(7.25);
    await screen.findByText('Quoted $8.50 on Q-1042; this line $7.25', undefined, { timeout: 3000 });
    await pressCreate();
    await reasonBox();
    fireEvent.click(screen.getByRole('button', { name: 'Save order' }));
    await waitFor(() => expect(H.navigate).toHaveBeenCalledWith('/orders/ord-1'), { timeout: 3000 });
    expect(H.saveReasons).not.toHaveBeenCalled();
  });

  it('a reason that fails to save leaves the order saved and says so once', async () => {
    H.saveReasons.mockResolvedValueOnce(false);
    renderWithDraft(7.25);
    await screen.findByText('Quoted $8.50 on Q-1042; this line $7.25', undefined, { timeout: 3000 });
    await pressCreate();
    fireEvent.change(await reasonBox(), { target: { value: 'Freight added' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save order' }));
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('warning', "Order saved. The price reasons didn't save."), { timeout: 3000 });
    // The page does not wait for the reasons, so the warning can come before it opens the order.
    await waitFor(() => expect(H.navigate).toHaveBeenCalledWith('/orders/ord-1'), { timeout: 3000 });
  });

  it.each([['typed', 'Freight added'], ['left blank', '']])('the receipt is for an order made from other details: it opens and gets no reason from this form (%s)', async (_name, text) => {
    H.saveReasons.mockClear();
    H.otherReceipt.next = true;
    renderWithDraft(7.25);
    await screen.findByText('Quoted $8.50 on Q-1042; this line $7.25', undefined, { timeout: 3000 });
    await pressCreate();
    fireEvent.change(await reasonBox(), { target: { value: text } });
    fireEvent.click(screen.getByRole('button', { name: 'Save order' }));
    await waitFor(() => expect(H.navigate).toHaveBeenCalledWith('/orders/ord-other'), { timeout: 3000 });
    expect(H.saveReasons).not.toHaveBeenCalled();
    const told = H.toast.mock.calls.filter(([, message]) => message === "Order saved. The price reasons didn't save.");
    expect(told).toHaveLength(text ? 1 : 0);
  });

  // A second tab restores the first tab's draft, id included; editing it into another sale keeps that id.
  it.each([['its own draft id', 'sale-b'], ['the same draft id', 'sale-a']])('two tabs, %s: finishing the other tab\'s order sends it no reason typed for this sale; this sale keeps its text', async (_name, myDraftId) => {
    H.saveReasons.mockClear();
    const mine = within(renderWithDraft(7.25, 50, myDraftId).container);
    await mine.findByText('Quoted $8.50 on Q-1042; this line $7.25', undefined, { timeout: 3000 });
    // The other tab sends its own sale, at the quoted price, and gets no answer.
    const other = renderWithDraft(8.5, 20, 'sale-a');
    H.loseReply.next = true;
    const otherCreate = () => within(other.container).getByRole('button', { name: 'Create Order' });
    await waitFor(() => expect(otherCreate()).toBeEnabled(), { timeout: 3000 });
    fireEvent.click(otherCreate());
    await waitFor(() => expect(creates()).toHaveLength(1), { timeout: 3000 });
    await within(other.container).findByRole('button', { name: 'Finish previous order' }, { timeout: 3000 });
    other.unmount();

    fireEvent.click(mine.getByRole('button', { name: 'Create Order' }));
    fireEvent.change(await reasonBox(), { target: { value: 'Matched a competitor' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save order' }));
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('warning', 'An earlier order request is still waiting. Use Finish previous order first.'), { timeout: 3000 });
    const finish = await mine.findByRole('button', { name: 'Finish previous order' }, { timeout: 3000 });
    await waitFor(() => expect(finish).toBeEnabled());
    fireEvent.click(finish);
    await waitFor(() => expect(creates()).toHaveLength(2), { timeout: 3000 });
    expect(creates()[1].args).toEqual(creates()[0].args);
    await waitFor(() => expect(mine.getByRole('button', { name: 'Create Order' })).toBeEnabled(), { timeout: 3000 });
    expect(H.saveReasons).not.toHaveBeenCalled();

    fireEvent.click(mine.getByRole('button', { name: 'Create Order' }));
    expect(await reasonBox()).toHaveValue('Matched a competitor');
  });

  it('no answer, reason typed, the same form under a new draft id: finishing sends that reason to its order', async () => {
    H.saveReasons.mockClear();
    const mine = within(renderWithDraft(7.25, 50, 'sale-b').container);
    await mine.findByText('Quoted $8.50 on Q-1042; this line $7.25', undefined, { timeout: 3000 });
    const other = renderWithDraft(7.25, 50, 'sale-a');
    H.loseReply.next = true;
    const inOther = within(other.container);
    await inOther.findByText('Quoted $8.50 on Q-1042; this line $7.25', undefined, { timeout: 3000 });
    await waitFor(() => expect(inOther.getByRole('button', { name: 'Create Order' })).toBeEnabled(), { timeout: 3000 });
    fireEvent.click(inOther.getByRole('button', { name: 'Create Order' }));
    await reasonBox();
    fireEvent.click(screen.getByRole('button', { name: 'Save order' }));
    await waitFor(() => expect(creates()).toHaveLength(1), { timeout: 3000 });
    await inOther.findByRole('button', { name: 'Finish previous order' }, { timeout: 3000 });
    other.unmount();

    fireEvent.click(mine.getByRole('button', { name: 'Create Order' }));
    fireEvent.change(await reasonBox(), { target: { value: 'Matched a competitor' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save order' }));
    const finish = await mine.findByRole('button', { name: 'Finish previous order' }, { timeout: 3000 });
    await waitFor(() => expect(finish).toBeEnabled());
    fireEvent.click(finish);
    await waitFor(() => expect(H.navigate).toHaveBeenCalledWith('/orders/ord-1'), { timeout: 3000 });
    expect(H.saveReasons).toHaveBeenCalledWith('ord-1', [expect.objectContaining({ reason: 'Matched a competitor' })], 'u1', []);
  });

  it('a pricing-pending (rush) order looks nothing up and shows no note', async () => {
    localStorage.setItem('crx_form_draft_new-order', JSON.stringify({ savedAt: Date.now(), data: {
      customerId: 'cust-1', orderName: '', orderDate: '2026-12-23', customerPoNumber: '', notes: '', priceLater: true,
      items: [line(7.25)],
    } }));
    render(<MemoryRouter initialEntries={['/orders/new']}><NewOrder /></MemoryRouter>);
    await screen.findByRole('button', { name: 'Create Order' }, { timeout: 3000 });
    await new Promise((r) => setTimeout(r, 450));
    expect(H.lookup).not.toHaveBeenCalled();
    expect(screen.queryByText(/Quoted \$/)).toBeNull();
  });

  it('no mismatch: no note, and the create sends exactly what it sends today', async () => {
    renderWithDraft(8.5);
    await waitFor(() => expect(H.lookup).toHaveBeenCalled(), { timeout: 3000 });
    await pressCreate();
    await waitFor(() => expect(creates()).toHaveLength(1), { timeout: 3000 });
    await waitFor(() => expect(H.navigate).toHaveBeenCalledWith('/orders/ord-1'), { timeout: 3000 });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    const { p_idempotency_key: key, ...sent } = creates()[0].args as Record<string, unknown>;
    expect(key).toEqual(expect.any(String));
    const today = buildDirectArgs({ customerId: 'cust-1', orderDate: '2026-12-23', orderName: '', notes: '', customerPoNumber: '', salesmanId: 'rep-1', items: [line(8.5)] }, 'u1');
    expect(JSON.parse(JSON.stringify(sent))).toEqual(JSON.parse(JSON.stringify(today)));
  });

  it('can\'t tell which price the customer got: the note shows, no reason is asked, and the order is created', async () => {
    H.lookup.mockResolvedValue(cantTell());
    renderWithDraft(7.25);
    expect(await screen.findByText("Can't tell which price the customer got", undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.getByText(/email the right quote again/)).toBeInTheDocument();
    expect(screen.queryByText(/differs? from the quote/)).toBeNull();
    await pressCreate();
    await waitFor(() => expect(creates()).toHaveLength(1), { timeout: 3000 });
    expect(H.calls.some((c) => c.name === 'set_price_mismatch_reasons')).toBe(false);
  });

  it.each([['for a rep', 'rep-1'], ['with no rep', undefined]])('Office, an order %s: no lookup, no note, no reason asked, and the order saves without a warning', async (_label, rep) => {
    H.role = 'office';
    H.saveReasons.mockClear();
    renderWithDraft(7.25);
    if (!rep) fireEvent.click(await screen.findByRole('button', { name: 'Pick another customer' }));
    // Past the 300 ms pause before a lookup, so a lookup for Office would have shown by now.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create Order' })).toBeEnabled(), { timeout: 3000 });
    await act(async () => { await new Promise((r) => setTimeout(r, 450)); });
    await pressCreate();
    await waitFor(() => expect(creates()).toHaveLength(1), { timeout: 3000 });
    expect((creates()[0].args as { p_salesman_id?: string }).p_salesman_id).toBe(rep);
    expect(H.saveReasons).not.toHaveBeenCalled();
    await waitFor(() => expect(H.navigate).toHaveBeenCalledWith('/orders/ord-1'), { timeout: 3000 });
    expect(H.lookup).not.toHaveBeenCalled();
    expect(screen.queryByText(/Quoted \$8\.50/)).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(H.toast.mock.calls.filter(([kind]) => kind === 'warning' || kind === 'error')).toEqual([]);
  });

  it('a failed lookup shows no note and never blocks the save', async () => {
    H.lookup.mockRejectedValue(new Error('network'));
    renderWithDraft(7.25);
    // Page load plus the real 300 ms pause before the lookup: the default 1 s is short under a loaded full run.
    await waitFor(() => expect(H.lookup).toHaveBeenCalled(), { timeout: 3000 });
    await pressCreate();
    await waitFor(() => expect(creates()).toHaveLength(1), { timeout: 3000 });
    await waitFor(() => expect(H.navigate).toHaveBeenCalledWith('/orders/ord-1'), { timeout: 3000 });
    expect(screen.queryByText(/Quoted \$/)).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(H.toast).not.toHaveBeenCalledWith('error', expect.anything());
  });

  it.each([
    ['the unit is changed to qt', () => fireEvent.change(screen.getByPlaceholderText('e.g., 2.5 gal'), { target: { value: 'qt' } })],
    ['another customer is chosen', () => fireEvent.click(screen.getByRole('button', { name: 'Pick another customer' }))],
    ['a price is typed', () => fireEvent.change(screen.getByRole('spinbutton', { name: 'Price per unit' }), { target: { value: '9' } })],
    ['"price later" is switched on (N-b)', () => fireEvent.click(screen.getByRole('checkbox', { name: /Ship now, price later/ }))],
  ])('I1: Use pressed, then %s before the answer: the late $8.50 is never written on the line', async (_what, change) => {
    renderWithDraft(7.25);
    await screen.findByText('Quoted $8.50 on Q-1042; this line $7.25', undefined, { timeout: 3000 });
    let answer!: (q: unknown) => void;
    H.lookup.mockImplementationOnce(() => new Promise((r) => { answer = r; }));
    fireEvent.click(screen.getByRole('button', { name: 'Use the quoted $8.50 for Clethodim 2EC' }));
    change();
    await act(async () => { answer(QUOTE); });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByRole('spinbutton', { name: 'Price per unit' })).not.toHaveValue(8.5);
  });

  it('item 5: Use answers for two lines in one batch both land', async () => {
    localStorage.setItem('crx_form_draft_new-order', JSON.stringify({ savedAt: Date.now(), data: {
      customerId: 'cust-1', orderName: '', orderDate: '2026-12-23', customerPoNumber: '', notes: '', priceLater: false,
      items: [line(7.25), { ...line(7.25), _key: 'k2', product_id: 'prod-2', product_name: 'Atrazine 4L' }],
    } }));
    render(<MemoryRouter initialEntries={['/orders/new']}><NewOrder /></MemoryRouter>);
    await screen.findByRole('button', { name: 'Use the quoted $8.50 for Atrazine 4L' }, { timeout: 3000 });
    const replies: ((q: unknown) => void)[] = [];
    H.lookup.mockImplementation(() => new Promise((r) => { replies.push(r); }));
    fireEvent.click(screen.getByRole('button', { name: 'Use the quoted $8.50 for Clethodim 2EC' }));
    fireEvent.click(screen.getByRole('button', { name: 'Use the quoted $8.50 for Atrazine 4L' }));
    await act(async () => { replies.forEach((r) => r(QUOTE)); });
    await waitFor(() => expect(screen.getAllByRole('spinbutton', { name: 'Price per unit' }).map((b) => (b as HTMLInputElement).value)).toEqual(['8.5', '8.5']), { timeout: 3000 });
  });
});
