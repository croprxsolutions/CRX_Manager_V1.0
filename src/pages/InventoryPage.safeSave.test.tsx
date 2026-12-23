/**
 * Add Inventory, Release (a hold) and Delete Item when the reply is lost, late or refused.
 * Contract: docs/plans/2026-12-22-safe-save-inventory-CONTRACT.md (part B; the case numbers are its own).
 *
 * The rendered page runs with the REAL useSafeSave. Only the Supabase client, auth, toasts, Sentry and the
 * activity logger are stand-ins, and every check is about what the server receives and what the person is told.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { rememberedSaves } from '../hooks/useSafeSave';
import InventoryPage from './InventoryPage';

type Reply = { data: unknown; error: unknown };
type Args = Record<string, unknown>;

const mocks = vi.hoisted(() => ({
  from: vi.fn(), rpc: vi.fn(), toast: vi.fn(), captureException: vi.fn(), user: { id: 'admin-1' },
}));

vi.mock('../hooks/useUnsavedChanges', () => ({
  useUnsavedChanges: () => ({ state: 'unblocked', reset: vi.fn(), proceed: vi.fn() }),
}));
vi.mock('../lib/db', async () => ({
  ...await vi.importActual<typeof import('../lib/db')>('../lib/db'),
  supabase: { from: mocks.from, rpc: mocks.rpc },
}));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    role: 'admin',
    profile: { id: mocks.user.id, full_name: 'Admin' },
    isSignedInAs: (id: string) => id === mocks.user.id,
  }),
}));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('../lib/sentry', () => ({
  Sentry: new Proxy({} as Record<string, unknown>, {
    get: (_target, prop) => (prop === 'captureException' ? mocks.captureException : () => undefined),
  }),
}));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));

const LOST: Reply = { data: null, error: { code: '', message: 'TypeError: Failed to fetch' } };
const refusal = (message: string): Reply => ({ data: null, error: { code: 'P0001', message } });
const status = (state: string, record_id?: string): Reply => ({ data: { state, record_id }, error: null });

const position = (key: 'a' | 'b') => ({
  inventory_id: `inv-${key}`, product_id: `product-${key}`, product_name: `Product ${key.toUpperCase()}`,
  sku: `SKU-${key.toUpperCase()}`, location: 'Main Warehouse', unit_size: '2.5 GL', inventory_unit: 'GAL',
  container_size: 2.5, container_type: 'Jug', vendor: 'Vendor', current_cost: 10, quantity_available: 100,
  quantity_prebooked: 0, quantity_on_order: 0, holds_qty: 0, job_holds_qty: 0, planned_qty: 0, net_position: 100,
  delivered_ytd: 0, reorder_point: 0, min_stock_level: 0, is_low_stock: false,
});
const product = (key: 'a' | 'b') => ({
  id: `product-${key}`, product_name: `Product ${key.toUpperCase()}`, sku: `SKU-${key.toUpperCase()}`,
  unit_size: '2.5 GL', packaging_variant: 'Jug', container_size: 2.5, container_unit: 'GL', inventory_unit: 'GAL',
  return_policy: 'returnable', is_full_tote_only: false, is_active: true, product_family: { name: 'Family' },
});
const hold = (key: 'a' | 'b') => ({
  id: `hold-${key}`, product_id: `product-${key}`, quantity: 5, hold_type: 'manual', notes: null, expires_at: null,
  is_active: true, created_by: null, product: { product_name: `Product ${key.toUpperCase()}` },
  customer: { farm_name: `Farm ${key.toUpperCase()}` },
});

/** What the stand-in server answers; each test changes only what it is about. */
let server: {
  rpc: Record<string, (args: Args) => Reply | Promise<Reply>>;
  /** The by-id read of one stock row. */
  row: () => Reply | Promise<Reply>;
  /** null: the read fails. */
  holds: unknown[] | null;
  stock: () => Reply | Promise<Reply>;
  /** The names of the people who made the holds. */
  names: () => Reply | Promise<Reply>;
};

/** Waits that pass at once, in milliseconds. */
let quickWaits: number[];

const answering = (reply: () => Reply | Promise<Reply>) => {
  const promise = Promise.resolve().then(reply);
  return Object.assign(promise, { abortSignal: () => promise });
};
function table(name: string) {
  const chain: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'or', 'order', 'in', 'update', 'range', 'is', 'limit', 'abortSignal']) {
    chain[method] = () => chain;
  }
  chain.maybeSingle = () => answering(name === 'inventory' ? server.row : () => ({ data: null, error: null }));
  const rows = name === 'products' ? [product('a'), product('b')] : name === 'inventory_holds' ? server.holds : [];
  chain.then = (resolve: (value: unknown) => void) => name === 'profile_public_view' ? answering(server.names).then(resolve) :
    Promise.resolve(rows ? { data: rows, error: null, count: rows.length } : { ...LOST, count: null }).then(resolve);
  return chain;
}
const callsTo = (name: string) => mocks.rpc.mock.calls.filter(([rpc]) => rpc === name).map(([, args]) => args as Args);
const said = (kind: string) => mocks.toast.mock.calls.filter(([type]) => type === kind).map(([, message]) => message as string);
/** An answer the test gives by hand. */
function byHand() {
  let answer: (reply: Reply) => void = () => {};
  const promise = new Promise<Reply>((resolve) => { answer = resolve; });
  return { promise, give: (reply: Reply) => act(async () => { answer(reply); await promise; }) };
}

/** Two presses before the page can draw the first one, so a disabled button does not hide a missing guard. */
const pressTwice = (button: HTMLElement) => act(async () => { button.click(); button.click(); });
const namesAsked = () => mocks.from.mock.calls.filter(([name]) => name === 'profile_public_view').length;
const stockReads = () => callsTo('get_inventory_position').length;

const page = () => <MemoryRouter><InventoryPage /></MemoryRouter>;
async function open() {
  const view = render(page());
  await screen.findAllByRole('button', { name: 'Delete Inventory Item' });
  return view;
}
const addWindow = () => screen.getByRole('dialog', { name: /add.*inventory/i });
const quantityBox = () => within(addWindow()).getByLabelText(/initial quantity/i);
const pressIn = (name: string | RegExp) => fireEvent.click(within(addWindow()).getByRole('button', { name }));
async function fillAdd(key: 'A' | 'B' = 'A', quantity = '5') {
  fireEvent.click(screen.getByRole('button', { name: /^add inventory$/i }));
  fireEvent.click(await within(addWindow()).findByRole('button', { name: new RegExp(`SKU-${key}`) }));
  fireEvent.change(quantityBox(), { target: { value: quantity } });
  await waitFor(() => expect(within(addWindow()).getByRole('button', { name: 'Add Inventory' })).toBeEnabled());
}
const lines = () => screen.queryAllByTestId('stock-action-line');
const release = (index = 0) => fireEvent.click(screen.getAllByRole('button', { name: 'Release' })[index]);
const askDelete = async (index = 0) => {
  fireEvent.click(screen.getAllByRole('button', { name: 'Delete Inventory Item' })[index]);
  return screen.findByRole('alertdialog', { name: /delete inventory item/i });
};
const confirmDelete = async (index = 0) =>
  fireEvent.click(within(await askDelete(index)).getByRole('button', { name: 'Delete Item' }));

beforeEach(() => {
  vi.clearAllMocks();
  window.sessionStorage.clear();
  window.localStorage.clear();
  rememberedSaves.clear();
  globalThis.indexedDB = new IDBFactory();
  mocks.user.id = 'admin-1';
  // The hook's waits between lookups; nothing else on the page or in the test library uses these two.
  quickWaits = [2_000, 3_000];
  const realTimeout = globalThis.setTimeout;
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) =>
    realTimeout(fn, ms !== undefined && quickWaits.includes(ms) ? 1 : ms)) as typeof setTimeout);
  server = {
    rpc: { get_request_status: () => status('not_found') },
    row: () => ({ data: { id: 'inv-new', quantity_available: 100 }, error: null }),
    holds: [hold('a'), hold('b')],
    stock: () => ({ data: [position('a'), position('b')], error: null }),
    names: () => ({ data: [], error: null }),
  };
  mocks.from.mockImplementation(table);
  mocks.rpc.mockImplementation((name: string, args: Args) => answering(() => (
    name === 'get_inventory_position' ? server.stock() : server.rpc[name]?.(args) ?? { data: [], error: null })));
});
afterEach(() => vi.restoreAllMocks());

describe('Add Inventory', () => {
  const added = (id = 'inv-new'): Reply => ({ data: { status: 'added', inventory_id: id }, error: null });

  it('B1: a lost reply for an add that went through closes the window as added, without a second add', async () => {
    server.rpc.manual_inventory_add = () => LOST;
    server.rpc.get_request_status = () => status('saved', 'inv-new');
    await open();
    await fillAdd();
    pressIn('Add Inventory');
    await waitFor(() => expect(said('success')).toEqual(['Inventory record added']));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(callsTo('manual_inventory_add')).toHaveLength(1);
    expect(said('error')).toEqual([]);
  });

  it('B2: an add nobody can confirm locks the form, and Try again sends the very same request', async () => {
    server.rpc.manual_inventory_add = () => LOST;
    await open();
    await fillAdd();
    pressIn('Add Inventory');
    const retry = await within(addWindow()).findByRole('button', { name: 'Try again' });
    expect(within(addWindow()).getByRole('alert')).toHaveTextContent("We can't tell yet");
    expect(quantityBox()).toBeDisabled();
    expect(within(addWindow()).getByRole('button', { name: /SKU-B/ })).toBeDisabled();
    expect(within(addWindow()).getByRole('button', { name: 'Cancel' })).toBeEnabled();
    expect(mocks.toast).not.toHaveBeenCalled();
    server.rpc.manual_inventory_add = () => added();
    fireEvent.click(retry);
    await waitFor(() => expect(said('success')).toEqual(['Inventory record added']));
    const [first, second] = callsTo('manual_inventory_add');
    expect(second).toEqual(first);
    expect(first).toMatchObject({ p_product_id: 'product-a', p_quantity: 5, p_performed_by: 'admin-1' });
  });

  it('B3: a double click sends one add', async () => {
    server.rpc.manual_inventory_add = () => added();
    await open();
    await fillAdd();
    await pressTwice(within(addWindow()).getByRole('button', { name: 'Add Inventory' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(callsTo('manual_inventory_add')).toHaveLength(1);
  });

  it('B4: a refusal shows the reason and keeps what was typed; the corrected add works', async () => {
    server.rpc.manual_inventory_add = () => refusal('Inventory record already exists for this product at this location');
    await open();
    await fillAdd();
    pressIn('Add Inventory');
    await waitFor(() => expect(said('error')[0]).toContain('already exists'));
    expect(quantityBox()).toBeEnabled();
    expect(quantityBox()).toHaveValue(5);
    server.rpc.manual_inventory_add = () => added();
    pressIn(/SKU-B/);
    pressIn('Add Inventory');
    await waitFor(() => expect(said('success')).toEqual(['Inventory record added']));
    const [first, second] = callsTo('manual_inventory_add');
    expect(second.p_product_id).toBe('product-b');
    expect(second.p_idempotency_key).not.toBe(first.p_idempotency_key);
  });

  it('B5 (#4334): an add closed while checking never closes or clears the form opened after it', async () => {
    const lookup = byHand();
    server.rpc.manual_inventory_add = () => LOST;
    server.rpc.get_request_status = () => lookup.promise;
    await open();
    await fillAdd('A');
    pressIn('Add Inventory');
    await waitFor(() => expect(callsTo('get_request_status')).toHaveLength(1));
    pressIn('Cancel');
    await fillAdd('B', '7');
    await lookup.give(status('saved', 'inv-new'));
    expect(quantityBox()).toHaveValue(7);
    expect(said('success')).toEqual([]);
    expect(await within(addWindow()).findByText(/last inventory record you added went through/i)).toBeInTheDocument();
  });

  it.each([
    ['still there', { data: { id: 'inv-new' }, error: null }, 'success', 'Inventory record added: Product A'],
    ['deleted since', { data: null, error: null }, 'warning', 'Product A was added to inventory, but someone has deleted it since.'],
  ] as const)('B5: a form opened during a late row check waits for its news, then is free (%s)', async (_case, row, kind, news) => {
    const check = byHand();
    server.rpc.manual_inventory_add = () => added();
    server.row = () => check.promise;
    await open();
    await fillAdd('A');
    pressIn('Add Inventory');
    await waitFor(() => expect(callsTo('manual_inventory_add')).toHaveLength(1));
    await waitFor(() => expect(within(addWindow()).getByRole('button', { name: 'Cancel' })).toBeEnabled());
    expect(quantityBox()).toBeDisabled();
    pressIn('Cancel');
    fireEvent.click(screen.getByRole('button', { name: 'Add Inventory' }));
    expect(quantityBox()).toBeDisabled();
    expect(within(addWindow()).getByRole('button', { name: /Checking/ })).toBeDisabled();
    await check.give(row);
    await waitFor(() => expect(said(kind)).toEqual([news]));
    expect(quantityBox()).toBeEnabled();
    expect(callsTo('manual_inventory_add')).toHaveLength(1);
  });

  it('B6: an add whose row was deleted since says so, unlocks, and only the next press adds again', async () => {
    server.rpc.manual_inventory_add = () => added();
    server.row = () => ({ data: null, error: null });
    await open();
    await fillAdd();
    pressIn('Add Inventory');
    expect(await within(addWindow()).findByText(/someone has deleted it since/i)).toBeInTheDocument();
    expect(said('success')).toEqual([]);
    expect(quantityBox()).toBeEnabled();
    expect(quantityBox()).toHaveValue(5);
    expect(callsTo('manual_inventory_add')).toHaveLength(1);
    server.row = () => ({ data: { id: 'inv-new' }, error: null });
    pressIn('Add Inventory');
    await waitFor(() => expect(said('success')).toEqual(['Inventory record added']));
    const [first, second] = callsTo('manual_inventory_add');
    expect(second.p_idempotency_key).not.toBe(first.p_idempotency_key);
  });

  it('B6: a row check that fails still counts as added, since the add did happen', async () => {
    server.rpc.manual_inventory_add = () => added();
    server.row = () => LOST;
    await open();
    await fillAdd();
    pressIn('Add Inventory');
    await waitFor(() => expect(said('success')).toEqual(['Inventory record added']));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('reopened after an unconfirmed add: other content asks first, the same content is the same request', async () => {
    server.rpc.manual_inventory_add = () => LOST;
    await open();
    await fillAdd('A');
    pressIn('Add Inventory');
    await within(addWindow()).findByRole('button', { name: 'Try again' });
    pressIn('Cancel');
    await fillAdd('B');
    expect(within(addWindow()).getByRole('alert')).toHaveTextContent('may have gone through');
    pressIn('Add Inventory');
    const question = await screen.findByRole('alertdialog');
    expect(callsTo('manual_inventory_add')).toHaveLength(1);
    fireEvent.click(within(question).getByRole('button', { name: 'Cancel' }));
    expect(quantityBox()).toHaveValue(5);
    pressIn(/SKU-A/);
    server.rpc.manual_inventory_add = () => added();
    pressIn('Add Inventory');
    await waitFor(() => expect(said('success')).toEqual(['Inventory record added']));
    const [first, second] = callsTo('manual_inventory_add');
    expect(second).toEqual(first);
  });

  it('"Add anyway" sends the other content as its own request', async () => {
    server.rpc.manual_inventory_add = () => LOST;
    await open();
    await fillAdd('A');
    pressIn('Add Inventory');
    await within(addWindow()).findByRole('button', { name: 'Try again' });
    pressIn('Cancel');
    await fillAdd('B');
    pressIn('Add Inventory');
    server.rpc.manual_inventory_add = () => added();
    fireEvent.click(await screen.findByRole('button', { name: 'Add anyway' }));
    await waitFor(() => expect(callsTo('manual_inventory_add')).toHaveLength(2));
    const [first, second] = callsTo('manual_inventory_add');
    expect(second.p_product_id).toBe('product-b');
    expect(second.p_idempotency_key).not.toBe(first.p_idempotency_key);
  });

  it.each([['an empty reply', { data: null, error: null }], ['a reply without an id', { data: { status: 'added' }, error: null }]])(
    'B12: %s ends in "can\'t tell yet", never a stuck button', async (_what, reply) => {
      server.rpc.manual_inventory_add = () => reply;
      await open();
      await fillAdd();
      pressIn('Add Inventory');
      expect(await within(addWindow()).findByRole('button', { name: 'Try again' })).toBeEnabled();
    });

  it('the window cannot be closed while the add is being sent', async () => {
    const save = byHand();
    server.rpc.manual_inventory_add = () => save.promise;
    await open();
    await fillAdd();
    pressIn('Add Inventory');
    await waitFor(() => expect(callsTo('manual_inventory_add')).toHaveLength(1));
    expect(within(addWindow()).getByRole('button', { name: 'Cancel' })).toBeDisabled();
    fireEvent.keyDown(addWindow(), { key: 'Escape' });
    expect(addWindow()).toBeInTheDocument();
    await save.give(added());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('the list is read again when it has to be checked, and after the add', async () => {
    server.rpc.manual_inventory_add = () => LOST;
    await open();
    await fillAdd();
    let reads = stockReads();
    pressIn('Add Inventory');
    const retry = await within(addWindow()).findByRole('button', { name: 'Try again' });
    server.rpc.manual_inventory_add = () => refusal('Inventory record already exists');
    fireEvent.click(retry);
    await waitFor(() => expect(stockReads()).toBe(reads + 1));
    // The same when the window is opened again and still says so.
    pressIn('Cancel');
    fireEvent.click(screen.getByRole('button', { name: 'Add Inventory' }));
    await waitFor(() => expect(stockReads()).toBe(reads + 2));
    expect(within(addWindow()).getByRole('alert')).toHaveTextContent('Check the inventory list');
    pressIn(/SKU-A/);
    fireEvent.change(quantityBox(), { target: { value: '5' } });
    reads = stockReads();
    server.rpc.manual_inventory_add = () => added();
    pressIn('Add Inventory');
    await waitFor(() => expect(said('success')).toHaveLength(1));
    expect(stockReads()).toBe(reads + 1);
  });

  it('an earlier add confirmed only now is read into the list', async () => {
    server.rpc.manual_inventory_add = () => LOST;
    await open();
    await fillAdd('A');
    pressIn('Add Inventory');
    await within(addWindow()).findByRole('button', { name: 'Try again' });
    let reads = stockReads();
    pressIn('Cancel');
    // Closed without an answer: the list is where the person looks next.
    await waitFor(() => expect(stockReads()).toBe(reads + 1));
    reads = stockReads();
    const lookup = byHand();
    server.rpc.get_request_status = () => lookup.promise;
    fireEvent.click(screen.getByRole('button', { name: 'Add Inventory' }));
    await waitFor(() => expect(stockReads()).toBe(reads + 1));
    await lookup.give(status('saved', 'inv-new'));
    await within(addWindow()).findByText(/last inventory record you added went through/i);
    await waitFor(() => expect(stockReads()).toBe(reads + 2));
  });

  it('Cancel while the add is still being checked reads the list, and keeps it when that fails', async () => {
    const lookup = byHand();
    server.rpc.manual_inventory_add = () => LOST;
    server.rpc.get_request_status = () => lookup.promise;
    await open();
    await fillAdd();
    pressIn('Add Inventory');
    await within(addWindow()).findByText(/Checking whether/i);
    const reads = stockReads();
    server.stock = () => LOST;
    pressIn('Cancel');
    await waitFor(() => expect(stockReads()).toBe(reads + 1));
    expect(await screen.findByText(/^The inventory list could not be refreshed/)).toBeInTheDocument();
    expect(said('error').filter((message) => message.startsWith('Failed to load'))).toEqual([]);
    await lookup.give(status('not_found'));
  });

  it('a Try again that adds reads the list once', async () => {
    server.rpc.manual_inventory_add = () => LOST;
    await open();
    await fillAdd();
    pressIn('Add Inventory');
    const retry = await within(addWindow()).findByRole('button', { name: 'Try again' });
    const reads = stockReads();
    server.rpc.manual_inventory_add = () => added();
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(stockReads()).toBeGreaterThan(reads));
    expect(stockReads()).toBe(reads + 1);
  });

  it('a list that cannot be read is emptied after a finished add, and kept when it only has to be checked', async () => {
    server.rpc.manual_inventory_add = () => LOST;
    await open();
    await fillAdd();
    pressIn('Add Inventory');
    const retry = await within(addWindow()).findByRole('button', { name: 'Try again' });
    server.stock = () => LOST;
    server.rpc.manual_inventory_add = () => refusal('Inventory record already exists');
    fireEvent.click(retry);
    expect(await screen.findByText(/^The inventory list could not be refreshed/)).toBeInTheDocument();
    expect(said('error').filter((message) => message.startsWith('Failed to load'))).toEqual([]);
    server.rpc.manual_inventory_add = () => added();
    pressIn('Add Inventory');
    await waitFor(() => expect(said('error')).toContain('Failed to load inventory. Please try again.'));
  });

  it('the "deleted since" message is about its own product only', async () => {
    server.rpc.manual_inventory_add = () => added();
    server.row = () => ({ data: null, error: null });
    await open();
    await fillAdd('A');
    pressIn('Add Inventory');
    await within(addWindow()).findByText(/someone has deleted it since/i);
    pressIn(/SKU-B/);
    expect(within(addWindow()).queryByText(/someone has deleted it since/i)).toBeNull();
  });

  it.each([['the add', 'save'], ['the row check', 'check']] as const)(
    'an add that finishes after leaving during %s is told once, and a page opened since shows it', async (_what, waitsFor) => {
      const answer = byHand();
      server.rpc.manual_inventory_add = () => (waitsFor === 'save' ? answer.promise : added());
      if (waitsFor === 'check') server.row = () => answer.promise;
      const view = await open();
      await fillAdd();
      pressIn('Add Inventory');
      await waitFor(() => expect(callsTo('manual_inventory_add')).toHaveLength(1));
      if (waitsFor === 'check') await waitFor(() => expect(within(addWindow()).getByRole('button', { name: 'Cancel' })).toBeEnabled());
      view.unmount();
      await open();
      const reads = stockReads();
      await answer.give(waitsFor === 'save' ? added() : { data: { id: 'inv-new' }, error: null });
      await waitFor(() => expect(said('success')).toEqual(['Inventory record added: Product A']));
      expect(stockReads()).toBe(reads + 1);
    });

  it('an add that finishes after someone else signed in says nothing to them', async () => {
    const check = byHand();
    server.rpc.manual_inventory_add = () => added();
    server.row = () => check.promise;
    const view = await open();
    await fillAdd();
    pressIn('Add Inventory');
    await waitFor(() => expect(within(addWindow()).getByRole('button', { name: 'Cancel' })).toBeEnabled());
    mocks.user.id = 'admin-2';
    view.rerender(page());
    await check.give({ data: { id: 'inv-new' }, error: null });
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it('a refusal that lands after leaving the page names the product and stays until dismissed', async () => {
    const save = byHand();
    server.rpc.manual_inventory_add = () => save.promise;
    const view = await open();
    await fillAdd();
    pressIn('Add Inventory');
    await waitFor(() => expect(callsTo('manual_inventory_add')).toHaveLength(1));
    view.unmount();
    await save.give(refusal('Inventory record already exists'));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('error', expect.stringContaining('Product A'), { sticky: true }));
  });
});

describe('Release a hold', () => {
  const released = (id: string): Reply => ({ data: { status: 'released', hold_id: id }, error: null });

  it('B7: hold A with a lost reply and hold B are both released once, each under its own key', async () => {
    const lookup = byHand();
    server.rpc.release_inventory_hold = ({ p_hold_id }) => (p_hold_id === 'hold-a' ? LOST : released('hold-b'));
    server.rpc.get_request_status = () => lookup.promise;
    await open();
    release(0);
    await waitFor(() => expect(callsTo('get_request_status')).toHaveLength(1));
    expect(lines()[0]).toHaveTextContent('Product A, 5, Farm A');
    // B's release reloads the list, now without A, and the panel is folded away: A's line is still there.
    server.holds = [];
    release(0);
    await waitFor(() => expect(said('success')).toEqual(['Hold released: Product B, 5, Farm B']));
    await waitFor(() => expect(screen.queryByText(/Active Holds \(/)).toBeNull());
    expect(lines()).toHaveLength(1);
    await lookup.give(status('saved', 'hold-a'));
    await waitFor(() => expect(said('success')).toContain('Hold released: Product A, 5, Farm A'));
    expect(lines()).toHaveLength(0);
    const calls = callsTo('release_inventory_hold');
    expect(calls.map((call) => call.p_hold_id)).toEqual(['hold-a', 'hold-b']);
    expect(calls[0].p_idempotency_key).not.toBe(calls[1].p_idempotency_key);
    expect(said('error')).toEqual([]);
  });

  it('B3: the same hold cannot be started twice while its line is there', async () => {
    const save = byHand();
    server.rpc.release_inventory_hold = () => save.promise;
    await open();
    await pressTwice(screen.getAllByRole('button', { name: 'Release' })[0]);
    await waitFor(() => expect(callsTo('release_inventory_hold')).toHaveLength(1));
    expect(lines()).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'See top of page' })).toBeDisabled();
    await save.give(released('hold-a'));
    await waitFor(() => expect(lines()).toHaveLength(0));
    expect(callsTo('release_inventory_hold')).toHaveLength(1);
  });

  it('B8: a hold someone else released first is said to be already released, not unclear', async () => {
    server.rpc.release_inventory_hold = () => ({ data: { status: 'already_released' }, error: null });
    await open();
    release();
    await waitFor(() => expect(said('success')).toEqual(['That hold was already released: Product A, 5, Farm A']));
    expect(lines()).toHaveLength(0);
    expect(callsTo('get_request_status')).toHaveLength(0);
  });

  it('B2 and B13: unclear stays on its line; Try again repeats it, Dismiss drops it, a new press is a new request', async () => {
    server.rpc.release_inventory_hold = () => LOST;
    await open();
    release();
    fireEvent.click(await within(await screen.findByTestId('stock-action-line')).findByRole('button', { name: /^Try again/ }));
    await waitFor(() => expect(callsTo('release_inventory_hold')).toHaveLength(2));
    fireEvent.click(await screen.findByRole('button', { name: /^Dismiss/ }));
    expect(lines()).toHaveLength(0);
    server.rpc.release_inventory_hold = () => released('hold-a');
    release();
    await waitFor(() => expect(said('success')).toEqual(['Hold released: Product A, 5, Farm A']));
    const keys = callsTo('release_inventory_hold').map((call) => call.p_idempotency_key);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('a refusal names the hold, and after an unclear try says that one may have gone through', async () => {
    server.rpc.release_inventory_hold = () => refusal('Only active admins can release holds');
    await open();
    release();
    await waitFor(() => expect(said('error')).toHaveLength(1));
    expect(said('error')[0]).toContain('Product A, 5, Farm A');
    expect(said('error')[0]).not.toContain('may have gone through');
    expect(lines()).toHaveLength(0);

    server.rpc.release_inventory_hold = () => LOST;
    release();
    const retry = await screen.findByRole('button', { name: /^Try again/ });
    server.rpc.release_inventory_hold = () => refusal('Only active admins can release holds');
    fireEvent.click(retry);
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('error', expect.stringContaining('may have gone through'), { sticky: true }));
  });

  it('both lists are read again when the line sends the person there, and on Dismiss', async () => {
    server.rpc.release_inventory_hold = () => { server.holds = [hold('b')]; return LOST; };
    await open();
    const reads = stockReads();
    release();
    const dismiss = await screen.findByRole('button', { name: /^Dismiss/ });
    await waitFor(() => expect(screen.queryByText('Farm A')).toBeNull());
    expect(stockReads()).toBe(reads + 1);
    server.holds = [];
    dismiss.focus();
    fireEvent.click(dismiss);
    await waitFor(() => expect(screen.queryByText('Farm B')).toBeNull());
    expect(stockReads()).toBe(reads + 2);
    // The pressed button is gone; the keyboard stays where the lines are.
    expect(document.activeElement).toHaveAttribute('role', 'status');
  });

  it('with the connection down, an unclear line keeps both lists and what is being typed, and says they may be old', async () => {
    server.rpc.release_inventory_hold = () => LOST;
    await open();
    fireEvent.click(screen.getByRole('button', { name: /^Edit/ }));
    const typed = screen.getAllByRole('spinbutton')[0];
    fireEvent.change(typed, { target: { value: '7' } });
    server.stock = () => LOST;
    server.holds = null;
    release();
    fireEvent.click(await screen.findByRole('button', { name: /^Dismiss/ }));
    expect(await screen.findByText('The inventory list and Active Holds could not be refreshed and may be out of date.')).toBeInTheDocument();
    expect(screen.getAllByRole('spinbutton')[0]).toHaveValue(7);
    expect(screen.getByText('Farm A')).toBeInTheDocument();
    expect(said('error')).toEqual([]);
    // The note stays until a read succeeds, and names only the list it is about.
    const reading = byHand();
    server.stock = () => reading.promise;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByRole('button', { name: 'Refreshing...' })).toBeDisabled();
    expect(document.activeElement).toHaveTextContent(/may be out of date/);
    await reading.give({ data: [position('a'), position('b')], error: null });
    expect(await screen.findByText('Active Holds could not be refreshed and may be out of date.')).toBeInTheDocument();
    server.holds = [hold('b')];
    server.stock = () => LOST;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('The inventory list could not be refreshed and may be out of date.')).toBeInTheDocument();
    expect(screen.queryByText('Farm A')).toBeNull();
    server.stock = () => ({ data: [position('a'), position('b')], error: null });
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(screen.queryByText(/may be out of date/)).toBeNull());
  });

  it('lists already emptied are not also called out of date', async () => {
    server.rpc.release_inventory_hold = ({ p_hold_id }) => (p_hold_id === 'hold-a' ? LOST : released('hold-b'));
    await open();
    release(0);
    const dismiss = await screen.findByRole('button', { name: /^Dismiss/ });
    server.stock = () => LOST;
    server.holds = null;
    release(0);
    await waitFor(() => expect(said('error')).toHaveLength(2));
    const reads = stockReads();
    fireEvent.click(dismiss);
    await waitFor(() => expect(stockReads()).toBe(reads + 1));
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByText(/may be out of date/)).toBeNull();
  });

  it('holds known to be out of date are still emptied when a failed read overtakes them waiting for names', async () => {
    const names = byHand();
    server.rpc.release_inventory_hold = ({ p_hold_id }) => (p_hold_id === 'hold-a' ? LOST : released('hold-b'));
    await open();
    release(0);
    const dismiss = await screen.findByRole('button', { name: /^Dismiss/ });
    server.holds = [{ ...hold('a'), created_by: 'admin-1' }];
    server.names = () => names.promise;
    release(0);
    await waitFor(() => expect(namesAsked()).toBe(1));
    server.holds = null;
    fireEvent.click(dismiss);
    await waitFor(() => expect(said('error')).toEqual(['Failed to load inventory holds.']));
    await names.give({ data: [], error: null });
    expect(screen.queryByText('Farm B')).toBeNull();
  });

  it('a list known to be out of date is still emptied when an unclear line reloads over it', async () => {
    const stock = byHand();
    server.rpc.release_inventory_hold = ({ p_hold_id }) => (p_hold_id === 'hold-a' ? LOST : released('hold-b'));
    await open();
    release(0);
    const dismiss = await screen.findByRole('button', { name: /^Dismiss/ });
    await waitFor(() => expect(stockReads()).toBe(2));
    server.stock = () => stock.promise;
    release(0);
    await waitFor(() => expect(stockReads()).toBe(3));
    fireEvent.click(dismiss);
    await waitFor(() => expect(stockReads()).toBe(4));
    await stock.give(LOST);
    await waitFor(() => expect(said('error')).toEqual(['Failed to load inventory. Please try again.']));
    expect(screen.queryByRole('button', { name: 'Delete Inventory Item' })).toBeNull();
  });

  it('a release that finishes after leaving is told once, and a page opened since shows it', async () => {
    const save = byHand();
    server.rpc.release_inventory_hold = () => save.promise;
    const view = await open();
    release();
    await waitFor(() => expect(callsTo('release_inventory_hold')).toHaveLength(1));
    view.unmount();
    await open();
    expect(await screen.findByText('Farm A')).toBeInTheDocument();
    server.holds = [hold('b')];
    await save.give(released('hold-a'));
    await waitFor(() => expect(said('success')).toEqual(['Hold released: Product A, 5, Farm A']));
    await waitFor(() => expect(screen.queryByText('Farm A')).toBeNull());
  });

  it('a page opened since empties a list it cannot read after such a release', async () => {
    const save = byHand();
    server.rpc.release_inventory_hold = () => save.promise;
    const view = await open();
    release();
    await waitFor(() => expect(callsTo('release_inventory_hold')).toHaveLength(1));
    view.unmount();
    await open();
    server.holds = null;
    await save.give(released('hold-a'));
    await waitFor(() => expect(said('error')).toEqual(['Failed to load inventory holds.']));
  });

  it('a late answer after leaving for another page reads no list and shows no list error', async () => {
    const save = byHand();
    server.rpc.release_inventory_hold = () => save.promise;
    const view = await open();
    release();
    await waitFor(() => expect(callsTo('release_inventory_hold')).toHaveLength(1));
    view.unmount();
    const reads = stockReads();
    server.stock = () => LOST;
    await save.give(released('hold-a'));
    await waitFor(() => expect(said('success')).toHaveLength(1));
    expect(stockReads()).toBe(reads);
    expect(said('error')).toEqual([]);
  });

  it('an unsettled line survives a failed stock list and its reload', async () => {
    server.rpc.release_inventory_hold = ({ p_hold_id }) => (p_hold_id === 'hold-a' ? LOST : released('hold-b'));
    await open();
    release(0);
    await screen.findByRole('button', { name: /^Try again: / });
    server.stock = () => LOST;
    release(0);
    const reload = await screen.findAllByRole('button', { name: 'Try again' });
    server.stock = () => ({ data: [position('a')], error: null });
    fireEvent.click(reload[0]);
    await screen.findAllByRole('button', { name: 'Delete Inventory Item' });
    expect(lines()).toHaveLength(1);
    expect(callsTo('release_inventory_hold').filter((call) => call.p_hold_id === 'hold-a')).toHaveLength(1);
  });

  it('B9: another person on the same tab sees no line and no add window of the first', async () => {
    server.rpc.release_inventory_hold = () => LOST;
    const view = await open();
    release();
    await screen.findByRole('button', { name: /^Dismiss/ });
    await fillAdd();
    mocks.user.id = 'admin-2';
    view.rerender(page());
    expect(lines()).toHaveLength(0);
    expect(screen.queryByRole('dialog')).toBeNull();
    mocks.user.id = 'admin-1';
    view.rerender(page());
    await act(async () => { await Promise.resolve(); });
    expect(lines()).toHaveLength(0);
    expect(callsTo('release_inventory_hold')).toHaveLength(1);
  });
});

describe('Delete an inventory item', () => {
  const retired: Reply = { data: { status: 'retired', inventory_id: 'inv-a' }, error: null };
  const row = (quantity_available: number): Reply => ({ data: { id: 'inv-a', quantity_available }, error: null });

  it('B1: the window names the product and quantity, and a lost reply for a finished delete is told as done', async () => {
    server.rpc.retire_inventory_item = () => LOST;
    server.rpc.get_request_status = () => status('saved', 'inv-a');
    await open();
    expect(await askDelete()).toHaveTextContent('Product A');
    expect(screen.getByRole('alertdialog')).toHaveTextContent('100 GAL');
    fireEvent.click(screen.getByRole('button', { name: 'Delete Item' }));
    await waitFor(() => expect(said('success')).toEqual([expect.stringContaining('Inventory item deleted: Product A')]));
    expect(callsTo('retire_inventory_item')).toEqual([
      { p_inventory_id: 'inv-a', p_performed_by: 'admin-1', p_idempotency_key: expect.any(String) },
    ]);
    expect(lines()).toHaveLength(0);
  });

  async function unclearDelete() {
    server.rpc.retire_inventory_item = () => LOST;
    await open();
    await confirmDelete();
    return screen.findByRole('button', { name: /^Try again/ });
  }

  it.each([['the same quantity', row(100)], ['no row any more', { data: null, error: null }]])(
    'B11: Try again with %s sends the very same request', async (_what, reply) => {
      const retry = await unclearDelete();
      server.rpc.retire_inventory_item = () => retired;
      server.row = () => reply;
      fireEvent.click(retry);
      await waitFor(() => expect(said('success')).toHaveLength(1));
      const [first, second] = callsTo('retire_inventory_item');
      expect(second).toEqual(first);
    });

  it('B11: Try again after the quantity changed sends nothing, says why until dismissed, and reloads', async () => {
    const retry = await unclearDelete();
    server.row = () => row(40);
    let reloaded = (_reply: Reply) => {};
    server.stock = () => new Promise<Reply>((resolve) => { reloaded = resolve; });
    fireEvent.click(retry);
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('error', expect.stringMatching(/Product A.*changed/), { sticky: true }));
    // The list still shows the old quantity, so the item cannot be deleted from it yet.
    expect(lines()).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /^Try again/ })).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete Inventory Item' })[0]);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    reloaded({ data: [{ ...position('a'), quantity_available: 40 }, position('b')], error: null });
    await waitFor(() => expect(lines()).toHaveLength(0));
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete Inventory Item' })[0]);
    expect(await screen.findByRole('alertdialog')).toHaveTextContent(/Product A, 40/);
    expect(callsTo('retire_inventory_item')).toHaveLength(1);
  });

  it('B11: Try again when the quantity cannot be read sends nothing and keeps the line', async () => {
    const retry = await unclearDelete();
    server.row = () => LOST;
    await pressTwice(retry);
    await waitFor(() => expect(said('error')).toHaveLength(1));
    expect(lines()).toHaveLength(1);
    expect(callsTo('retire_inventory_item')).toHaveLength(1);
    expect(screen.getByRole('button', { name: /^Try again/ })).toBeEnabled();
  });

  it('B11: a reload that another one overtook does not free the item while the old quantity shows', async () => {
    const retry = await unclearDelete();
    await waitFor(() => expect(stockReads()).toBe(2));
    server.row = () => row(40);
    const [first, second] = [byHand(), byHand()];
    const answers = [first.promise, second.promise];
    server.stock = () => answers.shift()!;
    fireEvent.click(retry);
    await waitFor(() => expect(stockReads()).toBe(3));
    server.rpc.release_inventory_hold = () => ({ data: { status: 'released', hold_id: 'hold-a' }, error: null });
    release();
    await waitFor(() => expect(stockReads()).toBe(4));
    const now40: Reply = { data: [{ ...position('a'), quantity_available: 40 }, position('b')], error: null };
    await first.give(now40);
    expect(lines()).toHaveLength(1);
    await second.give(now40);
    await waitFor(() => expect(lines()).toHaveLength(0));
    expect(await askDelete()).toHaveTextContent(/Product A, 40/);
  });

  it('B11: when the stock reload never answers, the line gets its buttons back', async () => {
    const retry = await unclearDelete();
    server.row = () => row(40);
    server.stock = () => new Promise<Reply>(() => {});
    quickWaits.push(15_000);
    fireEvent.click(retry);
    expect(await screen.findByRole('button', { name: /^Dismiss/ })).toBeEnabled();
    expect(said('error')).toHaveLength(1);
    expect(callsTo('retire_inventory_item')).toHaveLength(1);
  });

  it('B11: leaving while the stock is checked sends nothing and says nothing afterwards', async () => {
    const retry = await unclearDelete();
    await waitFor(() => expect(stockReads()).toBe(2));
    const check = byHand();
    server.row = () => check.promise;
    retry.focus();
    fireEvent.click(retry);
    expect(document.activeElement).toHaveAttribute('role', 'status');
    cleanup();
    await check.give(row(40));
    await act(async () => { await Promise.resolve(); });
    expect(callsTo('retire_inventory_item')).toHaveLength(1);
    expect(stockReads()).toBe(2);
    expect(said('error')).toEqual([]);
  });

  it('an unclear delete is reported', async () => {
    await unclearDelete();
    expect(mocks.captureException).toHaveBeenCalledWith(
      expect.anything(), { tags: { source: 'critical_action', action: 'retire_inventory_item' } },
    );
  });

  it('B12: an empty reply ends in "can\'t tell yet", with both buttons', async () => {
    server.rpc.retire_inventory_item = () => ({ data: null, error: null });
    await open();
    await confirmDelete();
    expect(await screen.findByRole('button', { name: /^Try again/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: /^Dismiss/ })).toBeEnabled();
  });

  it('an open delete question goes away when someone else signs in', async () => {
    const view = await open();
    await askDelete();
    mocks.user.id = 'admin-2';
    view.rerender(page());
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('two items: each delete has its own key, and the same item cannot be started twice', async () => {
    server.rpc.retire_inventory_item = () => LOST;
    await open();
    await confirmDelete(0);
    await screen.findByRole('button', { name: /^Try again/ });
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete Inventory Item' })[0]);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await confirmDelete(1);
    await waitFor(() => expect(callsTo('retire_inventory_item')).toHaveLength(2));
    const [first, second] = callsTo('retire_inventory_item');
    expect(second.p_inventory_id).toBe('inv-b');
    expect(second.p_idempotency_key).not.toBe(first.p_idempotency_key);
  });

  it('a refusal names the item, keeps nothing on the page, and is reported', async () => {
    server.rpc.retire_inventory_item = () => refusal('Cannot delete: item has active holds');
    await open();
    await confirmDelete();
    await waitFor(() => expect(said('error')[0]).toMatch(/Product A.*active holds/));
    expect(lines()).toHaveLength(0);
    expect(mocks.captureException).toHaveBeenCalledWith(
      expect.anything(), { tags: { source: 'critical_action', action: 'retire_inventory_item' } },
    );
  });

  it('a refusal that lands after leaving the page stays until dismissed', async () => {
    const save = byHand();
    server.rpc.retire_inventory_item = () => save.promise;
    const view = await open();
    await confirmDelete();
    await waitFor(() => expect(callsTo('retire_inventory_item')).toHaveLength(1));
    view.unmount();
    await save.give(refusal('Cannot delete: item has active holds'));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('error', expect.stringContaining('Product A'), { sticky: true }));
  });
});
