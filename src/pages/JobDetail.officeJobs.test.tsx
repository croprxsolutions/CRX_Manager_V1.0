import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { buildChemicalApplicationReportData } from '../lib/chemicalApplicationReportData';

const { mockFrom, mockRpc, mockToast, mockReportPdf, sourceReadiness } = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  mockToast: vi.fn(),
  mockReportPdf: vi.fn(),
  sourceReadiness: {
    chemicalSources: { available: true, sourcesByChemicalId: { 'jc-1': 'vendor-1' } as Record<string, string | null> },
    stockPath: { available: true, path: 'batch' } as { available: boolean; path: string | null },
    vendorNamesAvailable: true,
  },
}));

function chain(result: { data: unknown; error: unknown }): Record<string, unknown> {
  const self: Record<string, unknown> = {};
  const method = (..._args: unknown[]) => self;
  for (const name of ['select', 'insert', 'update', 'upsert', 'delete', 'eq', 'neq', 'gt', 'gte', 'lt', 'lte',
    'like', 'ilike', 'is', 'in', 'contains', 'containedBy', 'range', 'filter', 'not', 'or', 'and', 'match',
    'order', 'limit', 'offset', 'single', 'maybeSingle', 'csv', 'rollback', 'returns', 'textSearch',
    'overlaps', 'abortSignal']) self[name] = method;
  const promise = Promise.resolve({ ...result, count: Array.isArray(result.data) ? result.data.length : null });
  self.then = promise.then.bind(promise);
  self.catch = promise.catch.bind(promise);
  self.finally = promise.finally.bind(promise);
  return self;
}

vi.mock('../lib/db', async (importOriginal) => {
  const actual = await (importOriginal() as Promise<Record<string, unknown>>);
  return {
    ...actual,
    supabase: { from: mockFrom, rpc: mockRpc, storage: { from: vi.fn() } },
    // Left real, the loader worksheet panel's reads went to the network and could end in another test.
    supabaseUntyped: { from: mockFrom, rpc: mockRpc, storage: { from: vi.fn() } },
  };
});
vi.mock('../lib/jobSourcedFrom', async (importOriginal) => {
  const actual = await (importOriginal() as Promise<Record<string, unknown>>);
  return {
    ...actual,
    get FIELD_SOURCED_FROM_DB_READY() { return true; },
    loadJobStockPath: async () => sourceReadiness.stockPath,
    loadNewJobStockPath: async () => ({ available: true, path: 'batch' }),
    loadJobChemicalSources: async () => sourceReadiness.chemicalSources,
    loadActiveJobSourceVendors: async () => ({
      available: true,
      vendors: [{ id: 'vendor-1', name: 'Field Supplier', archived: false, isCustomerSource: false },
        { id: 'vendor-customer', name: 'Customer', archived: false, isCustomerSource: true }],
    }),
    loadJobVendorDisplayData: async (args: {
      sourceVendorIds: readonly (string | null | undefined)[];
      includeSourceVendors: boolean;
    }) => {
      const sourceVendorIds = args.includeSourceVendors
        ? [...new Set(args.sourceVendorIds.filter((id): id is string => typeof id === 'string' && id.length > 0))]
        : [];
      return {
        available: sourceReadiness.vendorNamesAvailable,
        sourceVendorIds,
        sourceVendors: sourceVendorIds.includes('vendor-1')
          ? [{ id: 'vendor-1', name: 'Field Supplier', archived: false }]
          : [],
      };
    },
  };
});
vi.mock('../lib/costFields', async (importOriginal) => {
  const actual = await (importOriginal() as Promise<Record<string, unknown>>);
  return {
    ...actual,
    withAdminCost: async (_table: string, row: unknown) => row,
    withAdminCosts: async (_table: string, rows: readonly unknown[]) => [...rows],
  };
});
vi.mock('../lib/jobStaleEdit', async (importOriginal) => ({
  ...(await (importOriginal() as Promise<Record<string, unknown>>)),
  readJobEditVersion: async () => ({ core: 'v', dispatches: [], rev: 'r' }),
}));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: 'user-1', role: 'admin', full_name: 'Test Admin' }, role: 'admin' }),
}));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));
vi.mock('../hooks/useIdempotencyKey', () => ({
  useIdempotencyKey: () => ({ getKey: () => 'test-idem-key', resetKey: vi.fn(), getKeyFor: () => 'test-idem-key', resetKeyFor: vi.fn() }),
}));
vi.mock('../hooks/usePageMeta', () => ({ usePageMeta: () => {} }));
vi.mock('../hooks/useUnsavedChanges', () => ({ useUnsavedChanges: () => ({ state: 'unblocked', reset: vi.fn(), proceed: vi.fn() }) }));
vi.mock('../components/team/RelatedNotes', () => ({ default: () => null }));
vi.mock('../components/jobs/JobAttachments', () => ({ default: () => null }));
// Its own rules are in FieldWorkReview.test.tsx; here only what the page tells it.
vi.mock('../components/jobs/FieldWorkReview', () => ({
  default: ({ chemicalsLoading, hasUnsavedEdits }: { chemicalsLoading: boolean; hasUnsavedEdits: boolean }) => (
    <p>{chemicalsLoading ? 'Close waits for products' : hasUnsavedEdits ? 'Close waits for a save' : 'Close may go ahead'}</p>
  ),
}));
vi.mock('../components/jobs/JobFieldMap', () => ({ default: () => null }));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));
vi.mock('../lib/criticalAction', () => ({
  runCriticalAction: async ({ action, setLoading }: { action: () => Promise<void>; setLoading?: (value: boolean) => void }) => {
    setLoading?.(true);
    try { await action(); } finally { setLoading?.(false); }
  },
}));
vi.mock('../lib/dateUtils', async (importOriginal) => ({
  ...(await (importOriginal() as Promise<Record<string, unknown>>)),
  todayInBusinessTz: () => '2026-08-19',
}));

vi.mock('../lib/chemicalApplicationReportPdf', () => ({ generateChemicalApplicationReportPdf: mockReportPdf }));

import JobDetail from './JobDetail';

const PRODUCT = {
  id: 'product-1',
  product_name: 'Liquid Carrier Product',
  product_form: 'liquid',
  unit_size: 'Gal',
  inventory_unit: 'Gal',
  rate_unit: 'Gal/ac',
  current_cost: 0,
  tier1_price: 20,
  tier2_price: 18,
  tier3_price: 16,
  is_active: true,
  max_label_rate: null,
  max_label_rate_unit: null,
  rei_hours: null,
  phi_days: null,
  epa_registration: null,
  product_family: null,
};

const CHEMICAL = {
  id: 'jc-1',
  product_id: PRODUCT.id,
  product: { product_name: PRODUCT.product_name },
  quantity: 100,
  unit: 'Gal',
  rate_per_acre: 1,
  rate_unit: 'Gal/ac',
  cost_per_unit_cents: 0,
  price_per_unit_cents: 0,
  diluent_rate: null,
  rei_hours: null,
  phi_days: null,
  warehouse: null,
  vendor: null,
  customer_supplied: true,
  sort_order: 0,
};

const JOB = {
  id: 'job-1',
  job_number: 'J-1001',
  job_date: '2026-08-19',
  customer_id: 'cust-1',
  applicator_id: null,
  status: 'scheduled',
  customer: { farm_name: 'Farm Alpha' },
  vehicle: null,
  quote: null,
  quote_section: null,
  job_fields: [{ id: 'jf-1', field_id: 'field-1', acres_to_treat: 100, sort_order: 0, field: { field_name: 'Field One' } }],
  job_chemicals: [CHEMICAL],
  job_field_shares: [],
  applied_info: null,
};

// The job's field as the payer read answers it: owned by the job's customer, no split in Field Setup.
const FIELD = { id: 'field-1', customer_id: 'cust-1', owner: { farm_name: 'Farm Alpha' }, billing_defaults: [] };

async function mountJob(job: unknown = JOB, fields: unknown[] = [FIELD], programs: unknown[] = [], product: unknown = PRODUCT, records: unknown[] = []) {
  mockFrom.mockImplementation((table: string) => {
    if (table === 'jobs') return chain({ data: job, error: null });
    if (table === 'customers') return chain({ data: [{ id: 'cust-1', farm_name: 'Farm Alpha', assigned_tier: 1, is_active: true }], error: null });
    if (table === 'products' || table === 'products_crew') return chain({ data: [product], error: null });
    if (table === 'fields') return chain({ data: fields, error: null });
    if (table === 'app_settings') {
      const settings = chain({ data: [], error: null });
      settings.eq = (_column: string, key: string) => (key === 'crop_programs'
        ? chain({ data: { setting_value: JSON.stringify(programs) }, error: null }) : settings);
      return settings;
    }
    if (table === 'blend_recipes') return chain({ data: [{ id: 'recipe-1', name: 'Spring Mix', is_active: true }], error: null });
    if (table === 'application_records') return chain({ data: records, error: null });
    if (table === 'unit_conversions') return chain({ data: [{ id: 'gal', unit: 'Gal', factor_oz: 128, unit_type: 'liquid' }], error: null });
    return chain({ data: [], error: null });
  });
  // Save can appear enabled before the mocked label-policy and sourcing reads finish.
  await act(async () => {
    render(
      <MemoryRouter initialEntries={['/jobs/job-1?tab=chemicals']}>
        <Routes><Route path="/jobs/:id" element={<JobDetail />} /></Routes>
      </MemoryRouter>,
    );
  });
}

async function clickSave() {
  const button = screen.getByRole('button', { name: 'Save Changes' });
  expect(button).toBeEnabled();
  await act(async () => { fireEvent.click(button); });
}

async function saveJob() {
  await clickSave();
  const saves = mockRpc.mock.calls.filter(([name]) => name === 'save_job');
  expect(saves).toHaveLength(1);
  return saves[0][1] as {
    p_chemicals: Array<Record<string, unknown>>;
    p_job_payload: Record<string, unknown>;
  };
}

describe('JobDetail office job sourcing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sourceReadiness.chemicalSources = { available: true, sourcesByChemicalId: { 'jc-1': 'vendor-1' } };
    sourceReadiness.stockPath = { available: true, path: 'batch' };
    sourceReadiness.vendorNamesAvailable = true;
    mockRpc.mockImplementation(async (name: string) => ({
      data: name === 'save_job' ? { success: true, job_id: 'job-1', is_new: false } : null,
      error: null,
    }));
  });

  it.each([
    ['batch', 0, 10, /sets no bill: each farm is billed its own Firm quote or price level/],
    ['batch', 500, 10, /It is an estimate: each farm is billed its own Firm quote or price level/],
    ['batch', 500, null, /cannot be invoiced until an admin sets this product's cost/],
    ['at_completion', 0, 10, /sets no bill: each farm is billed its own Firm quote or price level/],
    ['at_completion', 500, 10, /It is an estimate: each farm is billed its own Firm quote or price level/],
    [null, 0, 10, /sets no bill: each farm is billed its own Firm quote or price level/],
  ])('MONEY: a %s job priced at %s cents on a cost of $%s says what billing will do', async (path, price, current_cost, text) => {
    sourceReadiness.chemicalSources = { available: true, sourcesByChemicalId: { 'jc-1': null } };
    sourceReadiness.stockPath = { available: path !== null, path };
    await mountJob({ ...JOB, job_chemicals: [{ ...CHEMICAL, customer_supplied: false, price_per_unit_cents: price }] }, [], [], { ...PRODUCT, current_cost });
    expect(await screen.findByText(text)).toBeInTheDocument();
    if (current_cost !== null) expect(screen.queryByText(/cannot be invoiced/)).not.toBeInTheDocument();
  });

  it('fills a $20/gal catalog price when a vendor line switches to CRX stock and saves 2000 cents', async () => {
    await mountJob();
    fireEvent.change(await screen.findByLabelText('Sourced from'), { target: { value: '' } });

    await waitFor(() => expect(screen.getByDisplayValue('20.00')).toBeTruthy());
    const args = await saveJob();
    expect(args.p_chemicals[0]).toMatchObject({ price_per_unit_cents: 2000, customer_supplied: false, source_vendor_id: null });
  });

  it('keeps a non-zero hand-entered price when switching a vendor line to CRX stock', async () => {
    const handPricedJob = {
      ...JOB,
      job_chemicals: [{ ...CHEMICAL, price_per_unit_cents: 2500 }],
    };
    await mountJob(handPricedJob);
    fireEvent.change(await screen.findByLabelText('Sourced from'), { target: { value: '' } });

    await waitFor(() => expect(screen.getByDisplayValue('25.00')).toBeTruthy());
    const args = await saveJob();
    expect(args.p_chemicals[0].price_per_unit_cents).toBe(2500);
  });

  it('MONEY: a price and a cost that cannot be read stay, and block the save, when the supplier changes', async () => {
    await mountJob({ ...JOB, job_chemicals: [{ ...CHEMICAL, cost_per_unit_cents: 1500, price_per_unit_cents: 2500 }] });
    const source = await screen.findByLabelText('Sourced from');
    fireEvent.change(screen.getByLabelText('Price $/Gal'), { target: { value: '25.005' } });
    fireEvent.change(screen.getByLabelText('Cost $/Gal'), { target: { value: '-' } });
    for (const supplier of ['vendor-customer', '', 'vendor-1']) {
      fireEvent.change(source, { target: { value: supplier } });
      expect(source).toHaveValue(supplier);
      expect(screen.getByLabelText('Price $/Gal')).toHaveValue('25.005');
      expect(screen.getByLabelText('Cost $/Gal')).toHaveValue('-');
      expect(screen.getByText(/^Total Price: unknown/)).toBeTruthy();
      expect(screen.getByText(/^Total Cost: unknown/)).toBeTruthy();
      mockToast.mockClear();
      await clickSave();
      expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/Enter an amount with no more than two decimal places/));
    }
    expect(mockRpc.mock.calls.some(([name]) => name === 'save_job')).toBe(false);
  });

  it('bills a non-Customer vendor normally and shows no vendor-required message', async () => {
    await mountJob();
    const suppliedCheckbox = await screen.findByRole('checkbox', { name: /Customer supplied/i }) as HTMLInputElement;
    // The box turns disabled and unticked only once the line sources finish loading (#3087).
    await waitFor(() => {
      expect(suppliedCheckbox.disabled).toBe(true);
      expect(suppliedCheckbox.checked).toBe(false);
    });
    expect(screen.queryByText('Choose a vendor for this customer-supplied line on a batch job.')).toBeNull();
    const args = await saveJob();
    expect(args.p_chemicals[0]).toMatchObject({ customer_supplied: false, source_vendor_id: 'vendor-1' });
  });

  it('treats a source-less batch line as CRX stock without the old vendor-required message', async () => {
    sourceReadiness.chemicalSources = { available: true, sourcesByChemicalId: { 'jc-1': null } };
    await mountJob({
      ...JOB,
      job_chemicals: [{ ...CHEMICAL, customer_supplied: true, price_per_unit_cents: 2000 }],
    });
    const suppliedCheckbox = await screen.findByRole('checkbox', { name: /Customer supplied/i }) as HTMLInputElement;
    // The box turns disabled and unticked only once the line sources finish loading (#3087).
    await waitFor(() => {
      expect(suppliedCheckbox.disabled).toBe(true);
      expect(suppliedCheckbox.checked).toBe(false);
    });
    expect(screen.queryByText('Choose a vendor for this customer-supplied line on a batch job.')).toBeNull();
    const args = await saveJob();
    expect(args.p_chemicals[0]).toMatchObject({ customer_supplied: false, source_vendor_id: null });
  });

  it('marks a batch save source-aware and sends the supplier on every line', async () => {
    await mountJob();
    const args = await saveJob();
    expect(args.p_job_payload.chemicals_source_aware).toBe(true);
    // The wire form: one line, its saved supplier as a real value (undefined would vanish in JSON).
    const wire = JSON.parse(JSON.stringify(args.p_chemicals)) as Array<Record<string, unknown>>;
    expect(wire).toHaveLength(1);
    expect(wire[0]).toMatchObject({ id: 'jc-1', product_id: CHEMICAL.product_id, source_vendor_id: 'vendor-1' });
  });

  it('sends the ordinary line ID and customer-supplied tick without batch supplier fields', async () => {
    sourceReadiness.stockPath = { available: true, path: 'at_completion' };
    sourceReadiness.chemicalSources = { available: true, sourcesByChemicalId: { 'jc-1': null } };
    await mountJob({ ...JOB, job_chemicals: [{ ...CHEMICAL, customer_supplied: true }] });
    const args = await saveJob();
    expect(Object.prototype.hasOwnProperty.call(args.p_job_payload, 'chemicals_source_aware')).toBe(false);
    expect(args.p_chemicals).toHaveLength(1);
    expect(Object.prototype.hasOwnProperty.call(args.p_chemicals[0], 'source_vendor_id')).toBe(false);
    expect(args.p_chemicals[0]).toMatchObject({ id: 'jc-1', product_id: CHEMICAL.product_id, customer_supplied: true });
  });

  it('locks the legacy Customer supplied tick until the stock path is known, then frees it on an at-completion job (lane A Sol MED)', async () => {
    sourceReadiness.stockPath = { available: false, path: null };
    sourceReadiness.chemicalSources = { available: true, sourcesByChemicalId: { 'jc-1': null } };
    await mountJob();
    const locked = await screen.findByRole('checkbox', { name: /Customer supplied/i }) as HTMLInputElement;
    expect(locked).toBeDisabled();
    cleanup();
    sourceReadiness.stockPath = { available: true, path: 'at_completion' };
    await mountJob();
    const free = await screen.findByRole('checkbox', { name: /Customer supplied/i }) as HTMLInputElement;
    await waitFor(() => expect(free).toBeEnabled());
  });

  async function expectSaveBlocked() {
    await clickSave();
    expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/sourcing details could not be loaded/));
    expect(mockRpc.mock.calls.some(([name]) => name === 'save_job')).toBe(false);
  }

  it('blocks an all-CRX job whose stock path could not be read (lane A R1)', async () => {
    sourceReadiness.stockPath = { available: false, path: null };
    sourceReadiness.chemicalSources = { available: true, sourcesByChemicalId: { 'jc-1': null } };
    await mountJob();
    await expectSaveBlocked();
  });

  it('blocks a batch job when the source read returns a line the job read did not (lane A R2)', async () => {
    sourceReadiness.chemicalSources = { available: true, sourcesByChemicalId: { 'jc-1': 'vendor-1', 'jc-extra': null } };
    await mountJob();
    await expectSaveBlocked();
  });

  it('blocks a batch job when its saved suppliers could not be named (lane A R3)', async () => {
    sourceReadiness.vendorNamesAvailable = false;
    await mountJob();
    await expectSaveBlocked();
  });
});

describe('JobDetail closing a batch job (#4717)', () => {
  it('STOCK: tells the close step while a recipe is loading into the job', async () => {
    vi.clearAllMocks();
    sourceReadiness.stockPath = { available: true, path: 'batch' };
    localStorage.setItem('crx-last-recipe-id', 'recipe-1');
    onTestFinished(() => localStorage.removeItem('crx-last-recipe-id'));
    let answer: (value: unknown) => void = () => {};
    await mountJob();
    const serve = mockFrom.getMockImplementation()!;
    mockFrom.mockImplementation((table: string) => {
      if (table !== 'blend_recipe_items') return serve(table);
      const items = chain({ data: [], error: null });
      const reply = new Promise((resolve) => { answer = resolve; });
      return Object.assign(items, { then: reply.then.bind(reply) });
    });
    expect(await screen.findByText('Close may go ahead')).toBeInTheDocument();
    const useLast = await screen.findByRole('button', { name: /Use Last Recipe/ });
    await waitFor(() => expect(useLast).toBeEnabled());
    fireEvent.click(useLast);
    expect(await screen.findByText('Close waits for products')).toBeInTheDocument();
    await act(async () => { answer({ data: null, error: { message: 'offline' } }); });
    expect(await screen.findByText('Close may go ahead')).toBeInTheDocument();
  });

  it('STOCK: goes from loading straight to unsaved once the recipe is in, so Close stays held', async () => {
    vi.clearAllMocks();
    sourceReadiness.stockPath = { available: true, path: 'batch' };
    localStorage.setItem('crx-last-recipe-id', 'recipe-1');
    onTestFinished(() => localStorage.removeItem('crx-last-recipe-id'));
    let answer: (value: unknown) => void = () => {};
    await mountJob();
    const serve = mockFrom.getMockImplementation()!;
    mockFrom.mockImplementation((table: string) => {
      if (table !== 'blend_recipe_items') return serve(table);
      const reply = new Promise((resolve) => { answer = resolve; });
      return Object.assign(chain({ data: [], error: null }), { then: reply.then.bind(reply) });
    });
    expect(await screen.findByText('Close may go ahead')).toBeInTheDocument();
    const useLast = await screen.findByRole('button', { name: /Use Last Recipe/ });
    await waitFor(() => expect(useLast).toBeEnabled());
    fireEvent.click(useLast);
    expect(await screen.findByText('Close waits for products')).toBeInTheDocument();
    await act(async () => {
      answer({ data: [{ id: 'item-1', recipe_id: 'recipe-1', product_id: 'product-1', product_name: 'Liquid Carrier Product',
        quantity: 5, unit: 'Gal', rate_per_acre: null, sort_order: 0 }], error: null });
    });
    expect(await screen.findByText('Close waits for a save')).toBeInTheDocument();
    expect(screen.queryByText('Close may go ahead')).not.toBeInTheDocument();
  });

  it('STOCK: tells the close step while a crop program is loading into the job', async () => {
    vi.clearAllMocks();
    sourceReadiness.stockPath = { available: true, path: 'batch' };
    const program = { id: 'program-1', name: 'Early Post', crop_type: 'Corn', season: '2026', is_active: true,
      items: [{ product_id: 'discontinued-1', product_name: 'Old Product', rate: 1, rate_unit: 'Gal' }] };
    await mountJob(JOB, [], [program]);
    const serve = mockFrom.getMockImplementation()!;
    // Its product is no longer active, so the page looks it up before anything loads.
    mockFrom.mockImplementation((table: string) => (table === 'products'
      ? Object.assign(chain({ data: [], error: null }), { in: () => new Promise(() => {}) }) : serve(table)));
    expect(await screen.findByText('Close may go ahead')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Load Program' }));
    fireEvent.change(await screen.findByLabelText('Select crop program'), { target: { value: 'program-1' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Load Program' }).at(-1)!);
    expect(await screen.findByText('Close waits for products')).toBeInTheDocument();
  });
});

describe('JobDetail chemical report crop (#3482)', () => {
  const printedCrop = async (status: string, crop: string | null) => {
    vi.clearAllMocks();
    mockRpc.mockImplementation(async (name: string) => ({
      data: name === 'get_job_billed_customers'
        ? [{ customer_id: 'cust-1', farm_name: 'Farm Alpha', account_number: null, is_primary: true }] : null,
      error: null,
    }));
    sourceReadiness.stockPath = { available: true, path: null };
    // The field is in soybeans today.
    await mountJob({ ...JOB, status, job_fields: [{ ...JOB.job_fields[0], crop }] },
      [{ id: 'field-1', field_name: 'Field One', customer_id: 'cust-1', crop_type: 'Soybeans' }]);
    const button = await screen.findByRole('button', { name: /Chem Report/ });
    await act(async () => { fireEvent.click(button); });
    await waitFor(() => expect(mockReportPdf).toHaveBeenCalledTimes(1));
    cleanup();
    return mockReportPdf.mock.calls[0][0].fields[0].crop;
  };

  it('prints only the saved crop on a finished job, and the field\'s crop before it is sprayed', async () => {
    expect(await printedCrop('completed', null)).toBeNull();
    expect(await printedCrop('invoiced', null)).toBeNull();
    expect(await printedCrop('completed', 'Corn')).toBe('Corn');
    expect(await printedCrop('scheduled', null)).toBe('Soybeans');
  });
});

describe('JobDetail chemical report of a job for two farms (Mason, 2027-01-01)', () => {
  const open = async (owners: Array<[string, string]>) => {
    vi.clearAllMocks();
    mockRpc.mockImplementation(async (name: string) => ({
      data: name === 'get_job_billed_customers' ? owners.map(([id, farm_name], at) => ({ customer_id: id, farm_name, account_number: null, is_primary: at === 0 })) : null,
      error: null,
    }));
    sourceReadiness.stockPath = { available: true, path: null };
    const rows = owners.map(([customer_id, farm_name], at) => ({ id: `field-${at + 1}`, field_name: `Field of ${farm_name}`, customer_id, customer: { farm_name, account_number: null }, owner: { farm_name }, billing_defaults: [] }));
    await mountJob({ ...JOB, job_fields: rows.map((f, at) => ({ id: `jf-${at}`, field_id: f.id, acres_to_treat: at === 0 ? 75 : 25, sort_order: at, field: { field_name: f.field_name } })) }, rows);
    const button = await screen.findByRole('button', { name: /Chem Report/ });
    await act(async () => { fireEvent.click(button); });
  };

  it('asks which farm, prints only that one, and prints nothing when the question is closed', async () => {
    await open([['cust-1', 'Farm Alpha'], ['cust-2', 'Farm Beta']]);
    expect(await screen.findByText('Which farm is this report for?')).toBeInTheDocument();
    expect(mockReportPdf).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Close' })); });
    expect(mockReportPdf).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalledWith('stamp_job_printed', expect.anything());

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Chem Report/ })); });
    fireEvent.click(await screen.findByRole('button', { name: 'Farm Beta' }));
    await waitFor(() => expect(mockReportPdf).toHaveBeenCalledTimes(1));
    const part = mockReportPdf.mock.calls[0][0];
    expect(part).toMatchObject({ customers: [{ customer_name: 'Farm Beta' }], total_acres: 25, products: [{ total_applied: 25 }] });
    expect(JSON.stringify(part)).not.toContain('Alpha');

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Chem Report/ })); });
    fireEvent.click(await screen.findByRole('button', { name: /Whole job/ }));
    await waitFor(() => expect(mockReportPdf).toHaveBeenCalledTimes(2));
    expect(mockReportPdf.mock.calls[1][0]).toMatchObject({ customers: [{ customer_name: 'Farm Alpha' }, { customer_name: 'Farm Beta' }], total_acres: 100 });
  });

  it('does not ask on a job of one farm, whoever pays', async () => {
    await open([['cust-1', 'Farm Alpha'], ['cust-1', 'Farm Alpha']]);
    await waitFor(() => expect(mockReportPdf).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('Which farm is this report for?')).not.toBeInTheDocument();
  });
});

describe('JobDetail chemical report date and applicator (#3449)', () => {
  const printedHeader = async (records: unknown[]) => {
    vi.clearAllMocks();
    mockRpc.mockImplementation(async (name: string) => ({
      data: name === 'get_job_billed_customers'
        ? [{ customer_id: 'cust-1', farm_name: 'Farm Alpha', account_number: null, is_primary: true }] : null,
      error: null,
    }));
    sourceReadiness.stockPath = { available: true, path: null };
    await mountJob({ ...JOB, status: 'completed', job_date: '2026-06-25', scheduled_time: '08:00' }, [], [], PRODUCT, records);
    const button = await screen.findByRole('button', { name: /Chem Report/ });
    await act(async () => { fireEvent.click(button); });
    await waitFor(() => expect(mockReportPdf).toHaveBeenCalledTimes(1));
    cleanup();
    const report = buildChemicalApplicationReportData(mockReportPdf.mock.calls[0][0]);
    return [report.application_date, report.scheduled_time, report.applicator_name];
  };
  const FILED = {
    id: 'ar-1', created_at: '2026-06-28T03:30:00Z', sprayed_revision: 1, planned_acres: 40, job_applied_record_id: null,
    application_date: '2026-06-27', application_time: null, applicator_id: null, applicator_name: 'Sam Sprayer',
    application_record_fields: [{ field_id: 'field-1', acres: 40 }],
  };

  it('prints the filed record, marks a missing name, and keeps the plan when nothing is filed', async () => {
    expect(await printedHeader([FILED])).toEqual(['2026-06-27', null, 'Sam Sprayer']);
    expect(await printedHeader([{ ...FILED, sprayed_revision: null, applicator_name: null }])).toEqual(['2026-06-27', null, 'Not recorded']);
    expect(await printedHeader([])).toEqual(['2026-06-25', '08:00', null]);
  });
});
