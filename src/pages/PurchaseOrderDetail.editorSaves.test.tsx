import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PurchaseOrderDetail from './PurchaseOrderDetail';

// A save on the order page must account for every line shown, keep later typing, and unlock the page
// only once the saved order shows (#4177, #4178, #4179, #4182, #4166, #4206).

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), toast: vi.fn() }));

const product = (id: string, product_name: string) => ({ id, product_name, sku: id, inventory_unit: 'GAL', unit_size: 'GAL' });
const line = (id: string, name: string, unit_cost: number, extra = {}) => ({
  id, purchase_order_id: 'po-1', product_id: `product-${id}`, product: product(`product-${id}`, name),
  quantity_ordered: 2, quantity_received: 0, unit_cost, unit_cost_cents: unit_cost * 100, unit_size: 'GAL', ...extra,
});

let orders: Record<string, Record<string, unknown>>;
let lines: Array<ReturnType<typeof line>>;
/** Held order reads: while set, a purchase_orders read waits for it. */
let orderRead: Promise<void> | null;
let receipts: unknown[];
let productAnswers: Array<{ query: string; answer: (rows: unknown[], error?: Error) => void }>;

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

function query(table: string) {
  let id = '';
  let search = '';
  const answer = async () => {
    if (table === 'purchase_orders') {
      await orderRead;
      return { data: orders[id] ?? null, error: null };
    }
    if (table === 'purchase_order_items') return { data: lines.filter((row) => row.purchase_order_id === id), error: null };
    if (table === 'products' && search) {
      return new Promise((resolve) => productAnswers.push({
        query: search, answer: (rows, error) => resolve({ data: rows, error: error ?? null }),
      }));
    }
    if (table === 'receiving_records') return { data: id === 'po-1' || id === 'po-2' ? receipts : [], error: null };
    return { data: [], error: null, count: 0 };
  };
  const builder: Record<string, unknown> = {};
  for (const method of ['select', 'order', 'in', 'limit', 'range', 'is']) builder[method] = () => builder;
  builder.eq = (column: string, value: string) => { if (column.endsWith('id')) id = value; return builder; };
  builder.ilike = (_column: string, value: string) => { search = value.replaceAll('%', ''); return builder; };
  builder.maybeSingle = answer;
  builder.then = (resolve: (value: unknown) => void, reject: (reason: unknown) => void) => answer().then(resolve, reject);
  return builder;
}

vi.mock('../lib/db', async () => ({
  ...(await vi.importActual<typeof import('../lib/db')>('../lib/db')),
  supabase: { from: mocks.from, rpc: mocks.rpc },
}));
vi.mock('../lib/costFields', async () => ({
  ...(await vi.importActual<typeof import('../lib/costFields')>('../lib/costFields')),
  withAdminCost: async (_table: string, row: unknown) => row,
  withAdminCosts: async (_table: string, rows: unknown) => rows,
}));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ role: 'admin', profile: { id: 'admin-1', full_name: 'Admin' } }),
}));
const toastApi = { toast: mocks.toast };
vi.mock('../components/ui/Toast', () => ({ useToast: () => toastApi }));
vi.mock('../components/team/RelatedNotes', () => ({ default: () => null }));
vi.mock('../components/purchase-orders/PurchaseOrderVendorBills', () => ({ default: () => null }));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));

/** Answers one server call by hand; every other call gets an empty result. */
function holdRpc(name: string) {
  const calls: Array<{ args: Record<string, unknown>; answer: (value: unknown) => Promise<void> }> = [];
  mocks.rpc.mockImplementation((called: string, args: Record<string, unknown>) => (called === name
    ? new Promise((resolve) => calls.push({ args, answer: async (value) => { await act(async () => { resolve(value); }); } }))
    : Promise.resolve({ data: [], error: null })));
  return calls;
}

async function openPage() {
  const router = createMemoryRouter([{ path: '/purchase-orders/:id', element: <PurchaseOrderDetail /> }],
    { initialEntries: ['/purchase-orders/po-1'] });
  render(<RouterProvider router={router} />);
  await screen.findByRole('button', { name: 'Edit' });
  return router;
}
async function open(button: string, dialogName: RegExp) {
  fireEvent.click(await screen.findByRole('button', { name: button }));
  return within(await screen.findByRole('dialog', { name: dialogName }));
}
const openCosts = () => open('Correct Unit Cost', /unit\s*cost/i);
const openEdit = () => open('Edit', /edit purchase\s*order/i);
const type = (box: HTMLElement, value: string) => fireEvent.input(box, { target: { value } });

beforeEach(() => {
  vi.clearAllMocks();
  const order = { vendor: 'Vendor', status: 'draft', submitted_date: null, expected_delivery_date: null, notes: null };
  orders = { 'po-1': { ...order, id: 'po-1', po_number: 'PO-1' }, 'po-2': { ...order, id: 'po-2', po_number: 'PO-2' } };
  lines = [line('a', 'Alpha', 10), line('b', 'Bravo', 20), line('c', 'Charlie', 5, { purchase_order_id: 'po-2' })];
  orderRead = null;
  receipts = [];
  productAnswers = [];
  mocks.from.mockImplementation(query);
  mocks.rpc.mockResolvedValue({ data: [], error: null });
});

describe('Correct Unit Cost', () => {
  it.each(['', '2e', '1.234', '-1'])('saves nothing while another line reads "%s", names it, and keeps the typing', async (unfinished) => {
    const calls = holdRpc('set_purchase_order_item_costs');
    await openPage();
    const dialog = await openCosts();
    const alpha = dialog.getByLabelText('Unit cost for Alpha, line 1');
    const bravo = dialog.getByLabelText('Unit cost for Bravo, line 2');
    type(alpha, '11.25');
    type(bravo, unfinished);
    fireEvent.click(dialog.getByRole('button', { name: 'Save Cost' }));

    expect(calls).toHaveLength(0);
    expect(mocks.toast).toHaveBeenCalledWith('error', expect.stringMatching(/Nothing was saved.*"Bravo" \(line 2\), now \$20\.00/));
    expect(bravo).toHaveFocus();
    expect(bravo).toHaveAttribute('aria-invalid', 'true');
    expect(dialog.getAllByText('Finish this cost.')).toHaveLength(1);
    expect([alpha, bravo].map((box) => (box as HTMLInputElement).value)).toEqual(['11.25', unfinished]);

    type(bravo, '0');
    fireEvent.click(dialog.getByRole('button', { name: 'Save Cost' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].args.p_items).toEqual([
      { id: 'a', unit_cost_cents: 1125, expected_unit_cost_cents: 1000, expected_product_id: 'product-a' },
      { id: 'b', unit_cost_cents: 0, expected_unit_cost_cents: 2000, expected_product_id: 'product-b' },
    ]);
    await calls[0].answer({ data: { lines_changed: 2, lines_confirmed: 0 }, error: null });
    expect(mocks.toast).toHaveBeenCalledWith('success', 'Unit cost saved for 2 lines');
  });

  it('does not close when the only edit is an emptied cost', async () => {
    await openPage();
    const dialog = await openCosts();
    type(dialog.getByLabelText('Unit cost for Alpha, line 1'), '');
    fireEvent.click(dialog.getByRole('button', { name: 'Save Cost' }));
    expect(dialog.getByRole('button', { name: 'Save Cost' })).toBeEnabled();
    expect(mocks.toast).toHaveBeenCalledWith('error', expect.stringContaining('"Alpha" (line 1)'));
  });

  it('explains the unfinished line first, then the missing reason for a received line', async () => {
    lines[0] = line('a', 'Alpha', 10, { quantity_received: 1 });
    const calls = holdRpc('set_purchase_order_item_costs');
    await openPage();
    const dialog = await openCosts();
    type(dialog.getByLabelText('Unit cost for Alpha, line 1'), '11');
    type(dialog.getByLabelText('Unit cost for Bravo, line 2'), '2e');
    const save = dialog.getByRole('button', { name: 'Save Cost' });
    fireEvent.click(save);
    expect(mocks.toast).toHaveBeenLastCalledWith('error', expect.stringContaining('"Bravo" (line 2)'));
    type(dialog.getByLabelText('Unit cost for Bravo, line 2'), '20.00');
    fireEvent.click(save);
    expect(mocks.toast).toHaveBeenLastCalledWith('error', 'Say why the cost of a received line is changing');
    type(dialog.getByLabelText('Unit cost for Alpha, line 1'), '10.00');
    fireEvent.click(save);
    expect(mocks.toast).toHaveBeenLastCalledWith('info', 'No unit cost changed. Nothing was saved.');
    expect(calls).toHaveLength(0);
  });

  it.each([
    [{ lines_changed: 0, lines_confirmed: 1 }, 'Unit cost confirmed for 1 line'],
    [{ lines_changed: 1, lines_confirmed: 1 }, 'Unit cost saved for 1 line, confirmed for 1 line'],
    [{ lines_changed: 0, lines_confirmed: 0 }, 'These unit costs were already saved. Nothing changed.'],
  ])('reports what the server saved: %o', async (data, message) => {
    lines[1] = line('b', 'Bravo', 20, { cost_needs_review: true });
    const calls = holdRpc('set_purchase_order_item_costs');
    await openPage();
    const dialog = await open('Confirm / Correct Cost', /unit\s*cost/i);
    fireEvent.click(dialog.getByRole('button', { name: 'Save Cost' }));
    await calls[0].answer({ data, error: null });
    expect(mocks.toast).toHaveBeenCalledWith('success', message);
  });

  it('locks the form while saving, then keeps the typing and the retry key after a failure', async () => {
    const calls = holdRpc('set_purchase_order_item_costs');
    await openPage();
    const dialog = await openCosts();
    const alpha = dialog.getByLabelText('Unit cost for Alpha, line 1');
    type(alpha, '12');
    fireEvent.click(dialog.getByRole('button', { name: 'Save Cost' }));
    expect(alpha).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(alpha).toBeInTheDocument();

    await calls[0].answer({ data: null, error: new Error('Network lost') });
    expect(alpha).toBeEnabled();
    expect(alpha).toHaveValue('12');
    fireEvent.click(dialog.getByRole('button', { name: 'Save Cost' }));
    expect(calls[1].args).toEqual(calls[0].args);
  });

  it('closes and reloads after someone else changed the cost first, so the next save starts from their cost (#2683)', async () => {
    const calls = holdRpc('set_purchase_order_item_costs');
    await openPage();
    const dialog = await openCosts();
    type(dialog.getByLabelText('Unit cost for Alpha, line 1'), '12');
    fireEvent.click(dialog.getByRole('button', { name: 'Save Cost' }));

    lines[0] = line('a', 'Alpha', 15);
    await calls[0].answer({ data: null, error: { code: 'P0001', message: 'PO_COST_CHANGED_SINCE_LOADED: stale line' } });
    expect(mocks.toast).toHaveBeenCalledWith('error', expect.stringContaining('Nothing was saved'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Correct Unit Cost' })).toBeEnabled());

    const reopened = await openCosts();
    const alpha = reopened.getByLabelText('Unit cost for Alpha, line 1');
    expect(alpha).toHaveValue('15');
    type(alpha, '12');
    fireEvent.click(reopened.getByRole('button', { name: 'Save Cost' }));
    expect(calls[1].args.p_items).toEqual([
      { id: 'a', unit_cost_cents: 1200, expected_unit_cost_cents: 1500, expected_product_id: 'product-a' },
    ]);
    await calls[1].answer({ data: { lines_changed: 1, lines_confirmed: 0 }, error: null });
    expect(mocks.toast).toHaveBeenLastCalledWith('success', 'Unit cost saved for 1 line');
  });
});

describe('Edit PO', () => {
  it('locks the form while saving and reopens only from the saved order', async () => {
    const calls = holdRpc('save_purchase_order');
    await openPage();
    const dialog = await openEdit();
    const notes = dialog.getByPlaceholderText(/^Notes/);
    type(notes, 'First');
    fireEvent.click(dialog.getByRole('button', { name: 'Save Changes' }));
    expect(notes).toBeDisabled();
    expect(dialog.getByRole('button', { name: 'Close' })).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(notes).toBeInTheDocument();

    const read = deferred();
    orderRead = read.promise;
    orders['po-1'].notes = 'First';
    await calls[0].answer({ data: { po_id: 'po-1' }, error: null });
    expect(screen.queryByRole('dialog')).toBeNull();
    for (const name of ['Edit', 'Cancel PO', 'Correct Unit Cost']) expect(screen.getByRole('button', { name })).toBeDisabled();
    await act(async () => { read.release(); });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit' })).toBeEnabled());
    expect((await openEdit()).getByPlaceholderText(/^Notes/)).toHaveValue('First');
  });

  it('keeps the edits and the retry key after a failed save', async () => {
    const calls = holdRpc('save_purchase_order');
    await openPage();
    const dialog = await openEdit();
    const notes = dialog.getByPlaceholderText(/^Notes/);
    type(notes, 'First');
    fireEvent.click(dialog.getByRole('button', { name: 'Save Changes' }));
    await calls[0].answer({ data: null, error: new Error('Network lost') });
    expect(notes).toBeEnabled();
    expect(notes).toHaveValue('First');
    fireEvent.click(dialog.getByRole('button', { name: 'Save Changes' }));
    expect(calls[1].args).toEqual(calls[0].args);
  });

  it('never carries an editor to another order', async () => {
    const router = await openPage();
    await openEdit();
    await act(async () => { await router.navigate('/purchase-orders/po-2'); });
    expect((await screen.findAllByText('PO-2')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('clears an unfinished unit cost on leaving so the corrected amount stands alone', async () => {
    const calls = holdRpc('save_purchase_order');
    await openPage();
    const dialog = await openEdit();
    const cost = dialog.getByLabelText('Unit cost for Bravo, line 2') as HTMLInputElement;
    type(cost, '');
    // jsdom cannot type a partial exponent into a number input.
    const badInput = vi.spyOn(cost.validity, 'badInput', 'get').mockReturnValue(true);
    const reset = vi.spyOn(cost, 'value', 'set');
    fireEvent.blur(cost);
    expect(reset).toHaveBeenCalledWith('');
    reset.mockRestore();
    badInput.mockRestore();
    fireEvent.click(dialog.getByRole('button', { name: 'Save Changes' }));
    expect(calls).toHaveLength(0);
    type(cost, '15');
    fireEvent.click(dialog.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].args.p_items).toEqual([
      expect.objectContaining({ id: 'a', unit_cost_cents: 1000 }), expect.objectContaining({ id: 'b', unit_cost_cents: 1500 }),
    ]);
  });
});

describe('Edit PO product search', () => {
  const search = async (dialog: ReturnType<typeof within>, text: string) => {
    fireEvent.change(dialog.getByPlaceholderText('Search products...'), { target: { value: text } });
    await waitFor(() => expect(productAnswers.at(-1)?.query).toBe(text));
    return productAnswers.at(-1)!;
  };
  const reply = (request: { answer: (rows: unknown[], error?: Error) => void }, rows: unknown[], error?: Error) =>
    act(async () => { request.answer(rows, error); });

  it('ignores a slower answer or failure for earlier text', async () => {
    await openPage();
    const dialog = await openEdit();
    fireEvent.click(dialog.getByRole('button', { name: 'Alpha' }));
    const first = await search(dialog, 'Old');
    const failed = await search(dialog, 'Older');
    const latest = await search(dialog, 'New');
    await reply(latest, [product('new', 'New product')]);
    await reply(first, [product('old', 'Old product')]);
    await reply(failed, [], new Error('Late failure'));
    expect(dialog.getByRole('button', { name: /New product/ })).toBeInTheDocument();
    expect(dialog.queryByRole('button', { name: /Old product/ })).toBeNull();
    expect(mocks.toast).not.toHaveBeenCalledWith('error', expect.anything());
  });

  it('drops an answer for a row that is no longer being changed, and after the form closes', async () => {
    await openPage();
    const dialog = await openEdit();
    fireEvent.click(dialog.getByRole('button', { name: 'Alpha' }));
    const forAlpha = await search(dialog, 'Old');
    fireEvent.click(dialog.getByRole('button', { name: 'Bravo' }));
    await reply(forAlpha, [product('old', 'Old product')]);
    expect(dialog.queryByRole('button', { name: /Old product/ })).toBeNull();
    const forBravo = await search(dialog, 'Next');
    fireEvent.click(dialog.getAllByRole('button', { name: 'Cancel' }).at(-1)!);
    await reply(forBravo, [], new Error('Late failure'));
    expect(mocks.toast).not.toHaveBeenCalledWith('error', expect.anything());
  });
});

describe('Edit PO product switch', () => {
  const pick = async (dialog: ReturnType<typeof within>, from: string, to: ReturnType<typeof product>) => {
    fireEvent.click(dialog.getByRole('button', { name: from }));
    fireEvent.change(dialog.getByPlaceholderText('Search products...'), { target: { value: to.product_name } });
    await waitFor(() => expect(productAnswers.at(-1)?.query).toBe(to.product_name));
    await act(async () => { productAnswers.at(-1)!.answer([to]); });
    fireEvent.click(dialog.getByRole('button', { name: new RegExp(to.product_name) }));
  };

  it('clears the old cost, saves nothing until a new one is typed, and leaves other lines alone', async () => {
    const calls = holdRpc('save_purchase_order');
    await openPage();
    const dialog = await openEdit();
    await pick(dialog, 'Alpha', product('product-d', 'Delta'));
    const cost = dialog.getByLabelText('Unit cost for Delta, line 1');
    expect(cost).toHaveValue(null);
    expect(dialog.getByLabelText('Quantity for Delta, line 1')).toHaveValue(2);
    expect(dialog.getByLabelText('Unit cost for Bravo, line 2')).toHaveValue(20);

    fireEvent.click(dialog.getByRole('button', { name: 'Save Changes' }));
    expect(calls).toHaveLength(0);
    expect(mocks.toast).toHaveBeenCalledWith('error', expect.stringMatching(/^Enter a unit cost for "Delta" \(line 1\)\./));

    type(cost, '7.25');
    fireEvent.click(dialog.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].args.p_items).toEqual([
      expect.objectContaining({ id: 'a', product_id: 'product-d', unit_cost_cents: 725 }),
      expect.objectContaining({ id: 'b', product_id: 'product-b', unit_cost_cents: 2000 }),
    ]);
  });

  it('keeps the cost when the same product is picked again', async () => {
    await openPage();
    const dialog = await openEdit();
    await pick(dialog, 'Alpha', product('product-a', 'Alpha'));
    expect(dialog.getByLabelText('Unit cost for Alpha, line 1')).toHaveValue(10);
  });

  it('does not bring the first cost back after switching away and back', async () => {
    await openPage();
    const dialog = await openEdit();
    await pick(dialog, 'Alpha', product('product-d', 'Delta'));
    await pick(dialog, 'Delta', product('product-a', 'Alpha'));
    expect(dialog.getByLabelText('Unit cost for Alpha, line 1')).toHaveValue(null);
  });
});

describe('Reverse receiving', () => {
  it('waits for a pending reversal before another can be opened on the next order', async () => {
    receipts = [{ id: 'receipt', po_item_id: 'a', product: { product_name: 'Alpha' }, quantity_received: 1,
      condition: 'good', received_at: '2026-12-01T12:00:00Z', storage_location: 'Main Warehouse' }];
    const calls = holdRpc('reverse_receiving_record');
    const router = await openPage();
    fireEvent.click(await screen.findByTitle('Reverse this receiving entry'));
    const dialog = within(screen.getByRole('dialog', { name: /reverse receiving/i }));
    type(dialog.getByPlaceholderText(/^e\.g\. Wrong product/), 'Entered twice');
    fireEvent.click(dialog.getByRole('button', { name: 'Reverse Record' }));
    await act(async () => { await router.navigate('/purchase-orders/po-2'); });
    const reverse = await screen.findByTitle('Reverse this receiving entry');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(reverse).toBeDisabled();
    await calls[0].answer({ data: { record_id: 'receipt' }, error: null });
    await waitFor(() => expect(reverse).toBeEnabled());
  });
});

describe('Submit and cancel', () => {
  it('keeps the order buttons locked until the submitted status shows', async () => {
    const calls = holdRpc('submit_purchase_order');
    await openPage();
    const submit = screen.getByRole('button', { name: 'Submit PO' });
    fireEvent.click(submit);
    const read = deferred();
    orderRead = read.promise;
    orders['po-1'].status = 'submitted';
    await calls[0].answer({ data: { po_id: 'po-1' }, error: null });
    expect(mocks.toast).toHaveBeenCalledWith('success', 'Purchase order PO-1 submitted');
    for (const name of ['Submit PO', 'Edit', 'Cancel PO']) expect(screen.getByRole('button', { name })).toBeDisabled();
    await act(async () => { read.release(); });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Submit PO' })).toBeNull());
    expect(screen.getByRole('button', { name: 'Edit' })).toBeEnabled();
    expect(calls).toHaveLength(1);
  });

  it.each(['Keep PO', 'Close'])('forgets the cancel reason after %s', async (close) => {
    await openPage();
    let dialog = await open('Cancel PO', /cancel purchase\s*order/i);
    type(dialog.getByPlaceholderText(/Duplicate order/), 'Wrong vendor');
    fireEvent.click(dialog.getByRole('button', { name: close }));
    dialog = await open('Cancel PO', /cancel purchase\s*order/i);
    expect(dialog.getByPlaceholderText(/Duplicate order/)).toHaveValue('');
  });
});
