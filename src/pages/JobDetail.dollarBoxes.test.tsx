/**
 * JobDetail.dollarBoxes.test.tsx — chemical cost and price are typed in dollars (issue 4516, contract
 * 2026-12-22 "Dollars (PR B)"). Whole cents stay the only value that is totalled, saved or put in a recipe.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { mockFrom, mockRpc, mockToast, network } = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  mockToast: vi.fn(),
  network: vi.fn(() => Promise.reject(new Error('A test must not use the network'))),
}));
const authRole = vi.hoisted(() => ({ current: 'sales_rep' }));
/** On only for the tank-stock tests: the page then reads whether the job takes its stock from tanks. */
const sourcing = vi.hoisted(() => ({ ready: false }));

let openReads = 0;
function buildChain(result: { data: unknown; error: unknown }): Record<string, unknown> {
  const self: Record<string, unknown> = {};
  for (const m of ['select', 'insert', 'update', 'upsert', 'delete', 'eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'like', 'ilike', 'is',
    'in', 'contains', 'range', 'filter', 'not', 'or', 'match', 'order', 'limit', 'single', 'maybeSingle', 'returns', 'overlaps', 'abortSignal']) {
    self[m] = () => self;
  }
  const promise = Promise.resolve({ ...result, count: Array.isArray(result.data) ? result.data.length : null });
  openReads += 1;
  void promise.then(() => { openReads -= 1; });
  self.then = promise.then.bind(promise);
  self.catch = promise.catch.bind(promise);
  self.finally = promise.finally.bind(promise);
  return self;
}

vi.mock('../lib/jobSourcedFrom', async (orig) => ({
  ...(await (orig() as Promise<Record<string, unknown>>)),
  get FIELD_SOURCED_FROM_DB_READY() { return sourcing.ready; },
}));
// Both clients are replaced: a real supabaseUntyped goes to the network, and nothing else stops it.
vi.mock('../lib/db', async (importOriginal) => ({
  ...(await (importOriginal() as Promise<Record<string, unknown>>)),
  supabase: { from: mockFrom, rpc: mockRpc, storage: { from: vi.fn() } },
  supabaseUntyped: { from: mockFrom, rpc: mockRpc, storage: { from: vi.fn() } },
}));
vi.mock('../lib/costFields', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/costFields')>()),
  withAdminCost: async (_table: string, row: unknown) => row,
  withAdminCosts: async (_table: string, rows: readonly unknown[]) => [...rows],
  withAdminNestedCosts: async (_table: string, rows: readonly unknown[]) => [...rows],
}));
vi.mock('../lib/jobStaleEdit', async (orig) => ({
  ...(await (orig() as Promise<Record<string, unknown>>)),
  readJobEditVersion: async () => ({ core: 'v', dispatches: [], rev: 'r' }),
}));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: 'user-1', role: authRole.current, full_name: 'Test User' }, role: authRole.current }),
}));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));
vi.mock('../components/team/RelatedNotes', () => ({ default: () => null }));
vi.mock('../components/jobs/JobAttachments', () => ({ default: () => null }));
vi.mock('../components/jobs/JobFieldMap', () => ({ default: () => null }));
vi.mock('../hooks/usePageMeta', () => ({ usePageMeta: () => {} }));
vi.mock('../hooks/useUnsavedChanges', () => ({ useUnsavedChanges: () => ({ state: 'unblocked', reset: vi.fn(), proceed: vi.fn() }) }));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));

import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import JobDetail from './JobDetail';
import { MONEY_PRECISION_MESSAGE } from '../lib/parseCents';

const PRODUCT = {
  id: 'prod-1', product_name: 'Ounce Herbicide', product_form: 'liquid', is_active: true, unit_size: 'Gal', inventory_unit: 'Gal',
  rate_unit: 'fl oz/ac', rate_per_acre: 32, current_cost: 20, tier1_price: 27, tier2_price: 27, tier3_price: 24, no_cost_item: false,
};
const OTHER = { ...PRODUCT, id: 'prod-2', product_name: 'Plain Adjuvant', tier1_price: 12, current_cost: 5 };
const NO_COST = { ...PRODUCT, id: 'prod-3', product_name: 'Farmer Surfactant', current_cost: null };
const LINE = {
  id: 'jc-1', product_id: 'prod-1', product: { product_name: 'Ounce Herbicide', product_form: 'liquid' }, quantity: 20, unit: 'Gal',
  rate_per_acre: 32, rate_unit: 'fl oz/ac', cost_per_unit_cents: 2000, price_per_unit_cents: 2700, customer_supplied: false,
  sort_order: 0, driver: 'rate',
};
const JOB = {
  id: 'job-1', job_number: 'J-0001', job_date: '2026-08-19', customer_id: 'cust-1', applicator_id: null, status: 'scheduled',
  customer: { farm_name: 'Farm One' }, vehicle: null, quote: null, quote_section: null, job_field_shares: [], applied_info: null,
  job_fields: [{ id: 'jf-1', acres_to_treat: 80, field: { field_name: 'North' } }], job_chemicals: [LINE] as object[],
};
const RECIPE_ITEM = {
  id: 'ri-1', recipe_id: 'recipe-1', product_id: 'prod-1', product_name: 'Ounce Herbicide', quantity: 20, unit: 'Gal', rate_per_acre: null,
  sort_order: 0, notes: null, price_per_unit_cents: 2550,
};
const PROGRAMS = JSON.stringify([{ id: 'prog-1', name: 'Corn Post', crop_type: 'Corn', season: 2026, is_active: true,
  items: [{ product_id: 'prod-1', product_name: 'Ounce Herbicide', rate: 32, rate_unit: 'fl oz/ac' }] }]);

let customerById: () => unknown = () => buildChain({ data: null, error: null });
let recipeItems: () => unknown = () => buildChain({ data: [RECIPE_ITEM], error: null });

async function pageSettled() {
  for (let quiet = 0; quiet < 3;) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    quiet = openReads === 0 ? quiet + 1 : 0;
  }
}

async function openJob(job: object = JOB) {
  mockFrom.mockImplementation((table: string) => {
    const list = (data: unknown) => buildChain({ data, error: null });
    if (table === 'jobs') return list(job);
    if (table === 'customers') {
      const chain = list([{ id: 'cust-1', farm_name: 'Farm One', assigned_tier: 1, is_active: true }, { id: 'cust-3', farm_name: 'Farm Three', assigned_tier: 3, is_active: true }]);
      chain.maybeSingle = () => customerById();
      return chain;
    }
    if (table === 'products') return list([PRODUCT, OTHER, NO_COST]);
    // Each line's supplier, read on its own when the page knows about sourcing: none picked.
    if (table === 'job_chemicals') return list((job as typeof JOB).job_chemicals.map((line) => ({ id: (line as typeof LINE).id, source_vendor_id: null })));
    if (table === 'unit_conversions') {
      return list([{ id: 'uc-floz', unit: 'fl oz', factor_oz: 1, unit_type: 'liquid' }, { id: 'uc-gal', unit: 'Gal', factor_oz: 128, unit_type: 'liquid' }]);
    }
    if (table === 'blend_recipes') return list([{ id: 'recipe-1', name: 'Spring Mix', is_active: true }]);
    if (table === 'blend_recipe_items') return recipeItems();
    if (table === 'app_settings') {
      const chain = list(null);
      chain.eq = (_column: unknown, key: unknown) => list(key === 'crop_programs' ? { setting_value: PROGRAMS } : null);
      return chain;
    }
    return list([]);
  });
  const view = render(<RouterProvider router={createMemoryRouter([{ path: '/jobs/:id', element: <JobDetail /> }],
    { initialEntries: ['/jobs/job-1?tab=chemicals'] })} />);
  await screen.findByRole('heading', { name: /^Chemicals/ });
  await pageSettled();
  return view;
}

const priceBox = () => screen.getByLabelText(/^Price \$\//) as HTMLInputElement;
const costBox = () => screen.getByLabelText(/^Cost \$\//) as HTMLInputElement;
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const numberBox = (label: string) => screen.getByText(label).nextElementSibling as HTMLInputElement;
const selectAfter = (label: string) => screen.getByText(label).parentElement!.querySelector('select')!;
const save = async () => { await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Save Changes$/ })); }); };
const savedJob = () => mockRpc.mock.calls.filter(([name]) => name === 'save_job').map(([, args]) => args as {
  p_job_payload: Record<string, unknown>; p_chemicals: Record<string, unknown>[];
});
const pickCustomer = (id: string) => type([...document.querySelectorAll('select')].find((el) => [...el.options].some((o) => o.value === 'cust-3'))!, id);
async function pickProduct(name: RegExp) {
  const box = screen.getByPlaceholderText('Select product...');
  fireEvent.click(box);
  type(box, name.source.split(' ')[0]);
  fireEvent.click(await screen.findByRole('option', { name }));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', network);
  authRole.current = 'sales_rep';
  customerById = () => buildChain({ data: null, error: null });
  recipeItems = () => buildChain({ data: [RECIPE_ITEM], error: null });
  mockRpc.mockImplementation((fn: string) => Promise.resolve({
    data: fn === 'save_job' ? { success: true, job_id: 'job-1', is_new: false } : fn === 'save_blend_recipe' ? { recipe_id: 'recipe-2', created: true } : null,
    error: null,
  }));
});
afterEach(() => {
  expect(network).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

describe('a job line priced in dollars', () => {
  it('shows a saved price in dollars per its unit', async () => {
    await openJob();
    expect(screen.getByLabelText('Price $/Gal')).toHaveValue('27.00');
    expect(screen.getByText('An estimate. Each farm is billed its own Firm quote or price level.')).toBeInTheDocument();
    expect(screen.getByText('Total Price: $540.00')).toBeInTheDocument();
    expect(screen.queryByText(/¢/)).toBeNull();
  });

  it('still says the price is an estimate once the job is completed and the box is locked', async () => {
    await openJob({ ...JOB, status: 'completed' });
    expect(screen.getByLabelText('Price $/Gal')).toBeDisabled();
    expect(screen.getByText('An estimate. Each farm is billed its own Firm quote or price level.')).toBeInTheDocument();
  });

  it.each(['invoiced', 'cancelled'])('does not call the price an estimate on a job that is %s', async (status) => {
    await openJob({ ...JOB, status });
    expect(screen.getByLabelText('Price $/Gal')).toBeDisabled();
    expect(screen.queryByText(/^An estimate\./)).toBeNull();
  });

  it.each([
    ['28', 2800, 56000], ['27.5', 2750, 55000], ['27.51', 2751, 55020], ['.5', 50, 1000], ['$28', 2800, 56000],
    ['1,234.50', 123450, 2469000], ['0', 0, 0],
  ])('MONEY: %s is saved as whole cents', async (typed, cents, total) => {
    await openJob();
    type(priceBox(), typed);
    expect(priceBox()).toHaveValue(typed);
    expect(screen.queryByText(MONEY_PRECISION_MESSAGE)).toBeNull();
    await save();
    await waitFor(() => expect(savedJob()).toHaveLength(1));
    expect(savedJob()[0].p_chemicals[0].price_per_unit_cents).toBe(cents);
    expect(savedJob()[0].p_job_payload.total_price_cents).toBe(total);
  });

  it('keeps the text while it is typed, and shows two decimals on leaving the box', async () => {
    await openJob();
    for (const text of ['2', '27', '27.', '27.5']) {
      type(priceBox(), text);
      expect(priceBox()).toHaveValue(text);
    }
    fireEvent.blur(priceBox());
    expect(priceBox()).toHaveValue('27.50');
  });

  it.each(['27.005', '-1', '(27)', 'abc', '12e', '-', '1,23'])('MONEY: %s is not saved, to the job or a recipe', async (typed) => {
    await openJob();
    type(priceBox(), typed);
    fireEvent.blur(priceBox());
    expect(priceBox()).toHaveValue(typed);
    expect(priceBox()).toHaveAccessibleDescription(MONEY_PRECISION_MESSAGE);
    expect(screen.getByText(/^Total Price: unknown/)).toBeInTheDocument();
    await save();
    expect(mockToast).toHaveBeenCalledWith('error', expect.stringContaining(`its price cannot be read as dollars and cents. ${MONEY_PRECISION_MESSAGE}`));
    mockToast.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /Save as Recipe/ }));
    type(await screen.findByPlaceholderText(/Corn Pre-Emerge/), 'Copy');
    fireEvent.click(screen.getByRole('button', { name: /^Save Recipe$/ }));
    expect(mockToast).toHaveBeenCalledWith('error', expect.stringContaining(MONEY_PRECISION_MESSAGE));
    expect(mockRpc.mock.calls.map(([name]) => name)).not.toEqual(expect.arrayContaining([expect.stringMatching(/^save_(job|blend_recipe)$/)]));
  });

  it('MONEY: a blank price is missing, never $0', async () => {
    await openJob();
    type(priceBox(), '');
    expect(screen.getByText(/^Total Price: unknown/)).toBeInTheDocument();
    expect(screen.queryByText(MONEY_PRECISION_MESSAGE)).toBeNull();
    await save();
    expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/its price is blank/));
    expect(savedJob()).toHaveLength(0);
  });

  it('a job with an unreadable price is not started or completed', async () => {
    await openJob();
    type(priceBox(), '27.005');
    for (const name of [/^Start Job$/, /^Complete Job$/]) fireEvent.click(screen.getByRole('button', { name }));
    expect(mockRpc).not.toHaveBeenCalledWith('start_job', expect.anything());
    expect(screen.queryByRole('dialog', { name: /Complete Job/ })).toBeNull();
  });
});

describe('a customer-supplied chemical with no catalog cost', () => {
  const tick = () => fireEvent.click(document.getElementById('cust-supp-0')!);
  const line = (fields: object) => ({ ...JOB, job_chemicals: [{ ...LINE, product_id: 'prod-3', product: { product_name: 'Farmer Surfactant', product_form: 'liquid' }, ...fields }] });
  const blankCostRefused = async () => {
    expect(costBox()).toHaveValue('');
    await save();
    expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/its cost is blank/));
    expect(savedJob()).toHaveLength(0);
  };
  beforeEach(() => { authRole.current = 'admin'; });

  it('MONEY: saves with the cost left blank, as $0', async () => {
    await openJob({ ...JOB, job_chemicals: [] });
    fireEvent.click(screen.getByRole('button', { name: /Add Chemical/ }));
    await pickProduct(/Farmer Surfactant/);
    await waitFor(() => expect(costBox()).toBeEnabled());
    expect(costBox()).toHaveValue('');
    tick();
    await save();
    await waitFor(() => expect(savedJob()).toHaveLength(1));
    expect(savedJob()[0].p_chemicals[0]).toMatchObject({ product_id: 'prod-3', customer_supplied: true, cost_per_unit_cents: 0 });
    expect(savedJob()[0].p_job_payload).toMatchObject({ total_cost_cents: 0, total_price_cents: 0 });
  });

  // An ordinary job's second line never borrows the billed line's cost, so its blank cost saves too.
  it('MONEY: saves as a second line beside one CRX supplies', async () => {
    await openJob(line({ cost_per_unit_cents: 1850 }));
    fireEvent.click(screen.getByRole('button', { name: /Add Chemical/ }));
    const pickers = screen.getAllByPlaceholderText('Select product...');
    fireEvent.focus(pickers[1]);
    fireEvent.change(pickers[1], { target: { value: 'Farmer' } });
    fireEvent.click(await screen.findByRole('option', { name: /Farmer Surfactant/ }));
    await waitFor(() => expect(document.getElementById('cust-supp-1')).toBeEnabled());
    fireEvent.click(document.getElementById('cust-supp-1')!);
    await save();
    await waitFor(() => expect(savedJob()).toHaveLength(1));
    const [billed, supplied] = savedJob()[0].p_chemicals;
    expect(billed).toMatchObject({ customer_supplied: false, cost_per_unit_cents: 1850 });
    expect(supplied).toMatchObject({ product_id: 'prod-3', customer_supplied: true, cost_per_unit_cents: 0 });
    expect(supplied).not.toHaveProperty('cost_from_catalog');
  });

  // save_job reuses the line's saved $0 over a catalog cost added since, so the screen never shows that cost as filled in.
  it.each(['prod-3', 'prod-1'])('MONEY: %s saved at $0 asks for the cost once CRX supplies it', async (productId) => {
    await openJob(line({ product_id: productId, customer_supplied: true, cost_per_unit_cents: 0 }));
    tick();
    await blankCostRefused();
    type(costBox(), '20');
    await save();
    await waitFor(() => expect(savedJob()).toHaveLength(1));
    expect(savedJob()[0].p_chemicals[0]).toMatchObject({ customer_supplied: false, cost_per_unit_cents: 2000, cost_manually_entered: true });
    expect(savedJob()[0].p_chemicals[0]).not.toHaveProperty('cost_from_catalog');
  });

  it('MONEY: keeps a real cost when CRX supplies it again', async () => {
    await openJob(line({ customer_supplied: true, cost_per_unit_cents: 1850 }));
    tick();
    expect(costBox()).toHaveValue('18.50');
  });

  it('MONEY: a product with a catalog cost, or a line CRX supplies, still needs a cost', async () => {
    const view = await openJob({ ...JOB, job_chemicals: [{ ...LINE, customer_supplied: true }] });
    type(costBox(), '');
    await blankCostRefused();
    view.unmount();
    await openJob(line({ cost_per_unit_cents: 1850 }));
    type(costBox(), '');
    await blankCostRefused();
  });
});

describe('text that cannot be read', () => {
  it('stays through every change that is not a new unit or product', async () => {
    await openJob();
    type(priceBox(), '27.005');
    const stays = () => { expect(priceBox()).toHaveValue('27.005'); expect(screen.getByText(/^Total Price: unknown/)).toBeInTheDocument(); };
    type(numberBox('Rate/ac'), '16'); stays();
    type(await screen.findByDisplayValue('80'), '40'); stays();
    fireEvent.click(document.getElementById('cust-supp-0')!); stays();
    fireEvent.click(document.getElementById('cust-supp-0')!); stays();
    await pickProduct(/Ounce Herbicide/); stays();
    pickCustomer('cust-3'); stays();
    expect(mockToast).toHaveBeenCalledWith('info', 'Price not changed: Ounce Herbicide. Check it is right for this customer.');
    expect(mockToast).not.toHaveBeenCalledWith('info', expect.stringMatching(/catalog price/));
  });

  it('goes when the unit changes, and the price is asked for again', async () => {
    await openJob();
    type(priceBox(), '27.005');
    type(selectAfter('Unit'), 'fl oz');
    expect(screen.getByLabelText('Price $/fl oz')).toHaveValue('');
    expect(screen.queryByText(MONEY_PRECISION_MESSAGE)).toBeNull();
    expect(mockToast).toHaveBeenCalledWith('info', expect.stringMatching(/price was entered per Gal, so it was cleared/));
    await save();
    expect(savedJob()).toHaveLength(0);
  });

  it('goes when a blank unit is named, while an amount typed before it stays', async () => {
    authRole.current = 'admin';
    await openJob();
    type(selectAfter('Unit'), '');
    type(priceBox(), '27.005');
    type(costBox(), '-');
    type(selectAfter('Unit'), 'Gal');
    expect(screen.getByLabelText('Price $/Gal')).toHaveValue('');
    expect(screen.getByLabelText('Cost $/Gal')).toHaveValue('');
    expect(screen.queryByText(MONEY_PRECISION_MESSAGE)).toBeNull();
    await save();
    expect(savedJob()).toHaveLength(0);
    type(selectAfter('Unit'), '');
    type(priceBox(), '27');
    type(selectAfter('Unit'), 'Gal');
    fireEvent.blur(priceBox());
    expect(priceBox()).toHaveValue('27.00');
  });

  it('goes when another product is picked, and that one shows its own price', async () => {
    await openJob();
    type(priceBox(), 'abc');
    await pickProduct(/Plain Adjuvant/);
    await waitFor(() => expect(priceBox()).toHaveValue('12.00'));
    expect(screen.getByText('Total Price: $240.00')).toBeInTheDocument();
  });

  it('is not replaced by a recipe reply that arrives after it was typed', async () => {
    localStorage.setItem('crx-last-recipe-id', 'recipe-1');
    let answer: (value: unknown) => void = () => {};
    const held = new Promise((resolve) => { answer = resolve; });
    recipeItems = () => { const chain = buildChain({ data: [], error: null }); chain.then = held.then.bind(held); return chain; };
    await openJob();
    fireEvent.click(screen.getByRole('button', { name: /Use Last Recipe/ }));
    localStorage.removeItem('crx-last-recipe-id');
    type(priceBox(), '12e');
    await act(async () => { answer({ data: [RECIPE_ITEM], error: null }); });
    await pageSettled();
    expect(priceBox()).toHaveValue('12e');
    expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/chemicals changed while/));
  });
});

describe('money the screen fills in', () => {
  it('is locked until there is a product, then shows the catalog price in dollars', async () => {
    authRole.current = 'admin';
    await openJob({ ...JOB, job_chemicals: [] });
    fireEvent.click(screen.getByRole('button', { name: /Add Chemical/ }));
    for (const box of [priceBox(), costBox()]) {
      expect(box).toBeDisabled();
      expect(box).toHaveValue('');
      expect(box).toHaveAttribute('placeholder', 'Pick a product');
    }
    await pickProduct(/Ounce Herbicide/);
    await waitFor(() => expect(screen.getByLabelText('Price $/Gal')).toHaveValue('27.00'));
    expect(costBox()).toHaveAttribute('placeholder', 'Calculated on save');
  });

  it("MONEY: a recipe's price loads, bills and saves back as the same cents", async () => {
    await openJob({ ...JOB, job_chemicals: [] });
    fireEvent.click(screen.getByRole('button', { name: /Select Recipe/ }));
    type(await screen.findByLabelText('Select recipe'), 'recipe-1');
    fireEvent.click(screen.getByRole('button', { name: /Load Recipe/ }));
    await waitFor(() => expect(priceBox()).toHaveValue('25.50'));
    expect(screen.getByText('Total Price: $510.00')).toBeInTheDocument();
    type(priceBox(), '26');
    fireEvent.click(screen.getByRole('button', { name: /Save as Recipe/ }));
    type(await screen.findByPlaceholderText(/Corn Pre-Emerge/), 'Copy');
    fireEvent.click(screen.getByRole('radio', { name: /20 Gal on every job/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Save Recipe$/ }));
    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('save_blend_recipe', expect.objectContaining({
      p_items: [expect.objectContaining({ price_per_unit_cents: 2600, quantity: 20 })],
    })));
  });

  it('a crop program shows its catalog price in dollars', async () => {
    await openJob({ ...JOB, job_chemicals: [] });
    fireEvent.click(await screen.findByRole('button', { name: /Load Program/ }));
    type(await screen.findByLabelText('Select crop program'), 'prog-1');
    fireEvent.click(screen.getAllByRole('button', { name: /^Load Program$/ }).pop()!);
    await waitFor(() => expect(priceBox()).toHaveValue('27.00'));
  });

  it("moves to the new customer's price, in dollars, after a pick", async () => {
    await openJob({ ...JOB, job_chemicals: [] });
    fireEvent.click(screen.getByRole('button', { name: /Add Chemical/ }));
    await pickProduct(/Ounce Herbicide/);
    await waitFor(() => expect(priceBox()).toHaveValue('27.00'));
    pickCustomer('cust-3');
    expect(priceBox()).toHaveValue('24.00');
  });
});

describe('cost, for an admin', () => {
  beforeEach(() => { authRole.current = 'admin'; });

  it('MONEY: is typed in dollars and saved as whole cents the person entered', async () => {
    await openJob();
    expect(costBox()).toHaveValue('20.00');
    type(costBox(), '19.5');
    expect(screen.getByText('Total Cost: $390.00')).toBeInTheDocument();
    await save();
    await waitFor(() => expect(savedJob()).toHaveLength(1));
    expect(savedJob()[0].p_chemicals[0]).toMatchObject({ cost_per_unit_cents: 1950, cost_manually_entered: true, price_per_unit_cents: 2700 });
    expect(savedJob()[0].p_job_payload.total_cost_cents).toBe(39000);
  });

  it('that cannot be read stops the save and leaves the price total known', async () => {
    await openJob();
    type(costBox(), '19.505');
    expect(costBox()).toHaveAccessibleDescription(MONEY_PRECISION_MESSAGE);
    expect(screen.getByText(/^Total Cost: unknown/)).toBeInTheDocument();
    expect(screen.getByText('Total Price: $540.00')).toBeInTheDocument();
    await save();
    expect(mockToast).toHaveBeenCalledWith('error', expect.stringContaining(`its cost cannot be read as dollars and cents. ${MONEY_PRECISION_MESSAGE}`));
    expect(savedJob()).toHaveLength(0);
  });

  it('kept from the catalog shows its rounded dollars, never as a typed amount', async () => {
    await openJob({ ...JOB, job_chemicals: [{ ...LINE, quantity: 2560, unit: 'fl oz', cost_per_unit_cents: 16, catalog_cost_per_line_unit_dollars: '0.15625', price_per_unit_cents: 21 }] });
    expect(costBox()).toHaveValue('');
    expect(costBox()).toHaveAttribute('placeholder', '0.16 rounded');
  });
});

describe('the notice for a price far from the catalog', () => {
  it('tells a rep who still types cents, and does not stop the save', async () => {
    await openJob();
    expect(screen.queryByText('Check this price.')).toBeNull();
    type(priceBox(), '2700');
    expect(screen.getByText('Check this price.').parentElement).toHaveTextContent('$2,700.00/Gal is 10 or more times above the catalog price of $27.00/Gal.');
    await save();
    await waitFor(() => expect(savedJob()).toHaveLength(1));
  });

  it('also covers a price far below, and leaves with the correction', async () => {
    await openJob();
    type(priceBox(), '.27');
    expect(screen.getByText('Check this price.').parentElement).toHaveTextContent('10 or more times below');
    type(priceBox(), '26');
    expect(screen.queryByText('Check this price.')).toBeNull();
  });

  it("waits for the customer's tier, then judges by that tier and not tier 1", async () => {
    let answer: (value: unknown) => void = () => {};
    const held = new Promise((resolve) => { answer = resolve; });
    customerById = () => ({ then: held.then.bind(held) });
    await openJob({ ...JOB, customer_id: 'cust-inactive' });
    // 10 times tier 3 ($24.00) but not 10 times tier 1 ($27.00); then 10 times either.
    for (const typed of ['245', '2700']) {
      type(priceBox(), typed);
      expect(screen.queryByText('Check this price.')).toBeNull();
    }
    type(priceBox(), '245');
    await act(async () => { answer({ data: { id: 'cust-inactive', assigned_tier: 3 }, error: null }); });
    expect(await screen.findByText('Check this price.')).toBeInTheDocument();
    expect(screen.getByText('Check this price.').parentElement).toHaveTextContent('$245.00/Gal is 10 or more times above the catalog price of $24.00/Gal.');
  });

  it("says nothing when the customer's tier could not be read", async () => {
    customerById = () => buildChain({ data: null, error: { message: 'offline' } });
    await openJob({ ...JOB, customer_id: 'cust-inactive' });
    type(priceBox(), '2700');
    expect(screen.queryByText('Check this price.')).toBeNull();
  });

  it.each(['90071992547409.90', '90071992547409.91'])('shows the same cents as the box for %s', async (typed) => {
    await openJob();
    type(priceBox(), typed);
    expect(screen.getByText('Check this price.').parentElement).toHaveTextContent(`$90,071,992,547,409.${typed.slice(-2)}/Gal is`);
  });

  it.each(['completed', 'cancelled'])('is not shown on a %s job, whose price cannot be changed', async (status) => {
    await openJob({ ...JOB, status, job_chemicals: [{ ...LINE, price_per_unit_cents: 270000 }] });
    await waitFor(() => expect(priceBox()).toHaveValue('2700.00'));
    expect(screen.queryByText('Check this price.')).toBeNull();
  });
});

describe('a $0 price, when each farm is billed its own', () => {
  const tank = { ...JOB, stock_path: 'batch' };
  const ordinary = { ...JOB, stock_path: 'at_completion' };
  const note = (text: string) => screen.getByText(text).closest('[role="status"]');
  beforeEach(() => { sourcing.ready = true; });
  afterEach(() => { sourcing.ready = false; });

  it('gets one note for an admin, the one about what field billing does', async () => {
    authRole.current = 'admin';
    await openJob(tank);
    type(priceBox(), '0');
    // Read out to a screen reader, as the note it replaces was, and by itself.
    expect(note('No price on this job.')).not.toBeNull();
    expect(screen.queryByText('Check this price.')).toBeNull();
    // Any other price far from the catalog is still checked.
    type(priceBox(), '.27');
    expect(screen.queryByText('No price on this job.')).toBeNull();
    expect(screen.getByText('Check this price.')).toBeInTheDocument();
  });

  it('keeps the price check for a rep, who is not shown the other note', async () => {
    await openJob(tank);
    type(priceBox(), '0');
    expect(screen.queryByText('No price on this job.')).toBeNull();
    expect(screen.getByText('Check this price.')).toBeInTheDocument();
  });

  it('says the same on an ordinary job', async () => {
    authRole.current = 'admin';
    sourcing.ready = true;
    await openJob(ordinary);
    type(priceBox(), '0');
    expect(note('No price on this job.')).not.toBeNull();
    expect(screen.queryByText('Check this price.')).toBeNull();
  });
});
