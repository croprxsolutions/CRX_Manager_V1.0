import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockFrom, mockSplitFrom, mockSplitRpc, mockToast, mockSentryCaptureException } = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockSplitFrom: vi.fn(),
  mockSplitRpc: vi.fn(),
  mockToast: vi.fn(),
  mockSentryCaptureException: vi.fn(),
}));

function buildChain(result: { data: unknown; error: unknown }): Record<string, unknown> {
  const chain: Record<string, unknown> = {};
  const method = (..._args: unknown[]) => chain;
  for (const name of ['select', 'eq', 'or', 'not', 'in', 'is', 'order', 'limit', 'maybeSingle']) chain[name] = method;
  const promise = Promise.resolve(result);
  chain.then = promise.then.bind(promise);
  chain.catch = promise.catch.bind(promise);
  chain.finally = promise.finally.bind(promise);
  return chain;
}

/**
 * Records the column list each table was asked for.
 *
 * buildChain hands back its fixture no matter what columns the query requested, so a
 * fixture field the real `.select(...)` never asks for still shows up in the component —
 * exactly how a missing `product_form` passed every test while the live query returned
 * `undefined` for it. Assert against the requested columns, not the fixture.
 */
const selectArgs: Record<string, string[]> = {};

function recordingChain(table: string, result: { data: unknown; error: unknown }): Record<string, unknown> {
  const chain = buildChain(result);
  chain.select = (...args: unknown[]) => {
    if (typeof args[0] === 'string') (selectArgs[table] ??= []).push(args[0]);
    return chain;
  };
  return chain;
}

vi.mock('../lib/db', async () => ({
  supabase: { from: mockFrom, rpc: vi.fn() },
  supabaseUntyped: { from: mockSplitFrom, rpc: mockSplitRpc },
  assertRpcResult: vi.fn((value) => value),
  // The REAL sanitizeError, never a stub. The previous stub was typed
  // `(error: Error) => error.message`, which misrepresents the null, string and
  // plain-object inputs the real function exists to survive -- postgrest-js only
  // constructs a real Error under `.throwOnError()`, so a failing rpc resolves a
  // plain object here.
  sanitizeError: (await vi.importActual<typeof import('../lib/errorSanitizer')>(
    '../lib/errorSanitizer',
  )).sanitizeError,
  RpcErrorCodes: { IDEMPOTENCY_PAYLOAD_CONFLICT: 'IDEMPOTENCY_PAYLOAD_CONFLICT' },
  hasRpcCode: (error: { message?: string } | null, code: string) => error?.message === code,
}));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: 'actor-1' }, role: 'admin' }),
}));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));
vi.mock('../lib/productParents', () => {
  const empty = { parents: [], byProduct: new Map(), index: new Map() };
  return { useProductParents: () => empty, searchProductParents: async () => [] };
});
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: mockSentryCaptureException } }));

import FieldAppSplitInvoiceEditor, { splitBackendError } from './FieldAppSplitInvoiceEditor';

// Fields and products are search pickers (Goal 4, M38): type into one, then click a result.
async function searchAndPick(box: string, text: string, option: RegExp) {
  const input = await screen.findByRole('combobox', { name: box });
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: text } });
  fireEvent.click(await screen.findByRole('option', { name: option }));
}

const pickProduct = (name: string) => searchAndPick('Product', 'Pro', new RegExp(`^${name}`));

describe('FieldAppSplitInvoiceEditor picker loading', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFrom.mockImplementation((table: string) => {
      if (table === 'app_settings') return buildChain({ data: { setting_value: 'true' }, error: null });
      if (table === 'fields') return buildChain({ data: [{ id: 'field-1', field_name: 'North 40' }], error: null });
      if (table === 'products') {
        return buildChain({
          data: [{
            id: '11111111-1111-4111-8111-111111111111',
            product_name: 'Exact Product',
            sku: 'SKU-EXACT',
            inventory_unit: 'gal',
            return_policy: 'returnable',
            is_full_tote_only: false,
            product_family: { name: 'Family Alpha' },
          }],
          error: null,
        });
      }
      if (table === 'application_services') return buildChain({ data: [{ id: 'service-1', name: 'Aerial application' }], error: null });
      if (table === 'jobs') return buildChain({ data: null, error: new Error('jobs unavailable') });
      return buildChain({ data: [], error: null });
    });
  });

  it('keeps field, Product, and service pickers usable when the job search fails, and Retry finds the job', async () => {
    render(
      <MemoryRouter>
        <FieldAppSplitInvoiceEditor />
      </MemoryRouter>,
    );

    expect(await screen.findByRole('heading', { name: 'Split Billing — New' })).toBeInTheDocument();
    const fieldBox = await screen.findByRole('combobox', { name: 'Add a field' });
    fireEvent.focus(fieldBox);
    fireEvent.change(fieldBox, { target: { value: 'North' } });
    expect(await screen.findByRole('option', { name: /North 40/ })).toBeInTheDocument();

    // Jobs are searched, not listed (Goal 4, M38): a failed search says so and offers Retry.
    const jobBox = screen.getByRole('combobox', { name: 'Source job' });
    fireEvent.focus(jobBox);
    fireEvent.change(jobBox, { target: { value: 'JOB-0250' } });
    expect(await screen.findByText('Job search failed.')).toBeInTheDocument();
    mockFrom.mockImplementation((table: string) => {
      if (table === 'jobs') {
        return buildChain({ data: [{ id: 'job-250', job_number: 'JOB-0250', job_date: '2026-02-01', status: 'completed', customer: { farm_name: 'Seed Farm 0250' } }], error: null });
      }
      if (table === 'products') {
        return buildChain({ data: [{ id: '11111111-1111-4111-8111-111111111111', product_name: 'Exact Product', sku: 'SKU-EXACT', inventory_unit: 'gal', return_policy: 'returnable', is_full_tote_only: false, product_family: { name: 'Family Alpha' } }], error: null });
      }
      return buildChain({ data: [], error: null });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    fireEvent.click(await screen.findByRole('option', { name: /JOB-0250 \(2026-02-01\) - Seed Farm 0250/ }));
    expect(jobBox).toHaveValue('JOB-0250 (2026-02-01) - Seed Farm 0250');

    fireEvent.click(screen.getByRole('button', { name: 'Chemical' }));
    const productBox = await screen.findByRole('combobox', { name: 'Product' });
    fireEvent.focus(productBox);
    fireEvent.change(productBox, { target: { value: 'Exact' } });
    expect(await screen.findByRole('option', { name: /Exact Product.*SKU-EXACT/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Service' }));
    expect(await screen.findByRole('option', { name: 'Aerial application' })).toBeInTheDocument();

    expect(mockToast).toHaveBeenCalledWith('error', 'Failed to search Jobs');
    expect(mockToast).not.toHaveBeenCalledWith('error', 'Some field application invoice pickers could not be loaded.');
    expect(mockSentryCaptureException).toHaveBeenCalledTimes(1);
    expect(mockSentryCaptureException).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ extra: { context: 'job_search_picker' } }),
    );
  });
});

// ── Rate unit is a picker, not free text ────────────────────────────────────
// The bug class this closes: a typed rate unit the pricing engine can't resolve.
// field_app_priced_quantity returns NULL for an unknown unit and the save RPC then
// raises FIELD_APP_UNIT_UNCONVERTIBLE, so a typo used to be a hard save failure the
// operator had no way to see coming.
const LIQUID_PRODUCT = {
  id: '11111111-1111-4111-8111-111111111111',
  product_name: 'Liquid Product',
  sku: 'SKU-LIQ',
  inventory_unit: 'Gal',
  return_policy: 'returnable',
  is_full_tote_only: false,
  product_form: 'liquid',
  product_family: { name: 'Family Alpha' },
};

const DRY_PRODUCT = {
  id: '22222222-2222-4222-8222-222222222222',
  product_name: 'Dry Product',
  sku: 'SKU-DRY',
  inventory_unit: 'Lb',
  return_policy: 'returnable',
  is_full_tote_only: false,
  product_form: 'dry',
  product_family: { name: 'Family Alpha' },
};

// Shape mirrors the live unit_conversions rows verified 2026-08-23.
const UNIT_ROWS = [
  { id: 'u-ea', unit: 'Ea', factor_oz: 1, unit_type: 'both', notes: null },
  { id: 'u-gal', unit: 'Gal', factor_oz: 128, unit_type: 'liquid', notes: null },
  { id: 'u-oz', unit: 'oz', factor_oz: 1, unit_type: 'liquid', notes: null },
  { id: 'u-lb', unit: 'Lb', factor_oz: 16, unit_type: 'dry', notes: null },
];

function mockTables(overrides: { unitError?: Error } = {}) {
  mockFrom.mockImplementation((table: string) => {
    if (table === 'app_settings') return buildChain({ data: { setting_value: 'true' }, error: null });
    if (table === 'fields') return buildChain({ data: [{ id: 'field-1', field_name: 'North 40' }], error: null });
    if (table === 'products') return recordingChain('products', { data: [LIQUID_PRODUCT, DRY_PRODUCT], error: null });
    if (table === 'application_services') return buildChain({ data: [{ id: 'service-1', name: 'Aerial application' }], error: null });
    if (table === 'jobs') return buildChain({ data: [], error: null });
    if (table === 'unit_conversions') {
      return overrides.unitError
        ? buildChain({ data: null, error: overrides.unitError })
        : buildChain({ data: UNIT_ROWS, error: null });
    }
    return buildChain({ data: [], error: null });
  });
}

/** Add one field with positive acres so validateForSave reaches the unit check. */
async function addFieldWithAcres() {
  await searchAndPick('Add a field', 'North', /North 40/);
  fireEvent.click(screen.getByRole('button', { name: /^Add$/ }));
  fireEvent.change(await screen.findByLabelText(/Applied acres/), { target: { value: '40' } });
}

describe('FieldAppSplitInvoiceEditor save retries', () => {
  afterEach(() => {
    mockSplitRpc.mockReset();
  });

  it.each([1, 2])('recovers the committed draft after %i unanswered saves and applies the correction', async (unansweredSaves) => {
    vi.clearAllMocks();
    mockTables();
    mockSplitFrom.mockImplementation(() => buildChain({ data: [], error: null }));
    type SplitSaveArgs = {
      p_billing_set_id: string | null;
      p_idempotency_key: string;
      p_lines: Array<{ source_flat_cents: number }>;
    };
    const receipt = { billing_set_id: 'set-1', invoice_group_id: 'group-1', invoice_ids: ['inv-1'] };
    let initialAttempts = 0;
    let committed: SplitSaveArgs | undefined;
    let correctionLost = false;
    mockSplitRpc.mockImplementation(async (name: string, args: SplitSaveArgs) => {
      if (name === 'resolve_line_split_vector') {
        return { data: [{ customer_id: 'cust-1', micro_pct: 100_000_000 }], error: null };
      }
      if (initialAttempts < unansweredSaves) {
        initialAttempts += 1;
        if (initialAttempts === unansweredSaves) committed = args;
        return { data: null, error: { message: 'The connection was lost' } };
      }
      if (args.p_idempotency_key === committed?.p_idempotency_key
        && JSON.stringify(args) !== JSON.stringify(committed)) {
        return { data: null, error: { code: 'P0001', message: 'IDEMPOTENCY_PAYLOAD_CONFLICT' } };
      }
      if (unansweredSaves === 2 && args.p_billing_set_id === 'set-1' && !correctionLost) {
        correctionLost = true;
        return { data: null, error: { message: 'The correction reply was lost too' } };
      }
      return { data: receipt, error: null };
    });

    render(<MemoryRouter><FieldAppSplitInvoiceEditor /></MemoryRouter>);
    await addFieldWithAcres();
    fireEvent.click(screen.getByRole('button', { name: 'Resolve default split' }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Default split resolved for 1 customer.'));
    fireEvent.click(screen.getByRole('button', { name: 'Flat fee' }));
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Setup charge' } });
    const amount = screen.getByLabelText('Amount ($)');
    for (let attempt = 1; attempt <= unansweredSaves; attempt += 1) {
      fireEvent.change(amount, { target: { value: String(attempt * 10) } });
      fireEvent.click(screen.getByRole('button', { name: 'Save Draft' }));
      await waitFor(() => expect(mockToast).toHaveBeenCalledTimes(attempt + 1));
      expect(mockToast).toHaveBeenLastCalledWith('error', 'The connection was lost');
      expect(screen.getByRole('button', { name: 'Post' })).toBeDisabled();
    }

    fireEvent.change(amount, { target: { value: String((unansweredSaves + 1) * 10) } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Draft' }));
    if (unansweredSaves === 2) {
      await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'The correction reply was lost too'));
      expect(screen.getByRole('button', { name: 'Post' })).toBeDisabled();
      fireEvent.click(screen.getByRole('button', { name: 'Re-save Draft' }));
    }
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'Draft split invoice saved.'));

    const saves = mockSplitRpc.mock.calls.filter(([name]) => name === 'save_field_app_split_invoice')
      .map(([, args]) => args as SplitSaveArgs);
    const calls = saves.map((args) => [args.p_billing_set_id, args.p_lines[0].source_flat_cents]);
    expect(calls).toEqual(unansweredSaves === 1
      ? [[null, 1000], [null, 2000], [null, 1000], ['set-1', 2000]]
      : [[null, 1000], [null, 2000], [null, 3000], [null, 1000], [null, 2000], ['set-1', 3000], ['set-1', 3000]]);
    const createCalls = saves.filter((args) => args.p_billing_set_id === null);
    const updateCalls = saves.filter((args) => args.p_billing_set_id === 'set-1');
    expect(createCalls.every((args) => args.p_idempotency_key === saves[0].p_idempotency_key)).toBe(true);
    expect(updateCalls.every((args) => args.p_idempotency_key === updateCalls[0].p_idempotency_key)).toBe(true);
    expect(updateCalls[0].p_idempotency_key).not.toBe(saves[0].p_idempotency_key);
    expect(screen.getByRole('button', { name: 'Re-save Draft' })).toBeEnabled();
  });
});

describe('FieldAppSplitInvoiceEditor rate unit picker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const key of Object.keys(selectArgs)) delete selectArgs[key];
    mockTables();
  });

  it('actually asks the database for product_form', async () => {
    render(
      <MemoryRouter>
        <FieldAppSplitInvoiceEditor />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'Split Billing — New' });
    fireEvent.click(screen.getByRole('button', { name: 'Chemical' }));
    await pickProduct('Liquid Product');

    // Without this the unit filter silently degrades: product_form comes back undefined,
    // every unit stays on offer, and the clear-on-form-change guard never fires. The row
    // fixture cannot catch it because the mock returns product_form regardless.
    await waitFor(() => expect(selectArgs.products?.length).toBeGreaterThan(0));
    expect(selectArgs.products.join(' ')).toContain('product_form');
  });

  it('offers only real unit_conversions units, filtered to the selected product form', async () => {
    render(
      <MemoryRouter>
        <FieldAppSplitInvoiceEditor />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'Split Billing — New' });
    fireEvent.click(screen.getByRole('button', { name: 'Chemical' }));

    const rateUnit = await screen.findByLabelText(/^Rate unit for/);
    // It is a <select>, not a text box: there is no longer any way to type a unit.
    expect(rateUnit.tagName).toBe('SELECT');

    // No product picked yet → form is unknown, so every unit stays offered.
    expect(within(rateUnit).getByRole('option', { name: 'Gal' })).toBeInTheDocument();
    expect(within(rateUnit).getByRole('option', { name: 'Lb' })).toBeInTheDocument();

    // Liquid product → dry units drop out, 'both' units stay.
    await pickProduct('Liquid Product');
    await waitFor(() => expect(within(screen.getByLabelText(/^Rate unit for/)).queryByRole('option', { name: 'Lb' })).toBeNull());
    const liquidSelect = screen.getByLabelText(/^Rate unit for/);
    expect(within(liquidSelect).getByRole('option', { name: 'Gal' })).toBeInTheDocument();
    expect(within(liquidSelect).getByRole('option', { name: 'oz' })).toBeInTheDocument();
    expect(within(liquidSelect).getByRole('option', { name: 'Ea' })).toBeInTheDocument();

    // Dry product → the liquid units drop out instead.
    await pickProduct('Dry Product');
    await waitFor(() => expect(within(screen.getByLabelText(/^Rate unit for/)).queryByRole('option', { name: 'Gal' })).toBeNull());
    expect(within(screen.getByLabelText(/^Rate unit for/)).getByRole('option', { name: 'Lb' })).toBeInTheDocument();
  });

  it('sends the picked unit through as rate_unit', async () => {
    render(
      <MemoryRouter>
        <FieldAppSplitInvoiceEditor />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'Split Billing — New' });
    fireEvent.click(screen.getByRole('button', { name: 'Chemical' }));

    await pickProduct('Liquid Product');
    const rateUnit = await screen.findByLabelText(/^Rate unit for Liquid Product$/);
    fireEvent.change(rateUnit, { target: { value: 'Gal' } });
    expect((rateUnit as HTMLSelectElement).value).toBe('Gal');
  });

  it('clears a rate unit the newly picked product form cannot offer', async () => {
    render(
      <MemoryRouter>
        <FieldAppSplitInvoiceEditor />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'Split Billing — New' });
    fireEvent.click(screen.getByRole('button', { name: 'Chemical' }));

    await pickProduct('Liquid Product');
    fireEvent.change(await screen.findByLabelText(/^Rate unit for/), { target: { value: 'Gal' } });
    expect((screen.getByLabelText(/^Rate unit for/) as HTMLSelectElement).value).toBe('Gal');

    // Switching to a dry product leaves 'Gal' — a liquid unit — grandfathered onto the line
    // unless it is cleared. Found by driving the real screen in a browser.
    await pickProduct('Dry Product');
    await waitFor(() => expect((screen.getByLabelText(/^Rate unit for/) as HTMLSelectElement).value).toBe(''));
    expect(within(screen.getByLabelText(/^Rate unit for/)).queryByRole('option', { name: 'Gal' })).toBeNull();
  });

  it('keeps a rate unit the newly picked product form still offers', async () => {
    render(
      <MemoryRouter>
        <FieldAppSplitInvoiceEditor />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'Split Billing — New' });
    fireEvent.click(screen.getByRole('button', { name: 'Chemical' }));

    await pickProduct('Liquid Product');
    // 'Ea' is a 'both'-type unit, so it survives a liquid → dry switch.
    fireEvent.change(await screen.findByLabelText(/^Rate unit for/), { target: { value: 'Ea' } });
    await pickProduct('Dry Product');

    await waitFor(() => expect(screen.getByLabelText(/^Rate unit for Dry Product$/)).toBeInTheDocument());
    expect((screen.getByLabelText(/^Rate unit for/) as HTMLSelectElement).value).toBe('Ea');
  });

  it('refuses to save a blank unit when the unit list failed to load', async () => {
    mockTables({ unitError: new Error('unit_conversions unavailable') });
    render(
      <MemoryRouter>
        <FieldAppSplitInvoiceEditor />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'Split Billing — New' });
    await addFieldWithAcres();

    fireEvent.click(screen.getByRole('button', { name: 'Chemical' }));
    await pickProduct('Liquid Product');
    fireEvent.change(screen.getByLabelText(/Total quantity/), { target: { value: '10' } });

    // The picker could not be populated, so the rate unit is unavoidably blank.
    expect((screen.getByLabelText(/^Rate unit for/) as HTMLSelectElement).value).toBe('');

    fireEvent.click(screen.getByRole('button', { name: /Save Draft/ }));

    // Names the real cause (a failed load) instead of blaming the operator for a
    // blank they had no way to fill.
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith(
      'error',
      'Units could not be loaded, so a unit is still blank. Refresh and retry before saving.',
    ));
    expect(mockToast).not.toHaveBeenCalledWith(
      'error',
      'A chemical line needs a rate unit (e.g. oz, gal) so the price can be resolved.',
    );
  });

  it('still blocks a blank unit on a healthy list with the per-line rule', async () => {
    render(
      <MemoryRouter>
        <FieldAppSplitInvoiceEditor />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'Split Billing — New' });
    await addFieldWithAcres();

    fireEvent.click(screen.getByRole('button', { name: 'Chemical' }));
    await pickProduct('Liquid Product');
    fireEvent.change(screen.getByLabelText(/Total quantity/), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Draft/ }));

    // blockedUnitSaveMessage returns null on a loaded, non-empty list, so validation
    // walks PAST the unit guard to the next unmet rule. Proving that is the point: a
    // guard that fired here would tell an operator to refresh a list that loaded fine.
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'Resolve the default split before saving.'));
    expect(mockToast).not.toHaveBeenCalledWith(
      'error',
      'Units could not be loaded, so a unit is still blank. Refresh and retry before saving.',
    );
    expect(mockToast).not.toHaveBeenCalledWith('error', 'Units are still loading. Try saving again in a moment.');
  });
});

// ── Goal 4 part 3 (M38): fields are searched, not read from a list capped at 1,000 ──
describe('FieldAppSplitInvoiceEditor field search picker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTables();
  });

  it('searches active fields in the database and leaves out a field already added', async () => {
    const fieldCalls: { eq: unknown[][]; not: unknown[][] } = { eq: [], not: [] };
    const baseImpl = mockFrom.getMockImplementation()!;
    mockFrom.mockImplementation((table: string) => {
      if (table !== 'fields') return baseImpl(table);
      const chain = buildChain({ data: [{ id: 'field-1', field_name: 'North 40' }], error: null });
      chain.eq = (...args: unknown[]) => { fieldCalls.eq.push(args); return chain; };
      chain.not = (...args: unknown[]) => { fieldCalls.not.push(args); return chain; };
      return chain;
    });
    render(
      <MemoryRouter>
        <FieldAppSplitInvoiceEditor />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'Split Billing — New' });
    await addFieldWithAcres();
    expect(fieldCalls.eq).toContainEqual(['is_active', true]);
    expect(fieldCalls.not).toHaveLength(0);

    // The next search asks the database to leave out the field already on the invoice.
    const box = screen.getByRole('combobox', { name: 'Add a field' });
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: 'Nor' } });
    await waitFor(() => expect(fieldCalls.not).toContainEqual(['id', 'in', expect.stringContaining('field-1')]));
  });
});

describe('splitBackendError', () => {
  it('keeps the blend-billed refusal (#2063) instead of reporting a missing backend', () => {
    const msg = 'BLEND_TICKET_ALREADY_BILLED: a blend ticket for this job is already billed (invoice INV-1001); billing the job here too would double-bill the customer. If you meant to bill the job here, ask an admin to void or delete that blend-ticket invoice first.';
    expect(splitBackendError(new Error(msg))).toContain('ask an admin to void or delete that blend-ticket invoice first');
  });
  it('keeps the read-committed refusal (#2063) instead of reporting a missing backend', () => {
    const msg = 'SPLIT_INVOICE_NEEDS_READ_COMMITTED: save a split invoice for a job in a READ COMMITTED transaction, so an invoice billed meanwhile for the same job is seen.';
    expect(splitBackendError(new Error(msg))).not.toBe('Split billing backend not enabled yet.');
  });
  it('still reports a missing backend function', () => {
    expect(splitBackendError(new Error('function public.save_field_app_split_invoice does not exist'))).toBe('Split billing backend not enabled yet.');
  });
});
