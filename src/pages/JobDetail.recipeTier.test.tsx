/**
 * JobDetail.recipeTier.test.tsx — loading a recipe prices its lines at the job customer's tier.
 *
 * The page's customer list holds active customers only, and a recipe priced from that list fell
 * back to tier 1 when the job's customer was not on it. A job for an inactive tier-3 customer got
 * tier-1 recipe prices. The page now reads a customer missing from the list by id, and blocks
 * pricing when that read fails instead of assuming tier 1.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanup, act, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { mockFrom, mockRpc, mockToast, mockNavigate, mockCapture } = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  mockToast: vi.fn(),
  mockNavigate: vi.fn(),
  mockCapture: vi.fn(),
}));

const CHAIN_METHODS = ['select', 'insert', 'update', 'upsert', 'delete', 'eq', 'neq',
  'gt', 'gte', 'lt', 'lte', 'like', 'ilike', 'is', 'in', 'contains',
  'containedBy', 'range', 'filter', 'not', 'or', 'and', 'match',
  'order', 'limit', 'offset', 'single', 'maybeSingle', 'csv',
  'rollback', 'returns', 'textSearch', 'overlaps', 'abortSignal'];

let openReads = 0;
function buildChain(result: { data: unknown; error: unknown }): Record<string, unknown> {
  const self: Record<string, unknown> = {};
  for (const m of CHAIN_METHODS) self[m] = () => self;
  const promise = Promise.resolve(result);
  openReads += 1;
  void promise.then(() => { openReads -= 1; });
  self.then = promise.then.bind(promise);
  self.catch = promise.catch.bind(promise);
  self.finally = promise.finally.bind(promise);
  return self;
}

// An ordinary (at-completion) job: these cases predate field sourcing, so its reads stay off here.
vi.mock('../lib/jobSourcedFrom', async (orig) => ({
  ...(await (orig() as Promise<Record<string, unknown>>)),
  FIELD_SOURCED_FROM_DB_READY: false,
}));
vi.mock('../lib/db', async (importOriginal) => {
  const actual = await (importOriginal() as Promise<Record<string, unknown>>);
  return {
    ...actual,
    supabase: { from: mockFrom, rpc: mockRpc, storage: { from: vi.fn() } },
    // The loader worksheet panel reads through this one. Left real, it went to the network and raised its error
    // toast seconds later, in whichever test was running by then.
    supabaseUntyped: { from: mockFrom, rpc: mockRpc },
    checkMutationResult: vi.fn((result: { error?: unknown }) => {
      if (result?.error) throw result.error;
    }),
    assertRpcResult: vi.fn((d) => d),
    sanitizeError: vi.fn((e: unknown) => (e as Error)?.message || 'Error'),
  };
});
const authRole = vi.hoisted(() => ({ current: 'sales_rep' }));
vi.mock('../lib/costFields', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/costFields')>()),
  withAdminCost: async (_table: string, row: unknown) => row,
  withAdminCosts: async (_table: string, rows: readonly unknown[]) => [...rows],
  withAdminNestedCosts: async (_table: string, rows: readonly unknown[]) => [...rows],
}));
vi.mock('../contexts/AuthContext', () => ({
  // A sales rep edits jobs and sees no cost, so the page reads no admin cost table.
  useAuth: () => ({ profile: { id: 'user-1', role: authRole.current, full_name: 'Test Rep' }, role: authRole.current }),
}));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return { ...actual, useNavigate: () => mockNavigate };
});
vi.mock('../hooks/usePageMeta', () => ({ usePageMeta: () => {} }));
vi.mock('../hooks/useUnsavedChanges', () => ({
  useUnsavedChanges: () => ({ state: 'unblocked', reset: vi.fn(), proceed: vi.fn() }),
}));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: mockCapture } }));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));

import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import JobDetail from './JobDetail';

// The job's customer is inactive, so the page's active-only customer list does not hold it.
const JOB = {
  id: 'job-1',
  job_number: 'J-0001',
  job_date: '2026-08-19',
  customer_id: 'cust-inactive',
  applicator_id: null,
  status: 'scheduled',
  customer: { farm_name: 'Old Farm' },
  vehicle: null,
  quote: null,
  quote_section: null,
  job_fields: [],
  job_chemicals: [],
  job_field_shares: [],
  applied_info: null,
};
const PRODUCT = {
  id: 'prod-1', product_name: 'Herbicide X', is_active: true, unit_size: 'gal', inventory_unit: 'gal', rate_unit: 'gal',
  current_cost: 5, tier1_price: 10, tier2_price: 9, tier3_price: 7,
};
const RECIPE = { id: 'recipe-1', name: 'Spring Mix', is_active: true };
const RECIPE_ITEM = {
  id: 'ri-1', recipe_id: 'recipe-1', product_id: 'prod-1', product_name: 'Herbicide X',
  quantity: 2, unit: 'gal', rate_per_acre: 1, sort_order: 0, notes: null, price_per_unit_cents: 0,
};

let customerByIdReads = 0;
let customerByIdRequested: unknown[] = [];
let recipeItemReads = 0;

function serveTables(customerById: { data: unknown; error: unknown }, product: object = PRODUCT, extraProducts: object[] = [], job: object = JOB) {
  mockFrom.mockImplementation((table: string) => {
    if (table === 'jobs') return buildChain({ data: job, error: null });
    if (table === 'customers') {
      // The list read pages with .range(); the by-id tier read ends in .maybeSingle().
      const chain = buildChain({ data: [{ id: 'cust-active', farm_name: 'Active Farm', assigned_tier: 1, is_active: true }], error: null });
      let idFilter: unknown;
      const eq = chain.eq as (...args: unknown[]) => unknown;
      chain.eq = (column: unknown, value: unknown) => { if (column === 'id') idFilter = value; return eq(column, value); };
      // The fixture answers only a read for the job's own customer.
      chain.maybeSingle = () => {
        customerByIdReads += 1;
        customerByIdRequested.push(idFilter);
        return buildChain(idFilter === 'cust-inactive' ? customerById : { data: null, error: null });
      };
      return chain;
    }
    if (table === 'products') return buildChain({ data: [product, ...extraProducts], error: null });
    if (table === 'unit_conversions') {
      return buildChain({ data: [
        { id: 'uc-floz', unit: 'fl oz', factor_oz: 1, unit_type: 'liquid' },
        { id: 'uc-pt', unit: 'pt', factor_oz: 16, unit_type: 'liquid' },
        { id: 'uc-gal', unit: 'Gal', factor_oz: 128, unit_type: 'liquid' },
        { id: 'uc-bag', unit: 'Bag', factor_oz: 1, unit_type: 'count' },
      ], error: null });
    }
    if (table === 'blend_recipes') return buildChain({ data: [RECIPE], error: null });
    if (table === 'blend_recipe_items') { recipeItemReads += 1; return buildChain({ data: [RECIPE_ITEM], error: null }); }
    return buildChain({ data: [], error: null });
  });
}

/** Waits until the page has read everything it asks for on opening: a product cannot be priced before the tier is in. */
async function pageSettled() {
  for (let quiet = 0; quiet < 3;) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    quiet = openReads === 0 ? quiet + 1 : 0;
  }
}

async function loadRecipe() {
  const router = createMemoryRouter(
    [{ path: '/jobs/:id', element: <JobDetail /> }],
    { initialEntries: ['/jobs/job-1?tab=chemicals'] },
  );
  const view = render(<RouterProvider router={router} />);
  await screen.findByRole('button', { name: /Select Recipe/ });
  await pageSettled();
  fireEvent.click(screen.getByRole('button', { name: /Select Recipe/ }));
  fireEvent.change(await screen.findByLabelText('Select recipe'), { target: { value: 'recipe-1' } });
  fireEvent.click(screen.getByRole('button', { name: /Load Recipe/ }));
  return view;
}

async function openChemicalLine() {
  const router = createMemoryRouter(
    [{ path: '/jobs/:id', element: <JobDetail /> }],
    { initialEntries: ['/jobs/job-1?tab=chemicals'] },
  );
  render(<RouterProvider router={router} />);
  await screen.findByRole('button', { name: /Add Chemical/ });
  await pageSettled();
  fireEvent.click(screen.getByRole('button', { name: /Add Chemical/ }));
}

async function pickProduct(name: RegExp) {
  const box = screen.getByPlaceholderText('Select product...');
  fireEvent.click(box);
  fireEvent.change(box, { target: { value: name.source.split(' ')[0] } });
  fireEvent.click(await screen.findByRole('option', { name }));
}

// The price input follows its (unassociated) "Price ¢/unit" label.
function priceInput() {
  return screen.getByText('Price ¢/unit').nextElementSibling as HTMLInputElement;
}

beforeEach(() => {
  sessionStorage.clear();
  vi.clearAllMocks();
  authRole.current = 'sales_rep';
  customerByIdReads = 0;
  customerByIdRequested = [];
  recipeItemReads = 0;
  // The notes panel reads a list; without one it raises its own error toast at any moment.
  mockRpc.mockImplementation((fn: string) => Promise.resolve({ data: fn === 'get_notes_for_entity' ? [] : null, error: null }));
});

describe('JobDetail recipe pricing tier', () => {
  it('prices a recipe at an inactive customer\'s own tier, read by id', async () => {
    serveTables({ data: { id: 'cust-inactive', assigned_tier: 3 }, error: null });
    await loadRecipe();

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', expect.stringContaining('from recipe')));
    expect(customerByIdReads).toBeGreaterThan(0);
    // Every by-id read asked for the job's own customer.
    expect(new Set(customerByIdRequested)).toEqual(new Set(['cust-inactive']));
    // Tier 3 is $7.00, not tier 1's $10.00.
    expect(screen.getByDisplayValue('700')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('1000')).not.toBeInTheDocument();
  });

  it('MONEY: prices at tier 1 when the product has no price for the customer tier, not $0', async () => {
    serveTables({ data: { id: 'cust-inactive', assigned_tier: 3 }, error: null }, { ...PRODUCT, tier3_price: null });
    await loadRecipe();

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', expect.stringContaining('from recipe')));
    expect(screen.getByDisplayValue('1000')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('0')).not.toBeInTheDocument();
  });

  it('blocks pricing the recipe when the customer cannot be read, instead of using tier 1', async () => {
    const readError = { message: 'customer read failed' };
    serveTables({ data: null, error: readError });
    await loadRecipe();

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith(
      'error',
      "This job's customer could not be loaded, so products cannot be priced. Refresh the page and try again.",
    ));
    expect(mockCapture).toHaveBeenCalledWith(readError, { tags: { source: 'fetch', action: 'load_job_customer_tier' } });
    expect(recipeItemReads).toBe(0);
    expect(screen.queryByDisplayValue('1000')).not.toBeInTheDocument();
  });

  it('MONEY: a product priced at $0 replaces the previous product\'s price on a picked line', async () => {
    // Free Sample has no tier-3 price and a $0 tier-1 price: the line must not keep Herbicide X's.
    const FREE = { ...PRODUCT, id: 'prod-free', product_name: 'Free Sample', tier1_price: 0, tier2_price: null, tier3_price: null };
    serveTables({ data: { id: 'cust-inactive', assigned_tier: 3 }, error: null }, PRODUCT, [FREE]);
    await openChemicalLine();

    await pickProduct(/Herbicide X/);
    // Tier 3 is $7.00.
    await waitFor(() => expect(priceInput().value).toBe('700'));

    await pickProduct(/Free Sample/);
    await waitFor(() => expect(priceInput().value).toBe('0'));
  });

  it('MONEY: a product that states no price blanks the previous product\'s price, and the line cannot be saved', async () => {
    const UNPRICED = { ...PRODUCT, id: 'prod-unpriced', product_name: 'Unpriced Adjuvant', tier1_price: null, tier2_price: null, tier3_price: null };
    serveTables({ data: { id: 'cust-inactive', assigned_tier: 3 }, error: null }, PRODUCT, [UNPRICED]);
    await openChemicalLine();

    await pickProduct(/Herbicide X/);
    await waitFor(() => expect(priceInput().value).toBe('700'));

    await pickProduct(/Unpriced Adjuvant/);
    await waitFor(() => expect(priceInput().value).toBe(''));
    fireEvent.change(screen.getByText('Total Applied').nextElementSibling as HTMLInputElement, { target: { value: '5' } });
    expect(await screen.findByText(/its price is blank, negative, or not a whole number of cents/)).toBeInTheDocument();

    // A customer-supplied line is never billed, so its blank price no longer blocks the save.
    fireEvent.click(document.getElementById('cust-supp-0') as HTMLInputElement);
    await waitFor(() => expect(screen.queryByText(/its price is blank, negative, or not a whole number of cents/)).not.toBeInTheDocument());
  });

  it('MONEY: un-ticking customer supplied on an unpriced product at $0 blanks the price, so it cannot bill $0', async () => {
    const UNPRICED = { ...PRODUCT, id: 'prod-unpriced', product_name: 'Unpriced Adjuvant', tier1_price: null, tier2_price: null, tier3_price: null };
    serveTables({ data: { id: 'cust-inactive', assigned_tier: 3 }, error: null }, PRODUCT, [UNPRICED]);
    await openChemicalLine();
    await pickProduct(/Unpriced Adjuvant/);
    // As if reloaded after a customer-supplied save: ticked, price stored as 0.
    fireEvent.click(document.getElementById('cust-supp-0') as HTMLInputElement);
    fireEvent.change(priceInput(), { target: { value: '0' } });
    expect(priceInput().value).toBe('0');

    fireEvent.click(document.getElementById('cust-supp-0') as HTMLInputElement);
    await waitFor(() => expect(priceInput().value).toBe(''));
    fireEvent.change(screen.getByText('Total Applied').nextElementSibling as HTMLInputElement, { target: { value: '5' } });
    expect(await screen.findByText(/its price is blank, negative, or not a whole number of cents/)).toBeInTheDocument();
  });

  it('MONEY: an ounce rate keeps the exact per-gallon price and is counted in gallons', async () => {
    // $1.50/gal is 1.17¢/oz, which no whole-cent ounce price can hold.
    const PER_GAL = { ...PRODUCT, id: 'prod-gal', product_name: 'Oz Rate Chem', rate_unit: 'oz/ac', product_form: 'liquid', tier1_price: 1.5, tier2_price: 1.5, tier3_price: 1.5 };
    serveTables({ data: { id: 'cust-inactive', assigned_tier: 3 }, error: null }, PRODUCT, [PER_GAL]);
    await openChemicalLine();
    await pickProduct(/Oz Rate Chem/);
    await waitFor(() => expect(priceInput().value).toBe('150'));
    expect(mockToast).not.toHaveBeenCalledWith('warning', expect.anything());
  });

  it('MONEY: a blank price on a quantity-0 line of an unpriced product still blocks the save', async () => {
    // A saved blank becomes an explicit $0; if the product is priced later and the quantity
    // raised, nothing could tell it from an intended $0 (Sol).
    const UNPRICED = { ...PRODUCT, id: 'prod-unpriced', product_name: 'Unpriced Adjuvant', tier1_price: null, tier2_price: null, tier3_price: null };
    serveTables({ data: { id: 'cust-inactive', assigned_tier: 3 }, error: null }, PRODUCT, [UNPRICED]);
    await openChemicalLine();
    await pickProduct(/Unpriced Adjuvant/);
    await waitFor(() => expect(priceInput().value).toBe(''));
    fireEvent.change(screen.getByText('Total Applied').nextElementSibling as HTMLInputElement, { target: { value: '0' } });
    expect(await screen.findByText(/its price is blank, negative, or not a whole number of cents/)).toBeInTheDocument();
  });

  it('MONEY: un-ticking customer supplied on a $0 line re-prices it from the catalog at the customer tier', async () => {
    // As if saved customer-supplied at $0 when the product had no price, and it has one now.
    serveTables({ data: { id: 'cust-inactive', assigned_tier: 3 }, error: null });
    await openChemicalLine();
    await pickProduct(/Herbicide X/);
    fireEvent.click(document.getElementById('cust-supp-0') as HTMLInputElement);
    fireEvent.change(priceInput(), { target: { value: '0' } });
    expect(priceInput().value).toBe('0');

    fireEvent.click(document.getElementById('cust-supp-0') as HTMLInputElement);
    // Tier 3 is $7.00.
    await waitFor(() => expect(priceInput().value).toBe('700'));
  });

  it('MONEY: un-ticking customer supplied re-prices a price written as 0.0', async () => {
    serveTables({ data: { id: 'cust-inactive', assigned_tier: 3 }, error: null });
    await openChemicalLine();
    await pickProduct(/Herbicide X/);
    fireEvent.click(document.getElementById('cust-supp-0') as HTMLInputElement);
    fireEvent.change(priceInput(), { target: { value: '0.0' } });
    fireEvent.click(document.getElementById('cust-supp-0') as HTMLInputElement);
    await waitFor(() => expect(priceInput().value).toBe('700'));
  });

  it('un-ticking customer supplied leaves a malformed price for the save check, not the catalog price', async () => {
    serveTables({ data: { id: 'cust-inactive', assigned_tier: 3 }, error: null });
    await openChemicalLine();
    await pickProduct(/Herbicide X/);
    fireEvent.click(document.getElementById('cust-supp-0') as HTMLInputElement);
    fireEvent.change(priceInput(), { target: { value: '0.5' } });
    fireEvent.click(document.getElementById('cust-supp-0') as HTMLInputElement);
    expect(priceInput().value).toBe('0.5');
  });

  it('MONEY: a typed $0 on a billable line whose product states no price cannot be saved (mirrors the server trigger)', async () => {
    const UNPRICED = { ...PRODUCT, id: 'prod-unpriced', product_name: 'Unpriced Adjuvant', tier1_price: null, tier2_price: null, tier3_price: null };
    serveTables({ data: { id: 'cust-inactive', assigned_tier: 3 }, error: null }, PRODUCT, [UNPRICED]);
    await openChemicalLine();
    await pickProduct(/Unpriced Adjuvant/);
    fireEvent.change(screen.getByText('Total Applied').nextElementSibling as HTMLInputElement, { target: { value: '5' } });
    fireEvent.change(priceInput(), { target: { value: '0' } });
    expect(await screen.findByText(/its product has no price for this customer's tier, so it would bill \$0/)).toBeInTheDocument();
  });

  it('un-ticking customer supplied keeps a priced product\'s $0 price', async () => {
    const FREE = { ...PRODUCT, id: 'prod-free', product_name: 'Free Sample', tier1_price: 0, tier2_price: null, tier3_price: null };
    serveTables({ data: { id: 'cust-inactive', assigned_tier: 3 }, error: null }, PRODUCT, [FREE]);
    await openChemicalLine();
    await pickProduct(/Free Sample/);
    await waitFor(() => expect(priceInput().value).toBe('0'));
    fireEvent.click(document.getElementById('cust-supp-0') as HTMLInputElement);
    fireEvent.click(document.getElementById('cust-supp-0') as HTMLInputElement);
    expect(priceInput().value).toBe('0');
  });

  it('MONEY: drops a recipe load whose customer changed while its products were loading', async () => {
    serveTables({ data: { id: 'cust-inactive', assigned_tier: 3 }, error: null });
    // The recipe's products are held until the customer has been changed.
    let release!: (result: { data: unknown; error: unknown }) => void;
    const held = new Promise<{ data: unknown; error: unknown }>((resolve) => { release = resolve; });
    const served = mockFrom.getMockImplementation()!;
    mockFrom.mockImplementation((table: string) => {
      if (table !== 'blend_recipe_items') return served(table);
      const chain: Record<string, unknown> = {};
      for (const m of CHAIN_METHODS) chain[m] = () => chain;
      chain.then = (...args: Parameters<Promise<unknown>['then']>) => held.then(...args);
      return chain;
    });
    await loadRecipe();

    // The recipe dialog hides the page from role queries, so the customer box (the one listing the
    // active customers) is found directly.
    const customerSelect = [...document.querySelectorAll('select')]
      .find((el) => [...el.options].some((o) => o.value === 'cust-active')) as HTMLSelectElement;
    fireEvent.change(customerSelect, { target: { value: 'cust-active' } });
    await act(async () => {
      release({ data: [RECIPE_ITEM], error: null });
      await held;
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(mockToast).toHaveBeenCalledWith('error', "The job's customer changed while the products were loading. Load them again to price them for this customer.");
    expect(mockToast).not.toHaveBeenCalledWith('success', expect.stringContaining('from recipe'));
    expect(screen.queryByDisplayValue('700')).not.toBeInTheDocument();
  });
});

describe('JobDetail counts, costs and prices a job line in the stock unit (contract 2026-12-22)', () => {
  const TIER_1 = { data: { id: 'cust-inactive', assigned_tier: 1 }, error: null };
  const JOB_80 = { ...JOB, job_fields: [{ id: 'jf-1', acres_to_treat: 80, field: { field_name: 'North' } }] };
  const OUNCES = {
    ...PRODUCT, product_name: 'Ounce Herbicide', product_form: 'liquid', unit_size: 'Gal', inventory_unit: 'Gal',
    rate_unit: 'fl oz/ac', rate_per_acre: 32, current_cost: 20, tier1_price: 27, no_cost_item: false,
  };
  const PLAIN = { ...OUNCES, id: 'prod-2', product_name: 'Plain Adjuvant', rate_per_acre: null, rate_unit: 'pt/ac', tier1_price: 12, current_cost: 5 };
  const box = (label: string) => screen.getByText(label).nextElementSibling as HTMLInputElement;
  const rateUnit = () => screen.getByText('Rate Unit').parentElement!.querySelector('select')!;

  it('MONEY: a picked product fills 20 Gal at the exact per-gallon price, and a rep sees no cost notice', async () => {
    serveTables(TIER_1, OUNCES, [], JOB_80);
    await openChemicalLine();
    await pickProduct(/Ounce Herbicide/);
    await waitFor(() => expect(box('Total Applied').value).toBe('20'));
    expect(priceInput().value).toBe('2700');
    expect(box('Rate/ac').value).toBe('32');
    expect(screen.queryByText(/cannot be saved/)).toBeNull();
    fireEvent.change(priceInput(), { target: { value: '1999' } });
    expect(screen.queryByText(/Priced below cost/)).toBeNull();
  });

  it('a total typed before the product is picked is kept, and the rate is worked out', async () => {
    serveTables(TIER_1, PLAIN, [], JOB_80);
    await openChemicalLine();
    fireEvent.change(box('Total Applied'), { target: { value: '20' } });
    await pickProduct(/Plain Adjuvant/);
    await waitFor(() => expect(box('Rate/ac').value).toBe('2'));
    expect(box('Total Applied').value).toBe('20');
  });

  it('a new rate unit clears the typed rate and says so; typing it again works out the total', async () => {
    serveTables(TIER_1, OUNCES, [], JOB_80);
    await openChemicalLine();
    await pickProduct(/Ounce Herbicide/);
    await waitFor(() => expect(box('Total Applied').value).toBe('20'));
    const pint = Array.from(rateUnit().options).find((o) => /^pt/i.test(o.value))!.value;
    fireEvent.change(rateUnit(), { target: { value: pint } });
    expect(box('Rate/ac').value).toBe('');
    expect(box('Total Applied').value).toBe('');
    expect(mockToast).toHaveBeenCalledWith('info', expect.stringMatching(/the rate was cleared/));
    expect(await screen.findByText(/cannot be saved/)).toBeInTheDocument();
    fireEvent.change(box('Rate/ac'), { target: { value: '2' } });
    expect(box('Total Applied').value).toBe('20');
  });

  it('MONEY: replacing the product keeps nothing of the old one, not even its customer-supplied tick', async () => {
    serveTables(TIER_1, OUNCES, [PLAIN], JOB_80);
    await openChemicalLine();
    await pickProduct(/Ounce Herbicide/);
    await waitFor(() => expect(box('Total Applied').value).toBe('20'));
    fireEvent.click(document.getElementById('cust-supp-0') as HTMLInputElement);
    await pickProduct(/Plain Adjuvant/);
    await waitFor(() => expect(priceInput().value).toBe('1200'));
    expect(box('Rate/ac').value).toBe('');
    expect(box('Total Applied').value).toBe('');
    expect(rateUnit().value).toMatch(/^pt/);
    expect((document.getElementById('cust-supp-0') as HTMLInputElement).checked).toBe(false);
    expect(mockToast).toHaveBeenCalledWith('info', expect.stringMatching(/^Plain Adjuvant is billed as our product: Ounce Herbicide was customer supplied/));
  });

  it('STOCK: replacing a product with one that has no usual rate says to type the rate', async () => {
    serveTables(TIER_1, OUNCES, [PLAIN], JOB_80);
    await openChemicalLine();
    await pickProduct(/Ounce Herbicide/);
    await waitFor(() => expect(box('Total Applied').value).toBe('20'));
    expect(mockToast).not.toHaveBeenCalledWith('info', expect.stringMatching(/No usual rate/));
    await pickProduct(/Plain Adjuvant/);
    await waitFor(() => expect(priceInput().value).toBe('1200'));
    expect(box('Rate/ac').value).toBe('');
    expect(mockToast).toHaveBeenCalledWith('info', 'No usual rate to fill in for Plain Adjuvant. Type its rate per acre or its total.');
    mockToast.mockClear();
    await pickProduct(/Ounce Herbicide/);
    await waitFor(() => expect(box('Total Applied').value).toBe('20'));
    expect(mockToast).not.toHaveBeenCalledWith('info', expect.stringMatching(/No usual rate/));
  });

  it('MONEY: a replacement with no usual rate cannot be saved with no amount, which would stop the invoice', async () => {
    serveTables(TIER_1, OUNCES, [PLAIN], JOB_80);
    await openChemicalLine();
    await pickProduct(/Ounce Herbicide/);
    await waitFor(() => expect(box('Total Applied').value).toBe('20'));
    await pickProduct(/Plain Adjuvant/);
    await waitFor(() => expect(priceInput().value).toBe('1200'));
    expect(screen.getByText(/cannot be saved/).parentElement).toHaveTextContent(/its quantity is blank/);
    fireEvent.change(box('Rate/ac'), { target: { value: '2' } });
    expect(box('Total Applied').value).toBe('20');
    expect(screen.queryByText(/cannot be saved/)).toBeNull();
  });

  it('MONEY: a replacement whose catalog rate is stored as 0 cannot be saved with nothing on it', async () => {
    serveTables(TIER_1, OUNCES, [{ ...PLAIN, rate_per_acre: 0, rate_unit: 'fl oz' }], JOB_80);
    await openChemicalLine();
    await pickProduct(/Ounce Herbicide/);
    await waitFor(() => expect(box('Total Applied').value).toBe('20'));
    await pickProduct(/Plain Adjuvant/);
    await waitFor(() => expect(priceInput().value).toBe('1200'));
    expect(box('Rate/ac').value).toBe('');
    expect(box('Total Applied').value).toBe('');
    expect(mockToast).toHaveBeenCalledWith('info', expect.stringMatching(/No usual rate/));
    expect(screen.getByText(/cannot be saved/).parentElement).toHaveTextContent(/its quantity is blank/);
  });

  it('STOCK: a typed total that a new product cannot be counted in is cleared with a message, never quietly', async () => {
    const SEED = { ...OUNCES, id: 'prod-seed', product_name: 'Seed Corn', product_form: 'seed', unit_size: 'Unit', inventory_unit: 'Unit', rate_per_acre: null, rate_unit: null };
    serveTables(TIER_1, OUNCES, [SEED], JOB_80);
    await openChemicalLine();
    const unit = screen.getByText('Unit').parentElement!.querySelector('select')!;
    fireEvent.change(unit, { target: { value: [...unit.options].find((o) => /^gal$/i.test(o.value))!.value } });
    fireEvent.change(box('Total Applied'), { target: { value: '5' } });
    await pickProduct(/Seed Corn/);
    await waitFor(() => expect(box('Total Applied').value).toBe(''));
    expect(mockToast).toHaveBeenCalledWith('info', 'Seed Corn is counted in Unit, so the total of 5 Gal was cleared. Type the total in Unit.');
  });

  it('MONEY: no price or cost can be typed until the line has a product, so picking one never replaces it', async () => {
    // 80 qt at 2700 cents a quart, then a product at 2700 cents a gallon: 20 Gal would bill $540, not $2,160.
    authRole.current = 'admin';
    serveTables(TIER_1, OUNCES, [], JOB_80);
    await openChemicalLine();
    expect(priceInput()).toBeDisabled();
    expect(priceInput().placeholder).toBe('Pick a product');
    expect(box('Cost ¢/unit')).toBeDisabled();
    await pickProduct(/Ounce Herbicide/);
    await waitFor(() => expect(priceInput().value).toBe('2700'));
    expect(priceInput()).toBeEnabled();
    expect(box('Cost ¢/unit')).toBeEnabled();
  });

  it('MONEY: a total typed with more than 4 decimals is cleared with a message when the product counts it in another unit', async () => {
    serveTables(TIER_1, OUNCES, [], JOB_80);
    await openChemicalLine();
    const unit = screen.getByText('Unit').parentElement!.querySelector('select')!;
    fireEvent.change(unit, { target: { value: 'pt' } });
    fireEvent.change(box('Total Applied'), { target: { value: '1.00015' } });
    await pickProduct(/Ounce Herbicide/);
    await waitFor(() => expect(box('Total Applied').value).toBe(''));
    expect(mockToast).toHaveBeenCalledWith('info', 'Ounce Herbicide is counted in Gal, so the total of 1.00015 pt was cleared. Type the total in Gal, with 4 decimals or fewer.');
    fireEvent.change(box('Total Applied'), { target: { value: '1.00015' } });
    fireEvent.change(unit, { target: { value: 'pt' } });
    expect(box('Total Applied').value).toBe('8.0012');
    fireEvent.change(box('Total Applied'), { target: { value: '1.00015' } });
    fireEvent.change(unit, { target: { value: 'Gal' } });
    expect(box('Total Applied').value).toBe('');
    expect(mockToast).toHaveBeenCalledWith('info', 'The total of 1.00015 pt cannot be kept in Gal, so it was cleared. Type the total in Gal, with 4 decimals or fewer.');
  });

  it('MONEY: a line too small to split between the job\'s two owners says so, and one owner is not told', async () => {
    const line = {
      id: 'jc-1', product_id: 'prod-1', product: { product_name: 'Ounce Herbicide' }, quantity: 0.005, unit: 'Gal', rate_per_acre: 0.008,
      rate_unit: 'fl oz/ac', price_per_unit_cents: 100, customer_supplied: false, sort_order: 0, driver: 'qty',
    };
    const share = (customer_id: string, split_pct: number) => ({ field_id: 'f-1', customer_id, split_pct, is_primary: customer_id === 'cust-inactive' });
    const open = async (shares: object[]) => {
      serveTables(TIER_1, OUNCES, [], { ...JOB_80, job_fields: [{ id: 'jf-1', field_id: 'f-1', acres_to_treat: 80, field: { field_name: 'North' } }], job_field_shares: shares, job_chemicals: [line] } as object);
      const view = render(<RouterProvider router={createMemoryRouter([{ path: '/jobs/:id', element: <JobDetail /> }], { initialEntries: ['/jobs/job-1?tab=chemicals'] })} />);
      await screen.findByDisplayValue('0.005');
      await pageSettled();
      return view;
    };
    const one = await open([share('cust-inactive', 100)]);
    expect(screen.queryByText(/Too small to split/)).toBeNull();
    one.unmount();
    await open([share('cust-inactive', 50), share('cust-active', 50)]);
    expect(screen.getByText(/Too small to split between 2 owners/)).toBeInTheDocument();
  });

  it.each([
    ['', 'Gal', 'its Rate Unit is blank. Pick the unit the rate is measured in, such as fl oz or Gal.'],
    ['fl oz', '', 'its Unit is blank. Pick the unit the total is counted in, such as Gal or Lb.'],
    ['', '', 'its Unit and its Rate Unit are both blank. Pick the unit the total is counted in, such as Gal or Lb, and the unit the rate is measured in, such as fl oz or Gal.'],
    ['/ac', 'Gal', 'its Rate Unit, /ac, names no unit. Pick the unit the rate is measured in, such as fl oz or Gal.'],
  ])('MONEY: a priced line with rate unit "%s" and unit "%s" is refused in plain words', async (rate_unit, unit, reason) => {
    const line = {
      id: 'jc-1', product_id: 'prod-1', product: { product_name: 'Ounce Herbicide' }, quantity: 20, unit, rate_per_acre: null,
      rate_unit, price_per_unit_cents: 2700, customer_supplied: false, sort_order: 0, driver: null,
    };
    serveTables(TIER_1, OUNCES, [], { ...JOB_80, job_chemicals: [line] });
    render(<RouterProvider router={createMemoryRouter([{ path: '/jobs/:id', element: <JobDetail /> }], { initialEntries: ['/jobs/job-1?tab=chemicals'] })} />);
    await waitFor(() => expect(document.body.textContent).toContain(`This line cannot be saved because ${reason}`));
    await pageSettled();
    mockToast.mockClear();
    fireEvent.change(box('REI (hrs)'), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save( Job| Changes)?$/ }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringContaining(reason.slice(0, -1))));
    expect(mockRpc.mock.calls.map(([name]) => name)).not.toContain('save_job');
  });

  it('STOCK: re-picking the product after a unit change never guesses a rate, and a blank price is filled', async () => {
    serveTables(TIER_1, OUNCES, [], JOB_80);
    await openChemicalLine();
    await pickProduct(/Ounce Herbicide/);
    await waitFor(() => expect(box('Total Applied').value).toBe('20'));
    const pint = Array.from(rateUnit().options).find((o) => /^pt/i.test(o.value))!.value;
    fireEvent.change(rateUnit(), { target: { value: pint } });
    expect(box('Rate/ac').value).toBe('');
    fireEvent.change(priceInput(), { target: { value: '' } });
    await pickProduct(/Ounce Herbicide/);
    await waitFor(() => expect(priceInput().value).toBe('2700'));
    expect(box('Rate/ac').value).toBe('');
    expect(rateUnit().value).toBe(pint);
    fireEvent.change(box('Rate/ac'), { target: { value: '2' } });
    expect(box('Total Applied').value).toBe('20');
  });

  it('STOCK: re-picking a recipe line\'s product fills its price but never the unit its rate is in', async () => {
    // 2 pt/ac read as 2 fl oz/ac would spray 1.25 Gal, not 20.
    serveTables(TIER_1, { ...OUNCES, id: 'prod-1' }, [], JOB_80);
    serveRecipe({ rate_per_acre: 2, quantity: 160, unit: 'fl oz', price_per_unit_cents: 0 });
    await loadRecipe();
    await waitFor(() => expect(box('Rate/ac').value).toBe('2'));
    await pickProduct(/Ounce Herbicide/);
    expect(rateUnit().value).toBe('');
    expect(mockToast).toHaveBeenCalledWith('info', 'Herbicide X has no catalog price per fl oz. Type a price, or set the Unit to Gal and pick it again.');
    expect(screen.getByText(/rate of 2 has no unit/)).toBeInTheDocument();
  });

  it('MONEY: emptying the product box keeps the line, its price and its customer-supplied tick', async () => {
    serveTables(TIER_1, OUNCES, [], JOB_80);
    await openChemicalLine();
    await pickProduct(/Ounce Herbicide/);
    await waitFor(() => expect(priceInput().value).toBe('2700'));
    fireEvent.change(priceInput(), { target: { value: '2500' } });
    fireEvent.click(document.getElementById('cust-supp-0') as HTMLInputElement);
    const product = () => screen.getByPlaceholderText('Select product...') as HTMLInputElement;
    fireEvent.change(product(), { target: { value: '' } });
    fireEvent.blur(product());
    expect(mockToast).toHaveBeenCalledWith('info', 'Ounce Herbicide is still on this line. Pick another product to replace it, or delete the line.');
    expect(product().value).toMatch(/Ounce Herbicide/);
    expect(priceInput().value).toBe('2500');
    expect((document.getElementById('cust-supp-0') as HTMLInputElement).checked).toBe(true);
  });

  it('STOCK: a rate typed in another unit is cleared, not re-labelled, when a seed product is picked', async () => {
    const SEED = { ...OUNCES, id: 'prod-seed', product_name: 'Seed Corn', product_form: 'seed', unit_size: 'Unit', inventory_unit: 'Unit', rate_per_acre: null, rate_unit: null };
    serveTables(TIER_1, OUNCES, [SEED], JOB_80);
    await openChemicalLine();
    const pint = Array.from(rateUnit().options).find((o) => /^pt/i.test(o.value))!.value;
    fireEvent.change(rateUnit(), { target: { value: pint } });
    fireEvent.change(box('Rate/ac'), { target: { value: '2' } });
    await pickProduct(/Seed Corn/);
    await waitFor(() => expect(rateUnit().value).toBe('Unit'));
    expect(box('Rate/ac').value).toBe('');
  });

  it('MONEY: a rate typed with no unit before the product is picked never takes the product\'s usual unit', async () => {
    // 2 pt/ac read as 2 fl oz/ac would spray and bill 1.25 Gal, not 20.
    serveTables(TIER_1, OUNCES, [], JOB_80);
    await openChemicalLine();
    fireEvent.change(box('Rate/ac'), { target: { value: '2' } });
    await pickProduct(/Ounce Herbicide/);
    await waitFor(() => expect(priceInput().value).toBe('2700'));
    expect(box('Rate/ac').value).toBe('2');
    expect(rateUnit().value).toBe('');
    expect(box('Total Applied').value).not.toBe('1.25');
    expect(screen.getByText(/rate of 2 has no unit\. Pick the Rate Unit .*usually uses fl oz/)).toBeInTheDocument();
    const pint = Array.from(rateUnit().options).find((o) => /^pt/i.test(o.value))!.value;
    fireEvent.change(rateUnit(), { target: { value: pint } });
    expect(box('Rate/ac').value).toBe('2');
    expect(box('Total Applied').value).toBe('20');
    expect(screen.queryByText(/cannot be saved/)).toBeNull();
  });

  it('MONEY: a seed product does not name the unit of a rate typed without one either', async () => {
    // 2 meant as pounds an acre, read as 2 bags an acre on 80 acres, would save and bill 160 bags.
    const SEED = { ...OUNCES, id: 'prod-seed', product_name: 'Seed Corn', product_form: 'seed', unit_size: 'Bag', inventory_unit: 'Bag', rate_per_acre: null, rate_unit: null };
    serveTables(TIER_1, OUNCES, [SEED], JOB_80);
    await openChemicalLine();
    fireEvent.change(box('Rate/ac'), { target: { value: '2' } });
    await pickProduct(/Seed Corn/);
    await waitFor(() => expect(priceInput().value).toBe('2700'));
    expect(box('Rate/ac').value).toBe('2');
    expect(rateUnit().value).toBe('');
    expect(box('Total Applied').value).toBe('');
    expect(screen.getByText(/rate of 2 has no unit/)).toBeInTheDocument();
    fireEvent.change(rateUnit(), { target: { value: 'Bag' } });
    expect(box('Total Applied').value).toBe('160');
    expect(screen.queryByText(/cannot be saved/)).toBeNull();
  });

  it('a rate typed with its unit before the product is picked is kept, and the total is worked out', async () => {
    serveTables(TIER_1, OUNCES, [], JOB_80);
    await openChemicalLine();
    const pint = Array.from(rateUnit().options).find((o) => /^pt/i.test(o.value))!.value;
    fireEvent.change(rateUnit(), { target: { value: pint } });
    fireEvent.change(box('Rate/ac'), { target: { value: '2' } });
    await pickProduct(/Ounce Herbicide/);
    await waitFor(() => expect(box('Total Applied').value).toBe('20'));
    expect(rateUnit().value).toBe(pint);
  });

  it('STOCK: a total typed first is not replaced by the catalog rate', async () => {
    serveTables(TIER_1, OUNCES, [], JOB_80);
    await openChemicalLine();
    fireEvent.change(box('Total Applied'), { target: { value: '10' } });
    await pickProduct(/Ounce Herbicide/);
    await waitFor(() => expect(box('Rate/ac').value).toBe('16'));
    expect(box('Total Applied').value).toBe('10');
    expect(rateUnit().value).toMatch(/^fl oz/);
  });

  it('STOCK: a typed total of 0 is kept too, not replaced by the catalog rate', async () => {
    serveTables(TIER_1, OUNCES);
    await openChemicalLine();
    fireEvent.change(box('Total Applied'), { target: { value: '5' } });
    fireEvent.change(box('Total Applied'), { target: { value: '0' } });
    await pickProduct(/Ounce Herbicide/);
    await waitFor(() => expect(priceInput().value).toBe('2700'));
    expect(box('Total Applied').value).toBe('0');
    expect(box('Rate/ac').value).toBe('');
  });

  it('STOCK: a recipe line for a discontinued product converts as soon as its Rate Unit is picked', async () => {
    const OLD = { ...OUNCES, id: 'prod-1', is_active: false };
    serveTables(TIER_1, { ...OUNCES, id: 'prod-other', product_name: 'Other' }, [], JOB_80);
    const serve = mockFrom.getMockImplementation()!;
    mockFrom.mockImplementation((table: string) => {
      const chain = serve(table) as Record<string, unknown>;
      if (table === 'products') chain.in = () => buildChain({ data: [OLD], error: null });
      return chain;
    });
    await loadRecipe();
    await waitFor(() => expect(box('Rate/ac').value).toBe('1'));
    // The recipe has no price of its own, so the discontinued product's catalog price fills in.
    expect(priceInput().value).toBe('2700');
    const ounce = Array.from(rateUnit().options).find((o) => /^fl oz/i.test(o.value))!.value;
    fireEvent.change(rateUnit(), { target: { value: ounce } });
    expect(box('Total Applied').value).toBe('0.625');
  });

  /** `serve` with the recipe's own items, and `products.in()` (the by-id lookup) answered by `byId`. */
  function serveRecipe(item: object, byId?: (column: string, ids: string[]) => unknown) {
    const serve = mockFrom.getMockImplementation()!;
    mockFrom.mockImplementation((table: string) => {
      if (table === 'blend_recipe_items') return buildChain({ data: [{ ...RECIPE_ITEM, ...item }], error: null });
      const chain = serve(table) as Record<string, unknown>;
      if (table === 'products' && byId) chain.in = byId;
      return chain;
    });
  }
  async function saveAsRecipe(beforeSave?: () => void) {
    fireEvent.click(screen.getByRole('button', { name: /Save as Recipe/ }));
    fireEvent.change(await screen.findByPlaceholderText(/Corn Pre-Emerge/), { target: { value: 'Copy' } });
    beforeSave?.();
    fireEvent.click(screen.getByRole('button', { name: /^Save Recipe$/ }));
    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('save_blend_recipe', expect.anything()));
    const call = mockRpc.mock.calls.find(([name]) => name === 'save_blend_recipe')!;
    return (call[1] as { p_items: { rate_per_acre: number | null; quantity: number }[] }).p_items[0];
  }
  const TOTAL_ONLY = { quantity: 10, unit: 'Gal', rate_per_acre: null };

  const choose = (name: RegExp) => fireEvent.click(screen.getByRole('radio', { name }));

  it('STOCK: a line set by its total goes into a recipe only as what the user chose, never by default', async () => {
    serveTables(TIER_1, { ...OUNCES, id: 'prod-1' }, [], JOB_80);
    serveRecipe(TOTAL_ONLY);
    await loadRecipe();
    await waitFor(() => expect(box('Rate/ac').value).toBe('16'));
    const item = await saveAsRecipe(() => {
      fireEvent.click(screen.getByRole('button', { name: /^Save Recipe$/ }));
      expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/^Choose how/));
      expect(mockRpc).not.toHaveBeenCalledWith('save_blend_recipe', expect.anything());
      choose(/10 Gal on every job/);
    });
    expect(item).toMatchObject({ rate_per_acre: null, quantity: 10 });
  });

  it('MONEY: an ounce recipe is costed by the database at the exact catalog cost, not at rounded cents per ounce', async () => {
    // $30.00 a gallon is 23.4375 cents an ounce: 2,560 oz at a rounded 23 cents would record $588.80, not $600.00.
    authRole.current = 'admin';
    serveTables(TIER_1, { ...OUNCES, id: 'prod-1', current_cost: 30, tier1_price: 32 }, [], JOB_80);
    serveRecipe({ rate_per_acre: null, quantity: 2560, unit: 'fl oz', price_per_unit_cents: 25 });
    mockRpc.mockImplementation((fn: string) => Promise.resolve({ data: fn === 'job_edit_version' ? { core: 'v1', dispatches: [], rev: '1' } : fn === 'save_job' ? { job_id: 'job-1' } : null, error: null }));
    await loadRecipe();
    await waitFor(() => expect(box('Rate/ac').value).toBe('32'));
    await waitFor(() => {
      fireEvent.click(screen.getByRole('button', { name: /^Save Changes$/ }));
      expect(mockRpc).toHaveBeenCalledWith('save_job', expect.anything());
    });
    const saved = mockRpc.mock.calls.find(([name]) => name === 'save_job')![1] as { p_chemicals: unknown[] };
    expect(saved.p_chemicals[0]).toMatchObject({ quantity: 2560, unit: 'fl oz', cost_from_catalog: true });
  });

  it('MONEY: a $0 price on a product with no catalog price is not saved into a recipe', async () => {
    serveTables(TIER_1, { ...OUNCES, id: 'prod-1', tier1_price: null, tier2_price: null, tier3_price: null }, [], JOB_80);
    serveRecipe({ rate_per_acre: null, quantity: 10, unit: 'Gal', price_per_unit_cents: 2700 });
    await loadRecipe();
    await waitFor(() => expect(box('Rate/ac').value).toBe('16'));
    fireEvent.change(priceInput(), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: /Save as Recipe/ }));
    fireEvent.change(await screen.findByPlaceholderText(/Corn Pre-Emerge/), { target: { value: 'Copy' } });
    choose(/10 Gal on every job/);
    fireEvent.click(screen.getByRole('button', { name: /^Save Recipe$/ }));
    expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/cannot go in a recipe because its product has no price for this customer's tier/));
    expect(mockRpc).not.toHaveBeenCalledWith('save_blend_recipe', expect.anything());
  });

  it('retrying a recipe save with an unknown outcome reuses its request, and a changed one needs another name', async () => {
    serveTables(TIER_1, { ...OUNCES, id: 'prod-1' }, [], JOB_80);
    serveRecipe(TOTAL_ONLY);
    mockRpc.mockImplementation((fn: string) => Promise.resolve(fn === 'save_blend_recipe' ? { data: null, error: { message: 'reply lost' } } : { data: null, error: null }));
    await loadRecipe();
    await waitFor(() => expect(box('Rate/ac').value).toBe('16'));
    const keys = () => mockRpc.mock.calls.filter(([name]) => name === 'save_blend_recipe').map(([, args]) => (args as { p_idempotency_key: string }).p_idempotency_key);
    const attempt = async (choice: RegExp, n: number, name = 'Copy') => {
      fireEvent.click(screen.getByRole('button', { name: /Save as Recipe/ }));
      fireEvent.change(await screen.findByPlaceholderText(/Corn Pre-Emerge/), { target: { value: name } });
      choose(choice);
      fireEvent.click(screen.getByRole('button', { name: /^Save Recipe$/ }));
      await waitFor(() => expect(keys()).toHaveLength(n));
      await waitFor(() => expect(screen.getByRole('button', { name: /^Cancel$/ })).toBeEnabled());
      fireEvent.click(screen.getByRole('button', { name: /^Cancel$/ }));
    };
    await attempt(/10 Gal on every job/, 1);
    await attempt(/10 Gal on every job/, 2);
    await attempt(/16 fl oz per acre/, 2);
    expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/^The last save of "Copy" may have gone through/));
    await attempt(/16 fl oz per acre/, 3, 'Copy by rate');
    const [first, retry, changed] = keys();
    expect(retry).toBe(first);
    expect(changed).not.toBe(first);
  });

  /** Loads the total-only recipe and returns a way to save it again as "Copy", with each request's key. */
  const copyRecipe = async (...errors: object[]) => {
    serveTables(TIER_1, { ...OUNCES, id: 'prod-1' }, [], JOB_80);
    serveRecipe(TOTAL_ONLY);
    const replies = [...errors];
    mockRpc.mockImplementation((fn: string) => Promise.resolve({ data: null, error: fn === 'save_blend_recipe' ? replies.shift() ?? { message: 'reply lost' } : null }));
    const view = await loadRecipe();
    await waitFor(() => expect(box('Rate/ac').value).toBe('16'));
    const keys = () => mockRpc.mock.calls.filter(([name]) => name === 'save_blend_recipe').map(([, args]) => (args as { p_idempotency_key: string }).p_idempotency_key);
    const save = async (choice = /10 Gal on every job/) => {
      const sent = keys().length;
      mockToast.mockClear();
      fireEvent.click(screen.getByRole('button', { name: /Save as Recipe/ }));
      fireEvent.change(await screen.findByPlaceholderText(/Corn Pre-Emerge/), { target: { value: 'Copy' } });
      choose(choice);
      fireEvent.click(screen.getByRole('button', { name: /^Save Recipe$/ }));
      await waitFor(() => expect(mockToast).toHaveBeenCalled());
      await waitFor(() => expect(screen.getByRole('button', { name: /^Cancel$/ })).toBeEnabled());
      fireEvent.click(screen.getByRole('button', { name: /^Cancel$/ }));
      return keys().length > sent;
    };
    return { view, keys, save };
  };

  it('a refusal of the recipe itself after a lost reply frees its name, and a refused role does not', async () => {
    const { save } = await copyRecipe({ message: 'reply lost' }, { code: 'P0001', message: 'INSUFFICIENT_ROLE' }, { code: '22003', message: 'numeric field overflow' });
    await save();
    await save();
    expect(await save(/16 fl oz per acre/)).toBe(false);
    expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/may have gone through/));
    await save();
    expect(await save(/16 fl oz per acre/)).toBe(true);
  });

  it('saving the same recipe again after leaving and reopening the job reuses the lost request', async () => {
    const first = await copyRecipe();
    await first.save();
    const [key] = first.keys();
    first.view.unmount();
    mockRpc.mockClear();
    const again = await copyRecipe();
    await again.save();
    expect(again.keys()).toEqual([key]);
  });

  it('a changed recipe cannot take the name of a lost save after the job is left and reopened', async () => {
    const first = await copyRecipe();
    await first.save();
    first.view.unmount();
    mockRpc.mockClear();
    const again = await copyRecipe();
    expect(await again.save(/16 fl oz per acre/)).toBe(false);
    expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/^The last save of "Copy" may have gone through/));
  });

  it('MONEY: a reopened recipe retried just before its 10 minutes end still reuses its request after them', async () => {
    const first = await copyRecipe();
    await first.save();
    const [key] = first.keys();
    first.view.unmount();
    mockRpc.mockClear();
    const again = await copyRecipe();
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now');
    try {
      clock.mockImplementation(() => start + 9 * 60_000);
      await again.save();
      clock.mockImplementation(() => start + 11 * 60_000);
      expect(await again.save(/16 fl oz per acre/)).toBe(false);
      await again.save();
    } finally { clock.mockRestore(); }
    expect(again.keys()).toEqual([key, key]);
  });

  it('a recipe refused outright leaves its name free, also after the job is reopened', async () => {
    const first = await copyRecipe({ code: '22003', message: 'numeric field overflow' });
    await first.save();
    first.view.unmount();
    const again = await copyRecipe();
    expect(await again.save(/16 fl oz per acre/)).toBe(true);
  });

  it('the recipe dialog stays as it is while its save is on the way', async () => {
    serveTables(TIER_1, { ...OUNCES, id: 'prod-1' }, [], JOB_80);
    serveRecipe(TOTAL_ONLY);
    mockRpc.mockImplementation((fn: string) => fn === 'save_blend_recipe' ? new Promise(() => {}) : Promise.resolve({ data: null, error: null }));
    await loadRecipe();
    await waitFor(() => expect(box('Rate/ac').value).toBe('16'));
    await saveAsRecipe(() => choose(/10 Gal on every job/));
    expect(screen.getByPlaceholderText(/Corn Pre-Emerge/)).toBeDisabled();
    expect(screen.getByRole('button', { name: /^Cancel$/ })).toBeDisabled();
  });

  it('STOCK: the same line can be saved by its rate instead', async () => {
    serveTables(TIER_1, { ...OUNCES, id: 'prod-1' }, [], JOB_80);
    serveRecipe(TOTAL_ONLY);
    await loadRecipe();
    await waitFor(() => expect(box('Rate/ac').value).toBe('16'));
    const item = await saveAsRecipe(() => choose(/16 fl oz per acre/));
    expect(item).toMatchObject({ rate_per_acre: 16, quantity: 10 });
  });

  it('a line set by its rate is not asked about', async () => {
    serveTables(TIER_1, { ...OUNCES, id: 'prod-1' }, [], JOB_80);
    serveRecipe(TOTAL_ONLY);
    await loadRecipe();
    await waitFor(() => expect(box('Rate/ac').value).toBe('16'));
    fireEvent.change(box('Rate/ac'), { target: { value: '48' } });
    const item = await saveAsRecipe(() => expect(screen.queryByRole('radio')).toBeNull());
    expect(item).toMatchObject({ rate_per_acre: 48, quantity: 30 });
  });

  it('a recipe naming a product that no longer exists is not loaded in part', async () => {
    serveTables(TIER_1, { ...OUNCES, id: 'prod-other', product_name: 'Other' }, [], JOB_80);
    serveRecipe({}, () => buildChain({ data: [], error: null }));
    await loadRecipe();
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/no longer in the catalog, so nothing was loaded/)));
    expect(screen.queryByText('Rate/ac')).toBeNull();
  });

  it('STOCK: a cancelled recipe load never fills the grid, even when its products arrive later', async () => {
    let answer: (value: unknown) => void = () => {};
    serveTables(TIER_1, { ...OUNCES, id: 'prod-other', product_name: 'Other' }, [], JOB_80);
    const lookup = vi.fn(() => new Promise((resolve) => { answer = resolve; }));
    serveRecipe({}, lookup);
    await loadRecipe();
    await waitFor(() => expect(lookup).toHaveBeenCalled());
    mockToast.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/ }));
    await act(async () => { answer({ data: [{ ...OUNCES, id: 'prod-1' }], error: null }); });
    await pageSettled();
    expect(screen.queryByText('Rate/ac')).toBeNull();
    expect(mockToast).not.toHaveBeenCalled();
  });

  it('STOCK: Use Last Recipe can be cancelled when its read never answers, and its late answer fills nothing', async () => {
    localStorage.setItem('crx-last-recipe-id', 'recipe-1');
    let answer: (value: unknown) => void = () => {};
    serveTables(TIER_1, { ...OUNCES, id: 'prod-other', product_name: 'Other' }, [], JOB_80);
    const lookup = vi.fn(() => new Promise((resolve) => { answer = resolve; }));
    serveRecipe({}, lookup);
    render(<RouterProvider router={createMemoryRouter([{ path: '/jobs/:id', element: <JobDetail /> }], { initialEntries: ['/jobs/job-1?tab=chemicals'] })} />);
    const useLast = await screen.findByRole('button', { name: /Use Last Recipe/ });
    await pageSettled();
    expect(screen.queryByRole('button', { name: 'Cancel Loading' })).toBeNull();
    fireEvent.click(useLast);
    await waitFor(() => expect(lookup).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Loading' }));
    expect(screen.getByRole('button', { name: /Select Recipe/ })).toBeEnabled();
    await act(async () => { answer({ data: [{ ...OUNCES, id: 'prod-1' }], error: null }); });
    await pageSettled();
    localStorage.removeItem('crx-last-recipe-id');
    expect(screen.queryByText('Rate/ac')).toBeNull();
  });

  it('STOCK: Use Last Recipe does not replace a line typed while it was loading', async () => {
    localStorage.setItem('crx-last-recipe-id', 'recipe-1');
    let answer: (value: unknown) => void = () => {};
    serveTables(TIER_1, { ...OUNCES, id: 'prod-other', product_name: 'Other' }, [], JOB_80);
    // The picked line reads its label data through the same lookup, so only the recipe's own product is held back.
    const lookup = vi.fn((_column: string, ids: string[]) => ids.includes('prod-1')
      ? new Promise((resolve) => { answer = resolve; })
      : buildChain({ data: [], error: null }));
    serveRecipe({}, lookup);
    await openChemicalLine();
    await pickProduct(/Other/);
    await waitFor(() => expect(screen.getByRole('button', { name: /Save as Recipe/ })).toBeEnabled());
    fireEvent.click(await screen.findByRole('button', { name: /Use Last Recipe/ }));
    await waitFor(() => expect(lookup).toHaveBeenCalledWith('id', ['prod-1']));
    // What the recipe keeps is chosen by line, so it cannot be chosen while the lines may be replaced.
    expect(screen.getByRole('button', { name: /Save as Recipe/ })).toBeDisabled();
    // Opened now, the picker would be filled and closed by the load already on its way.
    expect(screen.getByRole('button', { name: /Select Recipe/ })).toBeDisabled();
    fireEvent.change(box('Total Applied'), { target: { value: '7' } });
    await act(async () => { answer({ data: [{ ...OUNCES, id: 'prod-1' }], error: null }); });
    await pageSettled();
    localStorage.removeItem('crx-last-recipe-id');
    expect(box('Total Applied').value).toBe('7');
    expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/chemicals changed while/));
  });

  it('MONEY: a clean job is not started or completed while a recipe is still loading into it', async () => {
    localStorage.setItem('crx-last-recipe-id', 'recipe-1');
    serveTables(TIER_1, { ...OUNCES, id: 'prod-other', product_name: 'Other' }, [], JOB_80);
    const lookup = vi.fn(() => new Promise(() => {}));
    serveRecipe({}, lookup);
    render(<RouterProvider router={createMemoryRouter([{ path: '/jobs/:id', element: <JobDetail /> }], { initialEntries: ['/jobs/job-1?tab=chemicals'] })} />);
    await screen.findByRole('button', { name: /Use Last Recipe/ });
    await pageSettled();
    fireEvent.click(screen.getByRole('button', { name: /Use Last Recipe/ }));
    await waitFor(() => expect(lookup).toHaveBeenCalled());
    localStorage.removeItem('crx-last-recipe-id');
    for (const name of [/^Start Job$/, /^Complete Job$/]) {
      mockToast.mockClear();
      fireEvent.click(screen.getByRole('button', { name }));
      expect(mockToast).toHaveBeenCalledWith('warning', expect.stringMatching(/still loading into this job/));
    }
    expect(mockRpc).not.toHaveBeenCalledWith('start_job', expect.anything());
    expect(screen.queryByRole('dialog', { name: /Complete Job/ })).toBeNull();
  });

  it('a recipe whose discontinued product cannot be looked up is not loaded half-filled', async () => {
    serveTables(TIER_1, { ...OUNCES, id: 'prod-other', product_name: 'Other' }, [], JOB_80);
    serveRecipe({}, () => buildChain({ data: null, error: { message: 'lookup failed' } }));
    await loadRecipe();
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.anything()));
    expect(mockToast).not.toHaveBeenCalledWith('success', expect.stringMatching(/from recipe/));
    expect(screen.queryByText('Rate/ac')).toBeNull();
  });

  it('STOCK: a seed recipe kept as a fixed total loads ready to save when the product has no usual rate unit', async () => {
    const SEED = { ...OUNCES, id: 'prod-1', product_form: 'seed', unit_size: 'Unit', inventory_unit: 'Unit', rate_unit: null, rate_per_acre: null };
    serveTables(TIER_1, SEED, [], JOB_80);
    serveRecipe({ unit: 'Unit', quantity: 40, rate_per_acre: null });
    await loadRecipe();
    await waitFor(() => expect(box('Total Applied').value).toBe('40'));
    expect(rateUnit().value).toMatch(/^unit$/i);
    expect(box('Rate/ac').value).toBe('0.5');
    expect(screen.queryByText(/cannot be saved/)).toBeNull();
  });

  it('STOCK: a discontinued seed product still offers its own unit as the Rate Unit', async () => {
    const SEED = { ...OUNCES, id: 'prod-1', is_active: false, product_form: 'seed', inventory_unit: 'Bag', rate_unit: 'Bag', rate_per_acre: null };
    serveTables(TIER_1, { ...OUNCES, id: 'prod-other', product_name: 'Other' }, [], JOB_80);
    serveRecipe({ unit: 'Bag' }, () => buildChain({ data: [SEED], error: null }));
    await loadRecipe();
    await waitFor(() => expect(box('Rate/ac').value).toBe('1'));
    const bag = Array.from(rateUnit().options).find((o) => /^bag$/i.test(o.value));
    expect(bag).toBeDefined();
    fireEvent.change(rateUnit(), { target: { value: bag!.value } });
    expect(box('Total Applied').value).toBe('80');
  });

  it('a total typed before any fields is kept, and the line asks for the fields', async () => {
    serveTables(TIER_1, OUNCES);
    await openChemicalLine();
    fireEvent.change(box('Total Applied'), { target: { value: '10' } });
    await pickProduct(/Ounce Herbicide/);
    await waitFor(() => expect(priceInput().value).toBe('2700'));
    expect(box('Total Applied').value).toBe('10');
    expect(box('Rate/ac').value).toBe('');
    expect(screen.queryByText(/does not match its rate/)).toBeNull();
  });

  it('MONEY: an admin sees the cost notice on a discontinued product, and not on a finished job', async () => {
    authRole.current = 'admin';
    const line = {
      id: 'jc-1', product_id: 'prod-old', product: { product_name: 'Old Herbicide' }, quantity: 20, unit: 'Gal', rate_per_acre: 32,
      rate_unit: 'fl oz/ac', cost_per_unit_cents: 2000, price_per_unit_cents: 1999, customer_supplied: false, sort_order: 0, driver: 'rate',
    };
    const OLD = { ...OUNCES, id: 'prod-old', product_name: 'Old Herbicide', is_active: false };
    const openWith = (status: string) => {
      serveTables(TIER_1, OUNCES, [], { ...JOB_80, status, job_chemicals: [line] });
      const serve = mockFrom.getMockImplementation()!;
      // Only a read by id finds the discontinued product.
      mockFrom.mockImplementation((table: string) => {
        const chain = serve(table) as Record<string, unknown>;
        if (table === 'products') chain.in = () => buildChain({ data: [OLD], error: null });
        return chain;
      });
      const router = createMemoryRouter([{ path: '/jobs/:id', element: <JobDetail /> }], { initialEntries: ['/jobs/job-1?tab=chemicals'] });
      return render(<RouterProvider router={router} />);
    };
    const first = openWith('scheduled');
    expect(await screen.findByText(/Priced below cost/)).toBeInTheDocument();
    first.unmount();
    openWith('completed');
    expect((await screen.findAllByDisplayValue('1999')).length).toBeGreaterThan(0);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(screen.queryByText(/Priced below cost/)).toBeNull();
  });

  it('MONEY: an admin is told at once when the price is under the current catalog cost', async () => {
    authRole.current = 'admin';
    serveTables(TIER_1, OUNCES, [], JOB_80);
    await openChemicalLine();
    await pickProduct(/Ounce Herbicide/);
    await waitFor(() => expect(priceInput().value).toBe('2700'));
    expect(screen.queryByText(/Priced below cost/)).toBeNull();
    fireEvent.change(priceInput(), { target: { value: '1999' } });
    expect(await screen.findByText(/Priced below cost/)).toBeInTheDocument();
    fireEvent.change(priceInput(), { target: { value: '2000' } });
    await waitFor(() => expect(screen.queryByText(/Priced below cost/)).toBeNull());
  });

  it('MONEY: a line the invoice would round to $0.00 is refused while it can still be fixed', async () => {
    const line = {
      id: 'jc-1', product_id: 'prod-1', product: { product_name: 'Ounce Herbicide' }, quantity: 0.5, unit: 'fl oz', rate_per_acre: 0.0063,
      rate_unit: 'fl oz/ac', price_per_unit_cents: 1, customer_supplied: false, sort_order: 0, driver: 'qty',
    };
    serveTables(TIER_1, OUNCES, [], { ...JOB_80, job_chemicals: [line] });
    render(<RouterProvider router={createMemoryRouter([{ path: '/jobs/:id', element: <JobDetail /> }], { initialEntries: ['/jobs/job-1?tab=chemicals'] })} />);
    expect(await screen.findByText(/the invoice bills it as 0\.0039 Gal, which comes to \$0\.00/)).toBeInTheDocument();
  });

  const pickCustomer = (id: string) => {
    const select = [...document.querySelectorAll('select')].find((el) => [...el.options].some((o) => o.value === 'cust-active'))!;
    fireEvent.change(select, { target: { value: id } });
  };

  it("MONEY: changing the customer moves a catalog price to the new customer's tier", async () => {
    serveTables({ data: { id: 'cust-inactive', assigned_tier: 3 }, error: null }, { ...OUNCES, tier3_price: 24 }, [], JOB_80);
    await openChemicalLine();
    await pickProduct(/Ounce Herbicide/);
    await waitFor(() => expect(priceInput().value).toBe('2400'));
    expect(box('Total Applied').value).toBe('20');
    pickCustomer('cust-active');
    expect(priceInput().value).toBe('2700');
    expect(mockToast).toHaveBeenCalledWith('info', "Now at this customer's price: Ounce Herbicide.");
    // The new customer's fields are not chosen yet, so nothing is left of the old acres.
    expect(box('Total Applied').value).toBe('0');
  });

  it('MONEY: a typed price that equals the catalog price is still the agreed price', async () => {
    serveTables({ data: { id: 'cust-inactive', assigned_tier: 3 }, error: null }, { ...OUNCES, tier3_price: 24 }, [], JOB_80);
    await openChemicalLine();
    await pickProduct(/Ounce Herbicide/);
    fireEvent.change(priceInput(), { target: { value: '2500' } });
    fireEvent.change(priceInput(), { target: { value: '2400' } });
    pickCustomer('cust-active');
    expect(priceInput().value).toBe('2400');
    expect(mockToast).toHaveBeenCalledWith('info', 'Price not changed: Ounce Herbicide. Check it is right for this customer.');
  });

  it.each([
    ['its own price, equal to the catalog price, stays', 2400, '2400'],
    ['no price takes the new customer\'s catalog price', 0, '2700'],
  ])('MONEY: changing the customer after loading a recipe: %s', async (_name, recipeCents, want) => {
    serveTables({ data: { id: 'cust-inactive', assigned_tier: 3 }, error: null }, { ...OUNCES, id: 'prod-1', tier3_price: 24 }, [], JOB_80);
    serveRecipe({ unit: 'Gal', price_per_unit_cents: recipeCents });
    await loadRecipe();
    await waitFor(() => expect(priceInput().value).toBe('2400'));
    pickCustomer('cust-active');
    expect(priceInput().value).toBe(want);
  });

  it('MONEY: a saved line keeps its price when the customer changes, equal to the catalog or not', async () => {
    const line = {
      id: 'jc-1', product_id: 'prod-1', product: { product_name: 'Ounce Herbicide' }, quantity: 20, unit: 'Gal', rate_per_acre: 32,
      rate_unit: 'fl oz/ac', price_per_unit_cents: 2400, customer_supplied: false, sort_order: 0, driver: 'rate',
    };
    serveTables({ data: { id: 'cust-inactive', assigned_tier: 3 }, error: null }, { ...OUNCES, tier3_price: 24 }, [], { ...JOB_80, job_chemicals: [line] });
    openJob();
    await waitFor(() => expect(priceInput().value).toBe('2400'));
    await pageSettled();
    await waitFor(() => expect(customerByIdReads).toBeGreaterThan(0));
    pickCustomer('cust-active');
    expect(priceInput().value).toBe('2400');
    expect(mockToast).toHaveBeenCalledWith('info', expect.stringMatching(/^Price not changed: Ounce Herbicide/));
  });

  const OLD_LINE = {
    id: 'jc-1', product_id: 'prod-old', product: { product_name: 'Old Herbicide' }, quantity: 20, unit: 'Gal', rate_per_acre: 32,
    rate_unit: 'fl oz/ac', price_per_unit_cents: 2700, customer_supplied: false, sort_order: 0, driver: 'rate',
  };
  const OLD = { ...OUNCES, id: 'prod-old', product_name: 'Old Herbicide', is_active: false };
  const openJob = () => render(<RouterProvider router={createMemoryRouter([{ path: '/jobs/:id', element: <JobDetail /> }],
    { initialEntries: ['/jobs/job-1?tab=chemicals'] })} />);

  it('MONEY: picking the same product again keeps an agreed price, and says so', async () => {
    // A quote-made line: 20 Gal at an agreed 31 dollars, where the catalog says 27.
    const line = { ...OLD_LINE, product_id: 'prod-1', product: { product_name: 'Ounce Herbicide' }, price_per_unit_cents: 3100, driver: null };
    serveTables(TIER_1, OUNCES, [], { ...JOB_80, job_chemicals: [line] });
    openJob();
    await waitFor(() => expect(priceInput().value).toBe('3100'));
    await pageSettled();
    await waitFor(() => expect((screen.getByPlaceholderText('Select product...') as HTMLInputElement).value).toMatch(/Unit: Gal/));
    await pickProduct(/Ounce Herbicide/);
    expect(priceInput().value).toBe('3100');
    expect(box('Total Applied').value).toBe('20');
    expect(mockToast).toHaveBeenCalledWith('info', expect.stringMatching(/^Ounce Herbicide is already on this line, so its price and amounts were kept/));
  });

  it('MONEY: tabbing past a discontinued product does not clear its line', async () => {
    serveTables(TIER_1, OUNCES, [], { ...JOB_80, job_chemicals: [OLD_LINE] });
    serveRecipe({}, () => buildChain({ data: [OLD], error: null }));
    openJob();
    await waitFor(() => expect(priceInput().value).toBe('2700'));
    await pageSettled();
    const picker = screen.getByPlaceholderText('Select product...') as HTMLInputElement;
    await waitFor(() => expect(picker.value).toMatch(/^Old Herbicide/));
    fireEvent.focus(picker);
    fireEvent.blur(picker);
    expect(priceInput().value).toBe('2700');
    expect(box('Rate/ac').value).toBe('32');
    // Choosing it again keeps the line too: it is not in the catalog list to fill from.
    fireEvent.click(picker);
    fireEvent.click(await screen.findByRole('option', { name: /Old Herbicide/ }));
    fireEvent.change(priceInput(), { target: { value: '2600' } });
    pickCustomer('cust-active');
    expect(mockToast).toHaveBeenCalledWith('info', 'Price not changed: Old Herbicide. Check it is right for this customer.');
  });

  it('MONEY: a discontinued line that stops being customer supplied takes its catalog price', async () => {
    serveTables(TIER_1, OUNCES, [], { ...JOB_80, job_chemicals: [{ ...OLD_LINE, price_per_unit_cents: 0, customer_supplied: true }] });
    serveRecipe({}, () => buildChain({ data: [OLD], error: null }));
    openJob();
    await waitFor(() => expect((screen.getByPlaceholderText('Select product...') as HTMLInputElement).value).toMatch(/Unit: Gal/));
    await pageSettled();
    fireEvent.click(document.getElementById('cust-supp-0') as HTMLInputElement);
    expect(priceInput().value).toBe('2700');
    expect(mockToast).toHaveBeenCalledWith('info', 'Old Herbicide is billed again, at its catalog price.');
  });

  it('MONEY: a job is not saved until every product is read, and Save asks for it again', async () => {
    let answer: unknown = { data: null, error: { message: 'offline' } };
    const lookup = vi.fn(() => buildChain(answer as { data: unknown; error: unknown }));
    serveTables(TIER_1, OUNCES, [], { ...JOB_80, job_chemicals: [OLD_LINE] });
    serveRecipe({}, lookup);
    openJob();
    await waitFor(() => expect(lookup).toHaveBeenCalled());
    const save = () => fireEvent.click(screen.getAllByRole('button', { name: /^Save/ }).find((b) => !/Recipe/.test(b.textContent ?? ''))!);
    fireEvent.change(box('Warehouse'), { target: { value: 'North' } });
    await waitFor(() => { save(); expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/product details for "Old Herbicide" are not loaded yet/)); });
    expect(mockRpc).not.toHaveBeenCalledWith('save_job', expect.anything());
    answer = { data: [OLD], error: null };
    save();
    await waitFor(() => expect((screen.getByPlaceholderText('Select product...') as HTMLInputElement).value).toMatch(/Unit: Gal/));
    save();
    // Past the line checks: the next stop is the job version, which this fixture does not serve.
    await waitFor(() => expect(mockToast).toHaveBeenLastCalledWith('error', expect.stringMatching(/could not check whether the job is current/)));
  });

  it('STOCK: new acres still work out the total while a discontinued product is loading', async () => {
    const line = { ...OLD_LINE, driver: 'rate', product: { ...OLD_LINE.product, product_form: 'liquid' } };
    serveTables(TIER_1, OUNCES, [], { ...JOB_80, job_chemicals: [line] });
    serveRecipe({}, vi.fn(() => new Promise(() => {})));
    openJob();
    await waitFor(() => expect(box('Total Applied').value).toBe('20'));
    await pageSettled();
    const acres = await screen.findByDisplayValue('80');
    await waitFor(() => expect(acres).toBeEnabled());
    fireEvent.change(acres, { target: { value: '40' } });
    expect(box('Total Applied').value).toBe('10');
  });

  it('MONEY: a reopened gallon line asks for its cost when its Unit changes, also when it equals the catalog cost', async () => {
    authRole.current = 'admin';
    for (const cost of [2000, 1900]) {
      mockToast.mockClear();
      const line = { ...OLD_LINE, product_id: 'prod-1', product: { product_name: 'Ounce Herbicide' }, cost_per_unit_cents: cost, driver: 'rate' };
      serveTables(TIER_1, OUNCES, [], { ...JOB_80, job_chemicals: [line] });
      const { unmount } = openJob();
      await waitFor(() => expect((screen.getByPlaceholderText('Select product...') as HTMLInputElement).value).toMatch(/Unit: Gal/));
      await pageSettled();
      expect(screen.queryByRole('button', { name: 'Use catalog cost' })).toBeNull();
      const unit = screen.getByText('Unit').parentElement!.querySelector('select')!;
      await waitFor(() => expect(unit).toBeEnabled());
      const pick = (name: RegExp) => fireEvent.change(unit, { target: { value: [...unit.options].find((o) => name.test(o.value))!.value } });
      pick(/^fl oz$/i);
      // An agreed cost can equal the catalog's, and nothing saved tells them apart: never guessed.
      expect(box('Cost ¢/unit')).toMatchObject({ value: '', placeholder: '' });
      expect(mockToast).toHaveBeenCalledWith('info', expect.stringMatching(/cost and price were entered per Gal.*If the cost was the catalog cost, press Use catalog cost/));
      fireEvent.change(priceInput(), { target: { value: '21' } });
      expect(screen.getByText(/its cost is blank/)).toBeInTheDocument();
      // One press answers with the exact catalog cost, which the save works out.
      fireEvent.click(screen.getByRole('button', { name: 'Use catalog cost' }));
      expect(box('Cost ¢/unit').placeholder).toBe('Calculated on save');
      expect(screen.queryByText(/its cost is blank/)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Use catalog cost' })).toBeNull();
      // Back in the unit it was saved in, the save would restore the saved cost, so it is asked again.
      pick(/^gal$/i);
      expect(box('Cost ¢/unit')).toMatchObject({ value: '', placeholder: '' });
      // The catalog's own whole cents, sent as a typed cost, which the save does not replace.
      fireEvent.click(screen.getByRole('button', { name: 'Use catalog cost' }));
      expect(box('Cost ¢/unit').value).toBe('2000');
      unmount();
    }
  });

  it('MONEY: Use catalog cost never hands back a cost saved for the same unit', async () => {
    authRole.current = 'admin';
    // Saved per ounce at an agreed 12 cents; the catalog's 20 dollars a gallon is 15.6 cents.
    const line = { ...OLD_LINE, product_id: 'prod-1', product: { product_name: 'Ounce Herbicide' }, quantity: 2560, unit: 'fl oz', cost_per_unit_cents: 12, price_per_unit_cents: 21, driver: 'rate' };
    serveTables(TIER_1, OUNCES, [], { ...JOB_80, job_chemicals: [line] });
    openJob();
    await waitFor(() => expect((screen.getByPlaceholderText('Select product...') as HTMLInputElement).value).toMatch(/Unit: Gal/));
    await pageSettled();
    await waitFor(() => expect(box('Cost ¢/unit')).toBeEnabled());
    fireEvent.change(box('Cost ¢/unit'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Use catalog cost' }));
    // The save matches this line by its unit and would keep 12 cents, so the screen does not promise the catalog's.
    expect(mockToast).toHaveBeenCalledWith('warning', expect.stringMatching(/saving would keep that one\. Type the cost per fl oz/));
    expect(box('Cost ¢/unit')).toMatchObject({ value: '', placeholder: '' });
  });

  it('MONEY: an agreed cost typed after a unit change is kept, and a rep is asked for no cost', async () => {
    const line = { ...OLD_LINE, product_id: 'prod-1', product: { product_name: 'Ounce Herbicide' }, cost_per_unit_cents: 2000, driver: 'rate' };
    const toOunces = async () => {
      serveTables(TIER_1, OUNCES, [], { ...JOB_80, job_chemicals: [line] });
      const view = openJob();
      await waitFor(() => expect((screen.getByPlaceholderText('Select product...') as HTMLInputElement).value).toMatch(/Unit: Gal/));
      await pageSettled();
      const unit = screen.getByText('Unit').parentElement!.querySelector('select')!;
      await waitFor(() => expect(unit).toBeEnabled());
      fireEvent.change(unit, { target: { value: [...unit.options].find((o) => /^fl oz$/i.test(o.value))!.value } });
      return view;
    };
    authRole.current = 'admin';
    const { unmount } = await toOunces();
    fireEvent.change(box('Cost ¢/unit'), { target: { value: '16' } });
    expect(box('Cost ¢/unit')).toMatchObject({ value: '16', placeholder: '' });
    expect(screen.queryByRole('button', { name: 'Use catalog cost' })).toBeNull();
    unmount();
    authRole.current = 'sales_rep';
    mockToast.mockClear();
    await toOunces();
    expect(screen.queryByRole('button', { name: 'Use catalog cost' })).toBeNull();
    expect(mockToast).not.toHaveBeenCalledWith('info', expect.stringMatching(/cost/));
  });

  it('STOCK: a dropped recipe load never replaces what a newer load found for the same product', async () => {
    const answers: ((value: unknown) => void)[] = [];
    serveTables(TIER_1, { ...OUNCES, id: 'prod-other', product_name: 'Other' }, [], JOB_80);
    serveRecipe({ unit: 'Gal' }, () => new Promise((resolve) => { answers.push(resolve); }));
    await loadRecipe();
    await waitFor(() => expect(answers.length).toBe(1));
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Select Recipe/ }));
    fireEvent.change(await screen.findByLabelText('Select recipe'), { target: { value: 'recipe-1' } });
    fireEvent.click(screen.getByRole('button', { name: /Load Recipe/ }));
    await waitFor(() => expect(answers.length).toBe(2));
    await act(async () => { answers[1]({ data: [{ ...OUNCES, id: 'prod-1', product_name: 'Newer' }], error: null }); });
    await pageSettled();
    await waitFor(() => expect(box('Rate/ac').value).toBe('1'));
    await act(async () => { answers[0]({ data: [{ ...OUNCES, id: 'prod-1', product_name: 'Older' }], error: null }); });
    await pageSettled();
    expect((screen.getByPlaceholderText('Select product...') as HTMLInputElement).value).toMatch(/^Newer/);
  });

  it('MONEY: changing the customer keeps a typed price and says to check it', async () => {
    serveTables({ data: { id: 'cust-inactive', assigned_tier: 3 }, error: null }, { ...OUNCES, tier3_price: 24 }, [], JOB_80);
    await openChemicalLine();
    await pickProduct(/Ounce Herbicide/);
    fireEvent.change(priceInput(), { target: { value: '2550' } });
    pickCustomer('cust-active');
    expect(priceInput().value).toBe('2550');
    expect(mockToast).toHaveBeenCalledWith('info', 'Price not changed: Ounce Herbicide. Check it is right for this customer.');
  });

  it('STOCK: Replace or Add cannot be switched while a recipe loads, and leaving the page drops it', async () => {
    localStorage.setItem('crx-last-recipe-id', 'recipe-before');
    let answer: (value: unknown) => void = () => {};
    serveTables(TIER_1, { ...OUNCES, id: 'prod-other', product_name: 'Other' }, [], JOB_80);
    const lookup = vi.fn(() => new Promise((resolve) => { answer = resolve; }));
    serveRecipe({}, lookup);
    await loadRecipe();
    await waitFor(() => expect(lookup).toHaveBeenCalled());
    screen.getAllByRole('radio').forEach((radio) => expect(radio).toBeDisabled());
    expect(screen.getByLabelText('Select recipe')).toBeDisabled();
    cleanup();
    await act(async () => { answer({ data: [{ ...OUNCES, id: 'prod-1' }], error: null }); });
    await pageSettled();
    expect(localStorage.getItem('crx-last-recipe-id')).toBe('recipe-before');
    localStorage.removeItem('crx-last-recipe-id');
  });

  it('MONEY: a reopened line takes the catalog cost again when its unit changes', async () => {
    authRole.current = 'admin';
    serveTables(TIER_1, { ...OUNCES, id: 'prod-1' }, [], { ...JOB_80, job_chemicals: [{
      id: 'jc-1', product_id: 'prod-1', product: { product_name: 'Ounce Herbicide' }, quantity: 2560, unit: 'fl oz', rate_per_acre: 32,
      rate_unit: 'fl oz/ac', cost_per_unit_cents: 16, catalog_cost_per_line_unit_dollars: '0.15625', price_per_unit_cents: 21,
      customer_supplied: false, sort_order: 0, driver: 'rate',
    }] });
    const router = createMemoryRouter([{ path: '/jobs/:id', element: <JobDetail /> }], { initialEntries: ['/jobs/job-1?tab=chemicals'] });
    render(<RouterProvider router={router} />);
    await screen.findByText('Total Applied');
    await pageSettled();
    const unit = screen.getByText('Unit').parentElement!.querySelector('select')!;
    await waitFor(() => expect(unit).toBeEnabled());
    fireEvent.change(unit, { target: { value: [...unit.options].find((o) => /^gal$/i.test(o.value))!.value } });
    expect(box('Total Applied').value).toBe('20');
    expect(box('Cost ¢/unit').placeholder).toBe('Calculated on save');
    expect(mockToast).toHaveBeenCalledWith('info', expect.stringMatching(/line's price was entered per fl oz, so it was cleared/));
    expect(priceInput().value).toBe('');
  });
});
