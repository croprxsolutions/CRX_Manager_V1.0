/**
 * JobDetail — cross-record binding regressions.
 *
 * These cover defects that the ticket/route-id guard in JobDetail.staleLoad.test.tsx
 * does NOT reach, because each one lives outside the load path that guard protects:
 *
 *   1. fetchJob installed the record onto the form and only THEN awaited two more reads, so
 *      a route change inside that window left one job's customer, date, notes and fields on
 *      the blank /jobs/new form — and saving INSERTED a new job carrying them.
 *   2. performSave's LICENSE_EXPIRED catch raised the administrative override prompt with no
 *      staleness check, so a rejection landing after the operator moved on offered "Assign
 *      Anyway" over a different job.
 *   3. routeEpochRef was bumped only when the route COMMITTED to another job, never on
 *      unmount, so work still in flight after leaving the page entirely believed it was
 *      still on its job and could navigate the operator back.
 *   4. handleStart alone among the four job-action handlers carried no staleness gate, so
 *      starting a job and moving on announced the start over another job and refetched the
 *      started job's server state over that job's form.
 *
 * The mock keeps the REAL hasRpcCode/RpcErrorCodes from ../lib/db. Stubbing those would
 * delete the very error path test 2 exists to exercise.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

const mockProfile = vi.hoisted(() => ({ value: { id: 'user-1', role: 'admin', full_name: 'Test Admin', denied_pages: [] as string[] } }));
const {
  mockFrom,
  mockRpc,
  mockToast,
  mockNavigate,
  mockLoadVehicleCarrierDefault,
  mockLoadActiveJobSourceVendors,
  mockLoadFieldVendorNames,
  mockLoadJobVendorDisplayData,
  mockLoadJobChemicalSources,
  mockLoadJobStockPath,
  mockLoadNewJobStockPath,
  mockLoadApplicationServiceBilling,
  jobBillingReadiness,
} = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  mockToast: vi.fn(),
  mockNavigate: vi.fn(),
  mockLoadVehicleCarrierDefault: vi.fn(),
  mockLoadActiveJobSourceVendors: vi.fn(),
  mockLoadFieldVendorNames: vi.fn(),
  mockLoadJobVendorDisplayData: vi.fn(),
  mockLoadJobChemicalSources: vi.fn(),
  mockLoadJobStockPath: vi.fn(),
  mockLoadNewJobStockPath: vi.fn(),
  mockLoadApplicationServiceBilling: vi.fn(),
  jobBillingReadiness: { ready: false },
}));

const CHAIN_METHODS = ['select', 'insert', 'update', 'upsert', 'delete', 'eq', 'neq',
  'gt', 'gte', 'lt', 'lte', 'like', 'ilike', 'is', 'in', 'contains',
  'containedBy', 'range', 'filter', 'not', 'or', 'and', 'match',
  'order', 'limit', 'offset', 'single', 'maybeSingle', 'csv',
  'rollback', 'returns', 'textSearch', 'overlaps', 'abortSignal'];

function chainShell(): Record<string, unknown> {
  const self: Record<string, unknown> = {};
  const method = (..._args: unknown[]) => self;
  for (const m of CHAIN_METHODS) self[m] = method;
  return self;
}

function buildChain(result: { data: unknown; error: unknown }): Record<string, unknown> {
  const self = chainShell();
  const promise = Promise.resolve(result);
  self.then = promise.then.bind(promise);
  self.catch = promise.catch.bind(promise);
  self.finally = promise.finally.bind(promise);
  return self;
}

/** Answers only once `gate` resolves; resolution is lazy so the query can be issued early. */
function buildGatedChain(
  result: { data: unknown; error: unknown },
  gate: Promise<void>,
): Record<string, unknown> {
  const self = chainShell();
  const settle = () => gate.then(() => result);
  self.then = (onF: unknown, onR: unknown) => settle().then(onF as never, onR as never);
  self.catch = (onR: unknown) => settle().catch(onR as never);
  self.finally = (onF: unknown) => settle().finally(onF as never);
  return self;
}

// The page reads the job's edit version before Save (save_job checks it); these tests are about other things.
vi.mock('../lib/jobStaleEdit', async (orig) => ({
  ...(await (orig() as Promise<Record<string, unknown>>)),
  readJobEditVersion: async () => ({ core: 'v', dispatches: [], rev: 'r' }),
}));
vi.mock('../lib/vehicleCarrierDefaults', async (orig) => ({
  ...(await (orig() as Promise<Record<string, unknown>>)),
  VEHICLE_CARRIER_DEFAULT_DB_READY: true,
  loadVehicleCarrierDefault: mockLoadVehicleCarrierDefault,
}));
vi.mock('../lib/jobSourcedFrom', async (orig) => ({
  ...(await (orig() as Promise<Record<string, unknown>>)),
  FIELD_SOURCED_FROM_DB_READY: true,
  loadActiveJobSourceVendors: mockLoadActiveJobSourceVendors,
  loadFieldVendorNames: mockLoadFieldVendorNames,
  loadJobVendorDisplayData: mockLoadJobVendorDisplayData,
  loadJobChemicalSources: mockLoadJobChemicalSources,
  loadJobStockPath: mockLoadJobStockPath,
  loadNewJobStockPath: mockLoadNewJobStockPath,
}));
vi.mock('../lib/jobServiceBillingSummary', async (orig) => ({
  ...(await (orig() as Promise<Record<string, unknown>>)),
  get APPLICATION_SERVICE_BILLING_DB_READY() { return jobBillingReadiness.ready; },
  loadApplicationServiceBilling: mockLoadApplicationServiceBilling,
}));
vi.mock('../lib/db', async (orig) => {
  const actual = await (orig() as Promise<Record<string, unknown>>);
  return {
    ...actual,
    supabase: { from: mockFrom, rpc: mockRpc, storage: { from: vi.fn() } },
    supabaseUntyped: { from: mockFrom },
    checkMutationResult: vi.fn(),
    assertRpcResult: vi.fn((d) => d),
    sanitizeError: vi.fn((e: unknown) => (e as Error)?.message || 'Error'),
  };
});
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: mockProfile.value, role: mockProfile.value.role }),
}));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return { ...actual, useNavigate: () => mockNavigate };
});
vi.mock('../hooks/useIdempotencyKey', () => ({
  useIdempotencyKey: () => ({ getKey: () => 'test-idem-key', resetKey: vi.fn(), getKeyFor: () => 'test-idem-key', resetKeyFor: vi.fn() }),
}));
vi.mock('../hooks/usePageMeta', () => ({ usePageMeta: () => {} }));
vi.mock('../hooks/useUnsavedChanges', () => ({
  useUnsavedChanges: () => ({ state: 'unblocked', reset: vi.fn(), proceed: vi.fn() }),
}));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn(), addBreadcrumb: vi.fn() } }));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));
vi.mock('../lib/criticalAction', () => ({
  runCriticalAction: async ({ action, setLoading }: {
    action: () => Promise<void>; setLoading?: (v: boolean) => void;
  }) => { setLoading?.(true); try { await action(); } finally { setLoading?.(false); } },
}));
vi.mock('../lib/dateUtils', async (orig) => {
  const actual = await (orig() as Promise<Record<string, unknown>>);
  return { ...actual, todayInBusinessTz: () => '2026-08-19' };
});

import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import JobDetail from './JobDetail';

function applicationServicePicker(): HTMLSelectElement {
  const label = screen.getByText('Application Service');
  const picker = label.parentElement?.querySelector('select');
  if (!picker) throw new Error('Application Service picker did not render');
  return picker;
}

function makeJob(overrides: Record<string, unknown>) {
  return {
    id: 'job-x',
    job_number: 'J-UNSET',
    job_date: '2026-08-19',
    customer_id: 'cust-1',
    applicator_id: null,
    status: 'scheduled',
    customer: { farm_name: 'Farm Alpha' },
    vehicle: null,
    quote: null,
    quote_section: null,
    job_fields: [],
    job_chemicals: [],
    job_field_shares: [],
    applied_info: null,
    ...overrides,
  };
}

/** Job A carries a field whose split is saved, so its saves need no payer read. */
const JOB_A = makeJob({
  id: 'job-a',
  job_number: 'J-AAAA-1001',
  job_date: '2026-03-01',
  notes: 'A notes',
  job_fields: [{
    field_id: 'field-1',
    field: { field_name: 'North 40' },
    acres_to_treat: 10,
    planted_acres: 10,
    crop: 'corn',
    strip: '',
    pests: '',
    sort_order: 0,
  }],
  job_field_shares: [{ field_id: 'field-1', customer_id: 'cust-1', split_pct: 100, is_primary: true }],
});
const JOB_B = makeJob({ id: 'job-b', job_number: 'J-BBBB-2002', job_date: '2026-07-15', notes: 'B notes' });

const LICENSE_EXPIRED_ERROR = {
  code: 'P0001',
  message: 'LICENSE_EXPIRED: applicator license expired 2020-01-01',
  details: null,
  hint: null,
};

/** Routes include a non-JobDetail page so a test can UNMOUNT the page, not just re-route it. */
function mountAt(path: string) {
  const router = createMemoryRouter(
    [
      { path: '/jobs/:id', element: <JobDetail /> },
      { path: '/other', element: <div>Somewhere else entirely</div> },
    ],
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

function deferred() {
  let release: () => void = () => {};
  const promise = new Promise<void>((resolve) => { release = () => resolve(); });
  return { promise, release };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockProfile.value = { id: 'user-1', role: 'admin', full_name: 'Test Admin', denied_pages: [] };
  mockRpc.mockResolvedValue({ data: null, error: null });
  mockLoadActiveJobSourceVendors.mockResolvedValue({ available: true, vendors: [] });
  mockLoadFieldVendorNames.mockResolvedValue({ available: true, vendors: [] });
  mockLoadJobVendorDisplayData.mockResolvedValue({
    available: true,
    sourceVendorIds: [],
    sourceVendors: [],
    outsideVendorId: null,
    outsideCompanyName: null,
  });
  mockLoadJobChemicalSources.mockResolvedValue({ available: true, sourcesByChemicalId: {} });
  mockLoadJobStockPath.mockResolvedValue({ available: true, path: 'at_completion' });
  mockLoadNewJobStockPath.mockResolvedValue({ available: true, path: 'at_completion' });
  mockLoadApplicationServiceBilling.mockResolvedValue({ available: false, billing: null });
  jobBillingReadiness.ready = false;
});

describe('JobDetail cross-record binding', () => {
  it('does not strand job A\'s values on the blank /jobs/new form', async () => {
    // The `jobs` read answers immediately, so the OLD ordering had already installed job A
    // onto the form. The follow-up read of who pays for its field is held open, which is the
    // window the operator navigates inside. The new-job branch resets only four pieces of
    // state, so anything installed before this point survives onto the blank form and is
    // INSERTED as a new job on the next save.
    const gatePayers = deferred();
    let payerReads = 0;
    mockFrom.mockImplementation((table: string) => {
      if (table === 'jobs') return buildChain({ data: { ...JOB_A, job_field_shares: [] }, error: null });
      if (table === 'fields') {
        // Only the payer read is held; the page's general list of fields answers at once.
        const query = buildChain({ data: [], error: null });
        query.select = (columns: unknown) => {
          if (!String(columns).includes('billing_defaults')) return query;
          payerReads += 1;
          return buildGatedChain({ data: null, error: { message: 'late failure' } }, gatePayers.promise);
        };
        return query;
      }
      return buildChain({ data: [], error: null });
    });

    const router = mountAt('/jobs/job-a');
    await waitFor(() => expect(payerReads).toBe(1));

    // Navigate to a brand-new job while that second read is still outstanding.
    await act(async () => { await router.navigate('/jobs/new'); });
    await act(async () => { gatePayers.release(); await gatePayers.promise; });

    // The blank form must carry TODAY's date, not job A's.
    await waitFor(() => {
      const jobDate = screen.getByLabelText(/Job Date/) as HTMLInputElement;
      expect(jobDate.value).toBe('2026-08-19');
    });
    expect((screen.getByLabelText(/Job Date/) as HTMLInputElement).value).not.toBe('2026-03-01');
    expect(screen.queryByDisplayValue('A notes')).toBeNull();
    // Nor job A's field, its payer, or its failed read.
    expect(screen.queryByText('Customer Shares')).toBeNull();
    expect(screen.queryByText(/couldn't load the billing split/)).toBeNull();
  });

  it('reads a new job stock path once and ignores its reply after leaving the route', async () => {
    let resolveStockPath: (read: { available: boolean; path: 'batch' | 'at_completion' | null }) => void = () => {};
    const stockPathReply = new Promise<{ available: boolean; path: 'batch' | 'at_completion' | null }>((resolve) => {
      resolveStockPath = resolve;
    });
    mockLoadNewJobStockPath.mockReturnValue(stockPathReply);
    mockFrom.mockImplementation((table: string) => (table === 'jobs'
      ? buildChain({ data: JOB_A, error: null })
      : buildChain({ data: [], error: null })));

    const router = mountAt('/jobs/new');
    await waitFor(() => expect(mockLoadNewJobStockPath).toHaveBeenCalledTimes(1));
    await act(async () => { await router.navigate('/jobs/job-a'); });
    await screen.findByRole('heading', { name: 'J-AAAA-1001' });

    await act(async () => {
      resolveStockPath({ available: true, path: 'batch' });
      await stockPathReply;
    });

    expect(mockLoadNewJobStockPath).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText('Sourced from')).toBeNull();
  });

  it('uses saved job billing terms and one archived-vendor lookup when the service has since changed', async () => {
    jobBillingReadiness.ready = true;
    mockRpc.mockImplementation((fn: string) => Promise.resolve(fn === 'get_admin_cost_fields'
      ? { data: {}, error: null }
      : { data: null, error: null }));
    mockLoadApplicationServiceBilling.mockResolvedValue({
      available: true,
      billing: { billsCustomer: false, outsideVendorId: null, outsideCompanyName: null },
    });
    mockLoadJobChemicalSources.mockResolvedValue({
      available: true,
      sourcesByChemicalId: { 'chemical-1': 'vendor-1' },
    });
    mockLoadJobStockPath.mockResolvedValue({ available: true, path: 'batch' });
    mockLoadActiveJobSourceVendors.mockResolvedValue({ available: true, vendors: [] });
    mockLoadFieldVendorNames.mockResolvedValue({
      available: true,
      vendors: [{ id: 'vendor-1', name: 'Old Supplier', archived: true }],
    });
    mockLoadJobVendorDisplayData.mockResolvedValue({
      available: true,
      sourceVendorIds: ['vendor-1'],
      sourceVendors: [{ id: 'vendor-1', name: 'Old Supplier', archived: true }],
      outsideVendorId: 'vendor-1',
      outsideCompanyName: 'Old Supplier (archived)',
    });
    const savedTermsJob = makeJob({
      ...JOB_A,
      application_service_id: 'service-1',
      application_service_bills_customer: true,
      application_service_vendor_id: 'vendor-1',
      job_chemicals: [{
        id: 'chemical-1',
        product_id: 'product-1',
        product: { product_name: 'Job Chemical' },
        quantity: 10,
        unit: 'gal',
        rate_per_acre: 1,
        rate_unit: 'gal/ac',
        cost_per_unit_cents: 0,
        price_per_unit_cents: 100,
        customer_supplied: false,
        sort_order: 0,
      }],
    });
    mockFrom.mockImplementation((table: string) => (table === 'jobs'
      ? buildChain({ data: savedTermsJob, error: null })
      : buildChain({ data: [], error: null })));

    mountAt('/jobs/job-a');

    expect(await screen.findByText('Billed by CRX: Yes')).toBeTruthy();
    expect(screen.getByText('Outside company: Old Supplier (archived)')).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Old Supplier (archived)' })).toBeTruthy();
    expect(mockLoadApplicationServiceBilling).not.toHaveBeenCalled();
    expect(mockLoadJobVendorDisplayData).toHaveBeenCalledTimes(1);
    expect(mockLoadJobVendorDisplayData).toHaveBeenCalledWith({
      sourceVendorIds: ['vendor-1'],
      includeSourceVendors: true,
      outsideVendorId: 'vendor-1',
      includeOutsideVendor: true,
    });
  });

  it('previews a changed service, restores the saved terms when changed back, and hides the summary when cleared', async () => {
    jobBillingReadiness.ready = true;
    mockRpc.mockImplementation((fn: string) => Promise.resolve(fn === 'get_admin_cost_fields'
      ? { data: {}, error: null }
      : { data: null, error: null }));
    mockLoadApplicationServiceBilling.mockImplementation(async (serviceId: string) => ({
      available: true,
      billing: {
        billsCustomer: serviceId === 'service-1',
        outsideVendorId: serviceId === 'service-1' ? 'vendor-1' : 'vendor-2',
        outsideCompanyName: null,
      },
    }));
    mockLoadJobVendorDisplayData.mockImplementation(async (args: { outsideVendorId: string | null }) => ({
      available: true,
      sourceVendorIds: [],
      sourceVendors: [],
      outsideVendorId: args.outsideVendorId,
      outsideCompanyName: args.outsideVendorId === 'vendor-1' ? 'Saved Supplier (archived)' : 'Current Supplier',
    }));
    const savedTermsJob = makeJob({
      ...JOB_A,
      application_service_id: 'service-1',
      application_service_bills_customer: true,
      application_service_vendor_id: 'vendor-1',
    });
    mockFrom.mockImplementation((table: string) => (table === 'jobs'
      ? buildChain({ data: savedTermsJob, error: null })
      : table === 'application_services'
        ? buildChain({ data: [
          { id: 'service-1', name: 'Saved Service', default_rate_per_acre_cents: 100, is_active: true },
          { id: 'service-2', name: 'Current Service', default_rate_per_acre_cents: 200, is_active: true },
        ], error: null })
        : buildChain({ data: [], error: null })));

    mountAt('/jobs/job-a');
    expect(await screen.findByText('Billed by CRX: Yes')).toBeTruthy();
    expect(screen.getByText('Outside company: Saved Supplier (archived)')).toBeTruthy();

    const servicePicker = applicationServicePicker();
    await screen.findByRole('option', { name: /Current Service/ });
    fireEvent.change(servicePicker, { target: { value: 'service-2' } });
    expect(await screen.findByText('Billed by CRX: No')).toBeTruthy();
    expect(screen.getByText('Outside company: Current Supplier')).toBeTruthy();
    expect(mockLoadApplicationServiceBilling).toHaveBeenCalledWith('service-2');

    fireEvent.change(servicePicker, { target: { value: 'service-1' } });
    expect(await screen.findByText('Billed by CRX: Yes')).toBeTruthy();
    expect(screen.getByText('Outside company: Saved Supplier (archived)')).toBeTruthy();

    fireEvent.change(servicePicker, { target: { value: '' } });
    expect(screen.queryByText('Billed by CRX: Yes')).toBeNull();
    expect(screen.queryByText('Billed by CRX: No')).toBeNull();
    expect(screen.queryByText('Outside company: Saved Supplier (archived)')).toBeNull();
  });

  it('shows and clears a current-service read failure on a new job', async () => {
    jobBillingReadiness.ready = true;
    mockRpc.mockImplementation((fn: string) => Promise.resolve(fn === 'get_admin_cost_fields'
      ? { data: {}, error: null }
      : { data: null, error: null }));
    mockLoadApplicationServiceBilling.mockResolvedValue({ available: false, billing: null });
    mockFrom.mockImplementation((table: string) => (table === 'application_services'
      ? buildChain({ data: [{ id: 'service-1', name: 'Service One', default_rate_per_acre_cents: 100, is_active: true }], error: null })
      : buildChain({ data: [], error: null })));

    mountAt('/jobs/new');
    await screen.findByText('Application Service');
    const servicePicker = applicationServicePicker();
    await screen.findByRole('option', { name: /Service One/ });
    fireEvent.change(servicePicker, { target: { value: 'service-1' } });
    expect(await screen.findByText('Could not load application service billing details.')).toBeTruthy();

    fireEvent.change(servicePicker, { target: { value: '' } });
    expect(screen.queryByText('Could not load application service billing details.')).toBeNull();
  });

  it('does not show a billing error or read saved terms for a job without an application service', async () => {
    jobBillingReadiness.ready = true;
    const selectedColumns: string[] = [];
    const jobWithoutService = makeJob({ ...JOB_A, application_service_id: null });
    mockFrom.mockImplementation((table: string) => {
      if (table !== 'jobs') return buildChain({ data: [], error: null });
      const query = buildChain({ data: jobWithoutService, error: null });
      query.select = (columns: unknown) => { selectedColumns.push(String(columns)); return query; };
      return query;
    });

    mountAt('/jobs/job-a');
    await screen.findByRole('heading', { name: 'J-AAAA-1001' });
    expect(screen.queryByText('Could not load application service billing details.')).toBeNull();
    expect(selectedColumns.some((columns) => columns.includes('application_service_bills_customer'))).toBe(false);
  });

  it('does not let a previous job service read replace the next job saved snapshot', async () => {
    jobBillingReadiness.ready = true;
    mockRpc.mockImplementation((fn: string) => Promise.resolve(fn === 'get_admin_cost_fields'
      ? { data: {}, error: null }
      : { data: null, error: null }));
    let resolveServiceTwo: (read: { available: boolean; billing: { billsCustomer: boolean; outsideVendorId: string | null; outsideCompanyName: null } | null }) => void = () => {};
    const serviceTwoRead = new Promise<{ available: boolean; billing: { billsCustomer: boolean; outsideVendorId: string | null; outsideCompanyName: null } | null }>((resolve) => {
      resolveServiceTwo = resolve;
    });
    mockLoadApplicationServiceBilling.mockImplementation((serviceId: string) => (
      serviceId === 'service-2'
        ? serviceTwoRead
        : Promise.resolve({ available: false, billing: null })
    ));
    mockLoadJobVendorDisplayData.mockImplementation(async (args: { outsideVendorId: string | null }) => ({
      available: true,
      sourceVendorIds: [],
      sourceVendors: [],
      outsideVendorId: args.outsideVendorId,
      outsideCompanyName: args.outsideVendorId === 'saved-b' ? 'Saved B Supplier' : 'Other Supplier',
    }));
    const jobA = makeJob({
      ...JOB_A,
      application_service_id: 'service-1',
      application_service_bills_customer: true,
      application_service_vendor_id: 'saved-a',
    });
    const jobB = makeJob({
      ...JOB_B,
      application_service_id: 'service-2',
      application_service_bills_customer: true,
      application_service_vendor_id: 'saved-b',
    });
    let jobsReadCount = 0;
    mockFrom.mockImplementation((table: string) => {
      if (table === 'jobs') {
        jobsReadCount += 1;
        return buildChain({ data: jobsReadCount <= 2 ? jobA : jobB, error: null });
      }
      if (table === 'application_services') {
        return buildChain({ data: [
          { id: 'service-1', name: 'Saved Service', default_rate_per_acre_cents: 100, is_active: true },
          { id: 'service-2', name: 'Current Service', default_rate_per_acre_cents: 200, is_active: true },
        ], error: null });
      }
      return buildChain({ data: [], error: null });
    });

    const router = mountAt('/jobs/job-a');
    await screen.findByRole('heading', { name: 'J-AAAA-1001' });
    const servicePicker = applicationServicePicker();
    await screen.findByRole('option', { name: /Current Service/ });
    fireEvent.change(servicePicker, { target: { value: 'service-2' } });
    await waitFor(() => expect(mockLoadApplicationServiceBilling).toHaveBeenCalledWith('service-2'));

    await act(async () => { await router.navigate('/jobs/job-b'); });
    await screen.findByRole('heading', { name: 'J-BBBB-2002' });
    expect(await screen.findByText('Outside company: Saved B Supplier')).toBeTruthy();
    expect(screen.getByText('Billed by CRX: Yes')).toBeTruthy();

    await act(async () => {
      resolveServiceTwo({
        available: true,
        billing: { billsCustomer: false, outsideVendorId: 'late-current', outsideCompanyName: null },
      });
      await serviceTwoRead;
    });
    expect(screen.getByText('Outside company: Saved B Supplier')).toBeTruthy();
    expect(screen.getByText('Billed by CRX: Yes')).toBeTruthy();
  });

  it('keeps the saved snapshot after a post-save reload if the current-service read finishes late', async () => {
    jobBillingReadiness.ready = true;
    mockRpc.mockImplementation((fn: string) => Promise.resolve(fn === 'get_admin_cost_fields'
      ? { data: {}, error: null }
      : fn === 'save_job'
        ? { data: { job_id: 'job-a' }, error: null }
        : { data: null, error: null }));
    let resolveServiceTwo: (read: { available: boolean; billing: { billsCustomer: boolean; outsideVendorId: string | null; outsideCompanyName: null } | null }) => void = () => {};
    const serviceTwoRead = new Promise<{ available: boolean; billing: { billsCustomer: boolean; outsideVendorId: string | null; outsideCompanyName: null } | null }>((resolve) => {
      resolveServiceTwo = resolve;
    });
    mockLoadApplicationServiceBilling.mockImplementation((serviceId: string) => (
      serviceId === 'service-2'
        ? serviceTwoRead
        : Promise.resolve({ available: false, billing: null })
    ));
    mockLoadJobVendorDisplayData.mockImplementation(async (args: { outsideVendorId: string | null }) => ({
      available: true,
      sourceVendorIds: [],
      sourceVendors: [],
      outsideVendorId: args.outsideVendorId,
      outsideCompanyName: args.outsideVendorId === 'saved-service-2' ? 'Saved Service Two' : 'Saved Service One',
    }));
    const originalJob = makeJob({
      ...JOB_A,
      application_service_id: 'service-1',
      application_service_bills_customer: true,
      application_service_vendor_id: 'saved-service-1',
    });
    const savedJob = makeJob({
      ...JOB_A,
      application_service_id: 'service-2',
      application_service_bills_customer: true,
      application_service_vendor_id: 'saved-service-2',
    });
    let jobsReadCount = 0;
    mockFrom.mockImplementation((table: string) => {
      if (table === 'jobs') {
        jobsReadCount += 1;
        return buildChain({ data: jobsReadCount <= 2 ? originalJob : savedJob, error: null });
      }
      if (table === 'application_services') {
        return buildChain({ data: [
          { id: 'service-1', name: 'Saved Service', default_rate_per_acre_cents: 100, is_active: true },
          { id: 'service-2', name: 'Current Service', default_rate_per_acre_cents: 200, is_active: true },
        ], error: null });
      }
      return buildChain({ data: [], error: null });
    });

    mountAt('/jobs/job-a');
    expect(await screen.findByText('Outside company: Saved Service One')).toBeTruthy();
    const servicePicker = applicationServicePicker();
    await screen.findByRole('option', { name: /Current Service/ });
    fireEvent.change(servicePicker, { target: { value: 'service-2' } });
    await waitFor(() => expect(mockLoadApplicationServiceBilling).toHaveBeenCalledWith('service-2'));
    // Save waits for the picked service's rig lookup (Sol early #4).
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save Changes' })).toBeEnabled());

    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('save_job', expect.objectContaining({
      p_job_payload: expect.objectContaining({ application_service_id: 'service-2' }),
    })));
    const saveCall = mockRpc.mock.calls.find(([fn]) => fn === 'save_job')?.[1] as { p_job_payload: Record<string, unknown> };
    expect(saveCall.p_job_payload).not.toHaveProperty('application_service_bills_customer');
    expect(await screen.findByText('Outside company: Saved Service Two')).toBeTruthy();

    await act(async () => {
      resolveServiceTwo({
        available: true,
        billing: { billsCustomer: false, outsideVendorId: 'late-current', outsideCompanyName: null },
      });
      await serviceTwoRead;
    });
    expect(screen.getByText('Billed by CRX: Yes')).toBeTruthy();
    expect(screen.getByText('Outside company: Saved Service Two')).toBeTruthy();
  });

  it('clears the legacy supplied checkbox when a batch line switches from vendor to CRX stock', async () => {
    mockRpc.mockImplementation((fn: string) => Promise.resolve(fn === 'get_admin_cost_fields'
      ? { data: {}, error: null }
      : fn === 'save_job'
        ? { data: { job_id: 'job-a' }, error: null }
        : { data: null, error: null }));
    mockLoadJobChemicalSources.mockResolvedValue({
      available: true,
      sourcesByChemicalId: { 'chemical-1': 'vendor-1' },
    });
    mockLoadJobStockPath.mockResolvedValue({ available: true, path: 'batch' });
    mockLoadActiveJobSourceVendors.mockResolvedValue({
      available: true,
      vendors: [{ id: 'vendor-1', name: 'Spray Partner', archived: false }],
    });
    mockLoadFieldVendorNames.mockResolvedValue({
      available: true,
      vendors: [{ id: 'vendor-1', name: 'Spray Partner', archived: false }],
    });
    const jobWithVendorLine = makeJob({
      ...JOB_A,
      job_chemicals: [{
        id: 'chemical-1',
        product_id: 'product-1',
        product: { product_name: 'Job Chemical' },
        quantity: 10,
        unit: 'gal',
        rate_per_acre: 1,
        rate_unit: 'gal/ac',
        cost_per_unit_cents: 100,
        price_per_unit_cents: 100,
        customer_supplied: true,
        sort_order: 0,
      }],
    });
    mockFrom.mockImplementation((table: string) => (table === 'jobs'
      ? buildChain({ data: jobWithVendorLine, error: null })
      : table === 'products' || table === 'products_crew'
        ? buildChain({ data: [{
          id: 'product-1', product_name: 'Job Chemical', product_form: 'liquid', unit_size: 'gal',
          inventory_unit: 'gal', rate_unit: 'gal/ac', tier1_price: 1, tier2_price: 1, tier3_price: 1,
        }], error: null })
        : buildChain({ data: [], error: null })));

    mountAt('/jobs/job-a');
    await screen.findByRole('heading', { name: 'J-AAAA-1001' });
    const sourcePicker = await screen.findByLabelText('Sourced from');
    const customerSupplied = screen.getByLabelText(/Customer supplied/) as HTMLInputElement;
    await waitFor(() => expect(customerSupplied.checked).toBe(true));

    fireEvent.change(sourcePicker, { target: { value: '' } });
    expect(customerSupplied.checked).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('save_job', expect.anything()));
    expect(mockToast).not.toHaveBeenCalledWith('error', expect.stringContaining('choose a vendor'));
  });

  it('keeps the dry fluid-ounce rate warning and save block on a vendor-sourced batch line', async () => {
    mockRpc.mockImplementation((fn: string) => Promise.resolve(fn === 'get_admin_cost_fields'
      ? { data: {}, error: null }
      : { data: null, error: null }));
    mockLoadJobChemicalSources.mockResolvedValue({
      available: true,
      sourcesByChemicalId: { 'chemical-1': 'vendor-1' },
    });
    mockLoadJobStockPath.mockResolvedValue({ available: true, path: 'batch' });
    mockLoadActiveJobSourceVendors.mockResolvedValue({
      available: true,
      vendors: [{ id: 'vendor-1', name: 'Spray Partner', archived: false }],
    });
    mockLoadFieldVendorNames.mockResolvedValue({
      available: true,
      vendors: [{ id: 'vendor-1', name: 'Spray Partner', archived: false }],
    });
    const dryJob = makeJob({
      ...JOB_A,
      job_chemicals: [{
        id: 'chemical-1',
        product_id: 'product-1',
        product: { product_name: 'Dry Chemical' },
        quantity: 10,
        unit: 'oz',
        rate_per_acre: 1,
        rate_unit: 'fl oz/ac',
        cost_per_unit_cents: 150,
        price_per_unit_cents: 150,
        customer_supplied: true,
        sort_order: 0,
      }],
    });
    mockFrom.mockImplementation((table: string) => (table === 'jobs'
      ? buildChain({ data: dryJob, error: null })
      : table === 'products' || table === 'products_crew'
        ? buildChain({ data: [{
          id: 'product-1', product_name: 'Dry Chemical', product_form: 'dry', unit_size: 'oz',
          inventory_unit: 'oz', rate_unit: 'fl oz/ac', tier1_price: 1.5, tier2_price: 1.5, tier3_price: 1.5,
        }], error: null })
        : buildChain({ data: [], error: null })));

    mountAt('/jobs/job-a');
    const warning = await screen.findByText(/This line cannot be saved/i);
    await waitFor(() => expect(screen.getByLabelText('Sourced from')).toHaveValue('vendor-1'));
    expect(warning.closest('div')?.textContent).toMatch(/fl oz/);
    expect(warning.closest('div')?.textContent).toMatch(/oz/);

    const saveToastStart = mockToast.mock.calls.length;
    const hasUnitBlock = () => mockToast.mock.calls.slice(saveToastStart)
      .some(([, message]) => /fluid ounces \(fl oz\)/i.test(String(message)));
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(mockToast.mock.calls.slice(saveToastStart)
      .some(([, message]) => /fluid ounces \(fl oz\)|Checking the label-rate policy/i.test(String(message)))).toBe(true));
    if (!hasUnitBlock()) fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/fluid ounces \(fl oz\)/i)));
    expect(mockRpc.mock.calls.map(([name]) => name)).not.toContain('save_job');
  });

  it('does not offer the license override on a job the operator has moved on from', async () => {
    // save_job rejects job A with LICENSE_EXPIRED, but only AFTER the operator has opened
    // job B. Confirming that prompt calls performSave(true) from the CURRENT render, so an
    // unguarded prompt saves job B through the administrative override path and writes an
    // override audit against a job nobody overrode.
    const saveGate = deferred();
    let jobsCalls = 0;
    mockFrom.mockImplementation((table: string) => {
      if (table === 'jobs') {
        jobsCalls += 1;
        return jobsCalls === 1
          ? buildChain({ data: JOB_A, error: null })
          : buildChain({ data: JOB_B, error: null });
      }
      return buildChain({ data: [], error: null });
    });
    mockRpc.mockImplementation((fn: string) => (fn === 'save_job'
      ? saveGate.promise.then(() => ({ data: null, error: LICENSE_EXPIRED_ERROR }))
      : Promise.resolve({ data: null, error: null })));

    const router = mountAt('/jobs/job-a');
    await screen.findByRole('heading', { name: 'J-AAAA-1001' });

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Save Changes/ })); });
    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('save_job', expect.anything()));

    // The operator opens job B while job A's save is still in flight.
    await act(async () => { await router.navigate('/jobs/job-b'); });
    await screen.findByRole('heading', { name: 'J-BBBB-2002' });

    // Job A's rejection lands now.
    await act(async () => { saveGate.release(); await saveGate.promise; });

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'J-BBBB-2002' })).toBeTruthy();
    });
    expect(screen.queryByText('Applicator License Expired')).toBeNull();
    expect(screen.queryByRole('button', { name: /Assign Anyway/ })).toBeNull();
  });

  it('lets a sales rep continue past the expired-license warning (#3541)', async () => {
    mockProfile.value = { ...mockProfile.value, role: 'sales_rep' };
    mockFrom.mockImplementation((table: string) => (table === 'jobs' ? buildChain({ data: JOB_A, error: null })
      : buildChain({ data: table === 'profile_public_view' ? [{ id: 'app-1', full_name: 'Pat Example', role: 'applicator', is_active: true }] : [], error: null })));
    mockRpc.mockImplementation((fn: string) => Promise.resolve(fn === 'save_job'
      ? { data: null, error: LICENSE_EXPIRED_ERROR } : { data: null, error: null }));
    mountAt('/jobs/job-a');
    await screen.findByRole('heading', { name: 'J-AAAA-1001' });
    await screen.findAllByRole('option', { name: 'Pat Example (applicator)' });
    fireEvent.change(screen.getByRole('option', { name: 'Select applicator...' }).closest('select')!, { target: { value: 'app-1' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Save Changes/ })); });
    await screen.findByText('Applicator License Expired');
    mockRpc.mockImplementation((fn: string) => Promise.resolve(fn === 'save_job'
      ? { data: { job_id: 'job-a' }, error: null } : { data: null, error: null }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Assign Anyway/ })); });
    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('assign_job_applicator',
      expect.objectContaining({ p_job_id: 'job-a', p_applicator_id: 'app-1', p_license_override: true })));
  });

  it.each([[false], [true]])('still assigns the applicator when the crew/loader change is refused; assign fails: %s (#3541)', async (assignFails) => {
    mockProfile.value = { ...mockProfile.value, role: 'sales_rep' };
    mockFrom.mockImplementation((table: string) => (table === 'jobs' ? buildChain({ data: JOB_A, error: null })
      : buildChain({ data: table === 'profile_public_view' ? [{ id: 'app-1', full_name: 'Pat Example', role: 'applicator', is_active: true }] : [], error: null })));
    mockRpc.mockImplementation((fn: string) => Promise.resolve(fn === 'save_job'
      ? { data: null, error: LICENSE_EXPIRED_ERROR } : { data: null, error: null }));
    mountAt('/jobs/job-a');
    await screen.findByRole('heading', { name: 'J-AAAA-1001' });
    await screen.findAllByRole('option', { name: 'Pat Example (applicator)' });
    fireEvent.change(screen.getByRole('option', { name: 'Select applicator...' }).closest('select')!, { target: { value: 'app-1' } });
    fireEvent.change(screen.getByPlaceholderText('e.g. 15'), { target: { value: '15' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Save Changes/ })); });
    await screen.findByText('Applicator License Expired');
    mockRpc.mockImplementation((fn: string) => Promise.resolve(
      fn === 'save_job' ? { data: { job_id: 'job-a' }, error: null }
        : fn === 'edit_jobs' ? { data: { updated: [], cancelled: [], deleted: [], skipped: [{ id: 'job-a', reason: 'billed' }] }, error: null }
          : fn === 'assign_job_applicator' ? (assignFails ? { data: null, error: { code: 'P0001', message: 'refused' } } : { data: { success: true }, error: null })
            : { data: null, error: null }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Assign Anyway/ })); });
    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('assign_job_applicator',
      expect.objectContaining({ p_job_id: 'job-a', p_applicator_id: 'app-1', p_license_override: true })));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(assignFails
      ? /applicator change failed.*Also, the crew\/loader settings did not save/
      : /Job saved and the applicator was assigned, but the crew\/loader settings did not save/)));
    expect(mockToast).not.toHaveBeenCalledWith('success', 'Job saved');
  });

  it.each([[[], true], [['dispatch'], false], [['reports'], true]])(
    'offers Dispatch Locations to a rep with %j hidden: %s (#3544)', async (denied, offered) => {
      mockProfile.value = { ...mockProfile.value, role: 'sales_rep', denied_pages: denied };
      mockFrom.mockImplementation((table: string) => (table === 'jobs'
        ? buildChain({ data: JOB_A, error: null }) : buildChain({ data: [], error: null })));
      mountAt('/jobs/job-a');
      await screen.findByRole('heading', { name: 'J-AAAA-1001' });
      expect(screen.queryByRole('button', { name: /Dispatch Locations/ }) !== null).toBe(offered);
    });

  it('closes an already-open license override prompt when the operator changes job', async () => {
    // The companion to the test above. There the rejection lands LATE and must not raise the
    // prompt at all; here it lands while the operator is still on job A, so the prompt opens
    // legitimately — and must not then survive onto job B, where "Assign Anyway" would save
    // the wrong record. The catch's staleness gate cannot cover this case: it already ran,
    // correctly, before the operator moved.
    let jobsCalls = 0;
    mockFrom.mockImplementation((table: string) => {
      if (table === 'jobs') {
        jobsCalls += 1;
        return jobsCalls === 1
          ? buildChain({ data: JOB_A, error: null })
          : buildChain({ data: JOB_B, error: null });
      }
      return buildChain({ data: [], error: null });
    });
    mockRpc.mockImplementation((fn: string) => Promise.resolve(fn === 'save_job'
      ? { data: null, error: LICENSE_EXPIRED_ERROR }
      : { data: null, error: null }));

    const router = mountAt('/jobs/job-a');
    await screen.findByRole('heading', { name: 'J-AAAA-1001' });

    // The save fails while the operator is still on job A: the prompt is correct here.
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Save Changes/ })); });
    await screen.findByText('Applicator License Expired');

    // Moving to another job must take the prompt with it.
    await act(async () => { await router.navigate('/jobs/job-b'); });
    await screen.findByRole('heading', { name: 'J-BBBB-2002' });

    expect(screen.queryByText('Applicator License Expired')).toBeNull();
    expect(screen.queryByRole('button', { name: /Assign Anyway/ })).toBeNull();
  });

  it('does not act on a save that lands after the page has been left entirely', async () => {
    // routeEpochRef was bumped only by the layout effect, which does not run when the page
    // unmounts — so after leaving JobDetail the in-flight save still believed it was on its
    // job. Everything the success block does is then done on behalf of a page that is gone:
    // a success toast over an unrelated screen, the dirty flag cleared, and a refetch of the
    // abandoned job. The passive effect's cleanup already covered its own ticket, which is
    // exactly why the ticket was guarded here and the epoch was not.
    const saveGate = deferred();
    mockFrom.mockImplementation((table: string) => (table === 'jobs'
      ? buildChain({ data: JOB_A, error: null })
      : buildChain({ data: [], error: null })));
    mockRpc.mockImplementation((fn: string) => (fn === 'save_job'
      ? saveGate.promise.then(() => ({ data: { job_id: 'job-a' }, error: null }))
      // A real edit_jobs result, so a crew/loader write (if any) succeeds and the late-success guard is what is tested.
      : Promise.resolve(fn === 'edit_jobs'
        ? { data: { updated: ['job-a'], cancelled: [], deleted: [], skipped: [] }, error: null }
        : { data: null, error: null })));

    const router = mountAt('/jobs/job-a');
    await screen.findByRole('heading', { name: 'J-AAAA-1001' });


    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Save Changes/ })); });
    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('save_job', expect.anything()));

    // Leave JobDetail altogether — this UNMOUNTS the page rather than re-routing it.
    await act(async () => { await router.navigate('/other'); });
    await screen.findByText('Somewhere else entirely');

    // The save lands with the page gone.
    await act(async () => { saveGate.release(); await saveGate.promise; });

    // toast('success', ...) is the FIRST statement inside `if (stillOnThisJob())`, so it is
    // the cleanest single witness that the whole block was skipped. A jobs-read count is not
    // usable here: performSave also issues a direct `jobs` UPDATE for the loader fields, so
    // the table is touched again on the success path either way.
    expect(mockToast).not.toHaveBeenCalledWith('success', expect.anything());
    expect(screen.getByText('Somewhere else entirely')).toBeTruthy();
  });

  it('does not announce a job start over the job the operator moved to', async () => {
    // handleStart was the one job-action handler with no staleness gate at all, while its
    // three neighbours (Complete, Cancel, Transfer) each opened with captureRouteEpoch().
    // start_job commits against job A correctly; what must not follow the operator is the
    // "Job started" confirmation over job B, and the refetch behind it that reinstalls job
    // A's server state over the form — discarding whatever the operator had typed on B.
    const startGate = deferred();
    let jobsCalls = 0;
    mockFrom.mockImplementation((table: string) => {
      if (table === 'jobs') {
        jobsCalls += 1;
        return jobsCalls === 1
          ? buildChain({ data: JOB_A, error: null })
          : buildChain({ data: JOB_B, error: null });
      }
      return buildChain({ data: [], error: null });
    });
    mockRpc.mockImplementation((fn: string) => (fn === 'start_job'
      ? startGate.promise.then(() => ({ data: { ok: true }, error: null }))
      : Promise.resolve({ data: null, error: null })));

    const router = mountAt('/jobs/job-a');
    await screen.findByRole('heading', { name: 'J-AAAA-1001' });

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Start Job/ })); });
    // Positive control: if the click were swallowed (e.g. by the unsaved-changes guard on
    // the button) the assertions below would pass without the gate ever being exercised.
    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('start_job', expect.anything()));

    // The operator opens job B while job A's start is still in flight.
    await act(async () => { await router.navigate('/jobs/job-b'); });
    await screen.findByRole('heading', { name: 'J-BBBB-2002' });

    // Job A's start commits now.
    await act(async () => { startGate.release(); await startGate.promise; });

    // toast('success', 'Job started') is the first statement inside `if (stillOnThisJob())`,
    // so it witnesses the whole block. A jobs-read count cannot be used: navigating to job B
    // issues its own jobs read either way.
    await waitFor(() => expect(screen.getByRole('heading', { name: 'J-BBBB-2002' })).toBeTruthy());
    expect(mockToast).not.toHaveBeenCalledWith('success', 'Job started');
  });

  it('does not apply a rig default reply from job A to job B when the rig stays selected', async () => {
    let resolveCarrierDefault: (read: { available: boolean; defaultGpa: number | null }) => void = () => {};
    const carrierDefaultReply = new Promise<{ available: boolean; defaultGpa: number | null }>((resolve) => {
      resolveCarrierDefault = resolve;
    });
    mockLoadVehicleCarrierDefault.mockReturnValue(carrierDefaultReply);

    const jobB = makeJob({
      ...JOB_B,
      vehicle_id: 'rig-b',
      carrier_rate_gpa: null,
    });
    let jobsReadCount = 0;
    mockFrom.mockImplementation((table: string) => {
      if (table === 'jobs') {
        jobsReadCount += 1;
        return buildChain({ data: jobsReadCount === 1 ? JOB_A : jobB, error: null });
      }
      if (table === 'vehicles') {
        return buildChain({ data: [{ id: 'rig-b', vehicle_name: 'Rig B', vehicle_type: 'sprayer', status: 'active' }], error: null });
      }
      return buildChain({ data: [], error: null });
    });

    const router = mountAt('/jobs/job-a');
    await screen.findByRole('heading', { name: 'J-AAAA-1001' });
    const vehiclePicker = screen.getByText('Vehicle').parentElement?.querySelector('select') as HTMLSelectElement;
    await screen.findByRole('option', { name: /Rig B/ });
    fireEvent.change(vehiclePicker, { target: { value: 'rig-b' } });
    await waitFor(() => expect(mockLoadVehicleCarrierDefault).toHaveBeenCalledWith('rig-b'));

    // Job B has the same selected rig, so the effect does not restart when the route changes.
    await act(async () => { await router.navigate('/jobs/job-b'); });
    await screen.findByRole('heading', { name: 'J-BBBB-2002' });
    await waitFor(() => expect(document.querySelector('#job-loader input[type="number"]')).not.toBeNull());
    const carrierRate = document.querySelector('#job-loader input[type="number"]') as HTMLInputElement;
    await waitFor(() => expect(carrierRate.value).toBe(''));

    await act(async () => {
      resolveCarrierDefault({ available: true, defaultGpa: 4 });
      await carrierDefaultReply;
    });

    expect(carrierRate.value).toBe('');
  });

  it('keeps a reopened job carrier rate when the selected rig has a different default', async () => {
    mockLoadVehicleCarrierDefault.mockResolvedValue({ available: true, defaultGpa: 8 });
    mockFrom.mockImplementation((table: string) => (table === 'jobs'
      ? buildChain({ data: makeJob({ ...JOB_A, vehicle_id: 'rig-a', carrier_rate_gpa: 15 }), error: null })
      : table === 'vehicles'
        ? buildChain({ data: [
          { id: 'rig-a', vehicle_name: 'Rig A', vehicle_type: 'sprayer', status: 'active' },
          { id: 'rig-b', vehicle_name: 'Rig B', vehicle_type: 'sprayer', status: 'active' },
        ], error: null })
        : buildChain({ data: [], error: null })));

    mountAt('/jobs/job-a');
    await screen.findByRole('heading', { name: 'J-AAAA-1001' });
    const carrierRate = await screen.findByPlaceholderText('e.g. 15') as HTMLInputElement;
    expect(carrierRate.value).toBe('15');
    expect(screen.getByText("(this job's rate)")).toBeTruthy();

    const vehiclePicker = screen.getByText('Vehicle').parentElement?.querySelector('select') as HTMLSelectElement;
    await screen.findByRole('option', { name: /Rig B/ });
    fireEvent.change(vehiclePicker, { target: { value: 'rig-b' } });
    await waitFor(() => expect(mockLoadVehicleCarrierDefault).toHaveBeenCalledWith('rig-b'));
    await waitFor(() => expect(carrierRate.value).toBe('15'));
    expect(screen.getByText("(this job's rate)")).toBeTruthy();
  });

  it('keeps a carrier rate the user cleared while the rig default was still loading', async () => {
    let resolveCarrierDefault: (read: { available: boolean; defaultGpa: number | null }) => void = () => {};
    const carrierDefaultReply = new Promise<{ available: boolean; defaultGpa: number | null }>((resolve) => {
      resolveCarrierDefault = resolve;
    });
    mockLoadVehicleCarrierDefault.mockReturnValue(carrierDefaultReply);
    mockFrom.mockImplementation((table: string) => {
      if (table === 'jobs') return buildChain({ data: makeJob({ ...JOB_A, carrier_rate_gpa: 9 }), error: null });
      if (table === 'vehicles') {
        return buildChain({ data: [{ id: 'rig-b', vehicle_name: 'Rig B', vehicle_type: 'sprayer', status: 'active' }], error: null });
      }
      return buildChain({ data: [], error: null });
    });

    mountAt('/jobs/job-a');
    await screen.findByRole('heading', { name: 'J-AAAA-1001' });
    await waitFor(() => expect(document.querySelector('#job-loader input[type="number"]')).not.toBeNull());
    const carrierRate = document.querySelector('#job-loader input[type="number"]') as HTMLInputElement;
    const vehiclePicker = screen.getByText('Vehicle').parentElement?.querySelector('select') as HTMLSelectElement;
    await screen.findByRole('option', { name: /Rig B/ });
    fireEvent.change(vehiclePicker, { target: { value: 'rig-b' } });
    await waitFor(() => expect(mockLoadVehicleCarrierDefault).toHaveBeenCalledWith('rig-b'));

    fireEvent.change(carrierRate, { target: { value: '' } });
    expect(carrierRate.value).toBe('');

    await act(async () => {
      resolveCarrierDefault({ available: true, defaultGpa: 4 });
      await carrierDefaultReply;
    });

    expect(carrierRate.value).toBe('');
  });

  it('waits to save a new job with a blank carrier rate until the selected rig default resolves', async () => {
    let resolveCarrierDefault: (read: { available: boolean; defaultGpa: number | null }) => void = () => {};
    const carrierDefaultReply = new Promise<{ available: boolean; defaultGpa: number | null }>((resolve) => {
      resolveCarrierDefault = resolve;
    });
    mockLoadVehicleCarrierDefault.mockReturnValue(carrierDefaultReply);
    mockFrom.mockImplementation((table: string) => (table === 'vehicles'
      ? buildChain({ data: [{ id: 'rig-1', vehicle_name: 'Rig One', vehicle_type: 'sprayer', status: 'active' }], error: null })
      : buildChain({ data: [], error: null })));

    mountAt('/jobs/new');
    await screen.findByRole('option', { name: /Rig One/ });
    const vehiclePicker = screen.getByText('Vehicle').parentElement?.querySelector('select') as HTMLSelectElement;
    fireEvent.change(vehiclePicker, { target: { value: 'rig-1' } });

    await waitFor(() => expect(mockLoadVehicleCarrierDefault).toHaveBeenCalledWith('rig-1'));
    const saveButton = screen.getByRole('button', { name: /Save Job/ });
    const carrierRate = screen.getByPlaceholderText('e.g. 15') as HTMLInputElement;
    expect(carrierRate.value).toBe('');
    expect(saveButton).toBeDisabled();

    await act(async () => {
      resolveCarrierDefault({ available: true, defaultGpa: 15 });
      await carrierDefaultReply;
    });

    await waitFor(() => expect(carrierRate.value).toBe('15'));
    expect(saveButton).toBeEnabled();
  });

  it('waits to save a new job when the rig changes after its rate was auto-filled from the previous rig', async () => {
    let resolveRigTwo: (read: { available: boolean; defaultGpa: number | null }) => void = () => {};
    const rigTwoReply = new Promise<{ available: boolean; defaultGpa: number | null }>((resolve) => {
      resolveRigTwo = resolve;
    });
    mockLoadVehicleCarrierDefault.mockImplementation((vehicleId: string) => (vehicleId === 'rig-1'
      ? Promise.resolve({ available: true, defaultGpa: 15 })
      : rigTwoReply));
    mockFrom.mockImplementation((table: string) => (table === 'vehicles'
      ? buildChain({ data: [
        { id: 'rig-1', vehicle_name: 'Rig One', vehicle_type: 'sprayer', status: 'active' },
        { id: 'rig-2', vehicle_name: 'Rig Two', vehicle_type: 'sprayer', status: 'active' },
      ], error: null })
      : buildChain({ data: [], error: null })));

    mountAt('/jobs/new');
    await screen.findByRole('option', { name: /Rig Two/ });
    const vehiclePicker = screen.getByText('Vehicle').parentElement?.querySelector('select') as HTMLSelectElement;
    const carrierRate = screen.getByPlaceholderText('e.g. 15') as HTMLInputElement;
    const saveButton = screen.getByRole('button', { name: /Save Job/ });
    fireEvent.change(vehiclePicker, { target: { value: 'rig-1' } });
    await waitFor(() => expect(carrierRate.value).toBe('15'));
    expect(saveButton).toBeEnabled();

    fireEvent.change(vehiclePicker, { target: { value: 'rig-2' } });
    await waitFor(() => expect(mockLoadVehicleCarrierDefault).toHaveBeenCalledWith('rig-2'));
    expect(saveButton).toBeDisabled();

    await act(async () => {
      resolveRigTwo({ available: true, defaultGpa: 8 });
      await rigTwoReply;
    });
    await waitFor(() => expect(carrierRate.value).toBe('8'));
    expect(saveButton).toBeEnabled();
  });

  it('uses the sourcing read save blocker when a batch job vendor list fails', async () => {
    mockRpc.mockImplementation((fn: string) => Promise.resolve(fn === 'get_admin_cost_fields'
      ? { data: {}, error: null }
      : { data: null, error: null }));
    mockLoadActiveJobSourceVendors.mockResolvedValue({ available: false, vendors: [] });
    mockLoadJobStockPath.mockResolvedValue({ available: true, path: 'batch' });
    mockLoadJobChemicalSources.mockResolvedValue({
      available: true,
      sourcesByChemicalId: { 'chemical-1': 'vendor-1' },
    });
    const jobWithChemical = makeJob({
      ...JOB_A,
      job_chemicals: [{
        id: 'chemical-1',
        product_id: 'product-1',
        quantity: 0,
        unit: 'gal',
        rate_per_acre: null,
        rate_unit: 'gal/ac',
        cost_per_unit_cents: 0,
        price_per_unit_cents: 0,
        customer_supplied: false,
        sort_order: 0,
      }],
    });
    mockFrom.mockImplementation((table: string) => (table === 'jobs'
      ? buildChain({ data: jobWithChemical, error: null })
      : buildChain({ data: table === 'products' ? [{ id: 'product-1', product_name: 'Product One', inventory_unit: 'gal' }] : [], error: null })));

    mountAt('/jobs/job-a');
    await screen.findByRole('heading', { name: 'J-AAAA-1001' });
    await screen.findByText('Vendor list could not be loaded — reload the job');

    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith(
      'error',
      'The job sourcing details could not be loaded. Nothing was saved. Reload the job before saving again.',
    ));
    expect(mockToast).not.toHaveBeenCalledWith('error', expect.stringContaining('choose a vendor'));
    expect(mockRpc).not.toHaveBeenCalledWith('save_job', expect.anything());
  });
});
