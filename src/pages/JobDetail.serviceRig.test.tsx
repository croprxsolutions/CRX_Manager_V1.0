/**
 * Issue 3230: the job screen and an application service's vehicle ("rig").
 * The database puts the service's vehicle on a job with none, but only when the service is new to the job
 * (20270419180000), so the screen has to say so, and must never mistake a failed look-up for "no vehicle".
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';

type Reply = { available: true; rig: { id: string; vehicle_name: string; vehicle_type: string } | null } | { available: false };

const H = vi.hoisted(() => ({
  profile: { id: 'rep-1', role: 'admin', full_name: 'Invented User', denied_pages: [] as string[] },
  from: vi.fn(),
  rpc: vi.fn(),
  toast: vi.fn(),
  navigate: vi.fn(),
  serviceRig: vi.fn(),
  carrierDefault: vi.fn(),
  billing: vi.fn(),
}));

vi.mock('../lib/db', async (orig) => ({
  ...(await (orig() as Promise<Record<string, unknown>>)),
  supabase: { from: H.from, rpc: H.rpc, storage: { from: vi.fn() } },
  supabaseUntyped: { from: H.from, rpc: H.rpc },
  checkMutationResult: vi.fn(),
  assertRpcResult: vi.fn((d) => d),
}));
vi.mock('../lib/vehicleCarrierDefaults', async (orig) => ({
  ...(await (orig() as Promise<Record<string, unknown>>)),
  loadApplicationServiceRig: H.serviceRig,
  loadVehicleCarrierDefault: H.carrierDefault,
}));
vi.mock('../lib/jobServiceBillingSummary', async (orig) => ({
  ...(await (orig() as Promise<Record<string, unknown>>)),
  loadApplicationServiceBilling: H.billing,
}));
vi.mock('../lib/jobSourcedFrom', async (orig) => ({
  ...(await (orig() as Promise<Record<string, unknown>>)),
  FIELD_SOURCED_FROM_DB_READY: false,
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ profile: H.profile, role: H.profile.role }) }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));
vi.mock('react-router-dom', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('react-router-dom')),
  useNavigate: () => H.navigate,
}));
vi.mock('../hooks/useIdempotencyKey', () => ({
  useIdempotencyKey: () => ({ getKey: () => 'k', resetKey: vi.fn(), getKeyFor: () => 'k', resetKeyFor: vi.fn() }),
}));
vi.mock('../hooks/usePageMeta', () => ({ usePageMeta: () => {} }));
vi.mock('../hooks/useUnsavedChanges', () => ({
  useUnsavedChanges: () => ({ state: 'unblocked', reset: vi.fn(), proceed: vi.fn() }),
}));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn(), addBreadcrumb: vi.fn() } }));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));

import JobDetail from './JobDetail';

const METHODS = ['select', 'insert', 'update', 'delete', 'eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'ilike', 'is', 'in',
  'range', 'filter', 'not', 'or', 'match', 'order', 'limit', 'single', 'maybeSingle', 'returns', 'abortSignal'];
function chain(data: unknown) {
  const self: Record<string, unknown> = {};
  for (const m of METHODS) self[m] = () => self;
  const promise = Promise.resolve({ data, error: null, count: Array.isArray(data) ? data.length : null });
  self.then = promise.then.bind(promise);
  self.catch = promise.catch.bind(promise);
  self.finally = promise.finally.bind(promise);
  return self;
}

const savedJob = (overrides: Record<string, unknown> = {}) => ({
  id: 'job-a', job_number: 'J-1001', job_date: '2026-08-19', customer_id: 'cust-1', applicator_id: null, status: 'scheduled',
  created_by: 'rep-1', vehicle_id: null, application_service_id: null, carrier_rate_gpa: null,
  customer: { farm_name: 'Invented Farm' }, vehicle: null, quote: null, quote_section: null,
  job_fields: [], job_chemicals: [], job_field_shares: [], applied_info: null, ...overrides,
});
let job = savedJob();

const RIG_NAMES: Record<string, string> = { 'rig-1': 'Rig One', 'rig-2': 'Rig Two', 'rig-new': 'Rig New' };
const rig = (id: string | null): Reply => ({ available: true, rig: id ? { id, vehicle_name: RIG_NAMES[id], vehicle_type: 'ground' } : null });
const failed: Reply = { available: false };
function later<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function open(path = '/jobs/new') {
  const router = createMemoryRouter([{ path: '/jobs/:id', element: <JobDetail /> }], { initialEntries: [path] });
  render(<RouterProvider router={router} />);
}
const picker = (label: string) => screen.getByText(label, { selector: 'label' }).parentElement!.querySelector('select')!;
const service = () => picker('Application Service');
const vehicle = () => picker('Vehicle');
const carrierRate = () => screen.getByPlaceholderText('e.g. 15') as HTMLInputElement;
const pick = (select: HTMLElement, value: string) => act(async () => { fireEvent.change(select, { target: { value } }); });
const ready = () => screen.findByRole('option', { name: /High Boy/ });
const save = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Save (Job|Changes)/ })); });
const saves = () => H.rpc.mock.calls.filter(([name]) => name === 'save_job').map(([, args]) => args.p_job_payload);
const WILL_FILL = /^Saving will put Rig One on this job/;
const CHECKING = /^Checking which vehicle goes with this service\. If you save now/;
const LOOKUP_FAILED = /^Couldn't check which vehicle goes with this service/;

beforeEach(() => {
  vi.clearAllMocks();
  H.profile.role = 'admin';
  H.profile.id = 'rep-1';
  job = savedJob();
  H.serviceRig.mockImplementation(async (id: string) => rig(id === 'svc-1' ? 'rig-1' : 'rig-2'));
  H.carrierDefault.mockResolvedValue({ available: true, defaultGpa: 15 });
  H.billing.mockResolvedValue({ available: false, billing: null });
  H.rpc.mockImplementation(async (name: string) => ({
    data: name === 'save_job' ? { job_id: 'job-a' }
      : name === 'job_edit_version' ? { rev: '1', core: 'v1', dispatches: [] }
        : name === 'next_job_number' ? 'J-NEW' : null,
    error: null,
  }));
  H.from.mockImplementation((table: string) => chain(
    table === 'jobs' ? job
      : table === 'customers' ? [
        { id: 'cust-1', farm_name: 'Invented Farm', default_application_service_id: null },
        { id: 'cust-2', farm_name: 'Invented Farm Two', default_application_service_id: 'svc-1', default_application_service: { is_active: true } },
        { id: 'cust-3', farm_name: 'Invented Farm Three', default_application_service_id: 'svc-1', default_application_service: { is_active: true } },
        { id: 'cust-4', farm_name: 'Invented Farm Four', default_application_service_id: 'svc-off', default_application_service: { is_active: false } },
      ]
        : table === 'vehicles' ? [
          { id: 'rig-1', vehicle_name: 'Rig One', vehicle_type: 'ground', status: 'active' },
          { id: 'rig-2', vehicle_name: 'Rig Two', vehicle_type: 'ground', status: 'active' },
        ]
          : table === 'application_services' ? [
            { id: 'svc-1', name: 'Ground Spray', default_rate_per_acre_cents: 700, is_active: true },
            { id: 'svc-2', name: 'High Boy', default_rate_per_acre_cents: 900, is_active: true },
          ] : []));
});

describe("a failed look-up of the service's vehicle", () => {
  it('shows an error, never acts as "no vehicle", and fills the vehicle once Try again works', async () => {
    H.serviceRig.mockResolvedValueOnce(failed);
    open();
    await ready();
    await pick(service(), 'svc-1');

    expect(await screen.findByText(LOOKUP_FAILED)).toBeInTheDocument();
    expect(vehicle().value).toBe('');
    // A note, not a block.
    expect(screen.getByRole('button', { name: /^Save Job/ })).toBeEnabled();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
    await waitFor(() => expect(vehicle().value).toBe('rig-1'));
    await waitFor(() => expect(carrierRate().value).toBe('15'));
    expect(screen.queryByText(LOOKUP_FAILED)).toBeNull();
  });

  it("takes the previous service's vehicle off and still reports the failure", async () => {
    open();
    await ready();
    await pick(service(), 'svc-1');
    await waitFor(() => expect(vehicle().value).toBe('rig-1'));

    H.serviceRig.mockResolvedValue(failed);
    await pick(service(), 'svc-2');
    expect(await screen.findByText(LOOKUP_FAILED)).toBeInTheDocument();
    expect(vehicle().value).toBe('');
    expect(carrierRate().value).toBe('');
  });

  it('does not fill a vehicle cleared by hand when Try again works: it says what saving will do', async () => {
    H.serviceRig.mockResolvedValueOnce(failed);
    open();
    await ready();
    await pick(service(), 'svc-1');
    await screen.findByText(LOOKUP_FAILED);
    await pick(vehicle(), 'rig-2');
    expect(screen.queryByText(LOOKUP_FAILED)).toBeNull();

    H.serviceRig.mockResolvedValueOnce(failed);
    await pick(vehicle(), '');
    await screen.findByText(LOOKUP_FAILED);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
    expect(await screen.findByText(WILL_FILL)).toBeInTheDocument();
    expect(vehicle().value).toBe('');
  });
});

describe('a cleared vehicle or carrier rate stays cleared', () => {
  it('ignores a late look-up reply and tells the user what the save will do, before the save', async () => {
    const reply = later<Reply>();
    H.serviceRig.mockReturnValue(reply.promise);
    open();
    await ready();
    await pick(service(), 'svc-1');
    await pick(vehicle(), 'rig-2');
    await pick(vehicle(), '');
    // A slow look-up never holds Save here: it says what may happen instead.
    expect(screen.getByText(CHECKING)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Save Job/ })).toBeEnabled();

    await act(async () => { reply.resolve(rig('rig-1')); });
    expect(await screen.findByText(WILL_FILL)).toBeInTheDocument();
    expect(vehicle().value).toBe('');
    expect(screen.getByRole('button', { name: /^Save Job/ })).toBeEnabled();

    await pick(picker('Customer *'), 'cust-1');
    await save();
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]).toMatchObject({ vehicle_id: null, application_service_id: 'svc-1' });
  });

  it("does not refill a carrier rate cleared while the service's vehicle was loading", async () => {
    const reply = later<Reply>();
    H.serviceRig.mockReturnValue(reply.promise);
    job = savedJob({ carrier_rate_gpa: 9 });
    open('/jobs/job-a');
    await ready();
    await waitFor(() => expect(carrierRate().value).toBe('9'));
    await pick(service(), 'svc-1');
    fireEvent.change(carrierRate(), { target: { value: '' } });

    await act(async () => { reply.resolve(rig('rig-1')); });
    await waitFor(() => expect(vehicle().value).toBe('rig-1'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save Changes' })).toBeEnabled());
    expect(carrierRate().value).toBe('');
  });

  it('says nothing for a cleared vehicle when the service did not change, because the save leaves it empty', async () => {
    job = savedJob({ application_service_id: 'svc-1', vehicle_id: 'rig-1' });
    open('/jobs/job-a');
    await ready();
    await waitFor(() => expect(vehicle().value).toBe('rig-1'));
    await pick(vehicle(), '');
    expect(H.serviceRig).not.toHaveBeenCalled();
    expect(screen.queryByText(WILL_FILL)).toBeNull();

    await save();
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]).toMatchObject({ vehicle_id: null, application_service_id: 'svc-1' });
  });

  it('going back to the saved service takes the other service\'s vehicle off again', async () => {
    job = savedJob({ application_service_id: 'svc-1' });
    open('/jobs/job-a');
    await ready();
    await waitFor(() => expect(service().value).toBe('svc-1'));
    await pick(service(), 'svc-2');
    await waitFor(() => expect(vehicle().value).toBe('rig-2'));
    await pick(service(), 'svc-1');
    await waitFor(() => expect(vehicle().value).toBe(''));
    expect(screen.queryByText(WILL_FILL)).toBeNull();
  });

  it('names nothing when the service has no vehicle, or one that is no longer active', async () => {
    H.serviceRig.mockResolvedValue(rig(null));
    open();
    await ready();
    for (const id of ['svc-1', 'svc-2']) {
      await pick(service(), id);
      await waitFor(() => expect(screen.getByRole('button', { name: /^Save Job/ })).toBeEnabled());
      expect(vehicle().value).toBe('');
      expect(screen.queryByText(/^Saving will put/)).toBeNull();
      expect(screen.queryByText(LOOKUP_FAILED)).toBeNull();
    }
  });
});

describe('each choice gets its own look-up', () => {
  it.each([
    ['clearing the service', ''],
    ['another service', 'svc-2'],
  ])("never fills a vehicle from an earlier answer after %s", async (_name, between) => {
    open();
    await ready();
    await pick(service(), 'svc-1');
    await waitFor(() => expect(vehicle().value).toBe('rig-1'));
    await pick(service(), between);

    // An admin moves the service to another vehicle meanwhile.
    const reply = later<Reply>();
    H.serviceRig.mockReturnValue(reply.promise);
    await pick(service(), 'svc-1');
    expect(vehicle().value).not.toBe('rig-1');
    expect(screen.getByText(CHECKING)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Save Job/ })).toBeEnabled();
    await act(async () => { reply.resolve(rig('rig-2')); });
    await waitFor(() => expect(vehicle().value).toBe('rig-2'));
  });

  it('fills a vehicle that became active after the page read its list, and offers its rate', async () => {
    H.serviceRig.mockResolvedValue(rig('rig-new'));
    open();
    await ready();
    await pick(service(), 'svc-1');
    await waitFor(() => expect(vehicle()).toHaveDisplayValue('Rig New (ground)'));
    await waitFor(() => expect(carrierRate().value).toBe('15'));
  });

  it('shows the name its fresh look-up returned, not the one the list was read with', async () => {
    H.serviceRig.mockResolvedValue({ available: true, rig: { id: 'rig-1', vehicle_name: 'Rig Renamed', vehicle_type: 'ground' } });
    open();
    await ready();
    await pick(service(), 'svc-1');
    await waitFor(() => expect(vehicle()).toHaveDisplayValue('Rig Renamed (ground)'));
  });

  it("saved mid-look-up, a changed service never carries the last service's vehicle or rate", async () => {
    open();
    await ready();
    await pick(picker('Customer *'), 'cust-1');
    await pick(service(), 'svc-1');
    await waitFor(() => expect(carrierRate().value).toBe('15'));
    H.serviceRig.mockReturnValue(later<Reply>().promise);
    await pick(service(), 'svc-2');
    expect(carrierRate().value).toBe('');
    await save();
    await waitFor(() => expect(saves()).toHaveLength(1));
    // Empty, so the database puts svc-2's own vehicle on the job.
    expect(saves()[0]).toMatchObject({ vehicle_id: null, application_service_id: 'svc-2' });
  });

  it("fills in no service for a customer whose default was switched off, and takes the last customer's default off (#2908)", async () => {
    open();
    await ready();
    await pick(picker('Customer *'), 'cust-3');
    expect(service().value).toBe('svc-1');
    await pick(picker('Customer *'), 'cust-4');
    expect(service()).toHaveDisplayValue('No service fee');
    await save();
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]).toMatchObject({ customer_id: 'cust-4', application_service_id: null });
  });

  it('leaves a cleared vehicle cleared when the next customer has the same default service', async () => {
    open();
    await ready();
    await pick(picker('Customer *'), 'cust-2');
    await waitFor(() => expect(vehicle().value).toBe('rig-1'));
    await pick(vehicle(), '');
    await screen.findByText(WILL_FILL);
    await pick(picker('Customer *'), 'cust-3');
    expect(service().value).toBe('svc-1');
    expect(vehicle().value).toBe('');
    expect(screen.getByText(WILL_FILL)).toBeInTheDocument();
  });
});

describe('a chosen vehicle', () => {
  it('that is no longer active gets a warning, and the save is not stopped', async () => {
    H.carrierDefault.mockResolvedValue({ available: true, defaultGpa: 15, retired: true });
    open();
    await ready();
    await pick(picker('Customer *'), 'cust-1');
    await pick(vehicle(), 'rig-1');
    expect(await screen.findByText('Rig One is not active right now. Pick another vehicle, or save with it if that is right.')).toBeInTheDocument();
    await save();
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]).toMatchObject({ vehicle_id: 'rig-1' });
  });

  it('already saved on the job gets no warning', async () => {
    H.carrierDefault.mockResolvedValue({ available: true, defaultGpa: 15, retired: true });
    job = savedJob({ vehicle_id: 'rig-1' });
    open('/jobs/job-a');
    await ready();
    await waitFor(() => expect(H.carrierDefault).toHaveBeenCalledWith('rig-1'));
    expect(screen.queryByText(/is not active right now/)).toBeNull();
  });

  const RATE_FAILED = "Couldn't load this rig's default rate — enter it by hand.";
  it('on a saved job says when its normal carrier rate could not be read, until a rate is typed', async () => {
    H.carrierDefault.mockResolvedValue({ available: false, defaultGpa: null });
    open('/jobs/job-a');
    await ready();
    await pick(vehicle(), 'rig-1');
    expect(await screen.findByText(RATE_FAILED)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeEnabled();
    fireEvent.change(carrierRate(), { target: { value: '12' } });
    expect(screen.queryByText(RATE_FAILED)).toBeNull();
  });

  it('says while its normal rate is loading that a save now leaves the rate blank, without stopping the save', async () => {
    const reply = later<{ available: boolean; defaultGpa: number }>();
    H.carrierDefault.mockReturnValue(reply.promise);
    open();
    await ready();
    await pick(vehicle(), 'rig-1');
    const loading = "Loading this vehicle's normal carrier rate. If you save now, the carrier rate stays blank.";
    expect(screen.getByText(loading)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Save Job/ })).toBeEnabled();
    await act(async () => { reply.resolve({ available: true, defaultGpa: 15 }); });
    expect(carrierRate().value).toBe('15');
    expect(screen.queryByText(loading)).toBeNull();
  });

  it('gets no rate while a save is running, so the form never shows a value the save did not send', async () => {
    const reply = later<{ available: boolean; defaultGpa: number }>();
    H.carrierDefault.mockReturnValue(reply.promise);
    const saving = later<{ data: null; error: { message: string; code: string } }>();
    const answer = H.rpc.getMockImplementation()!;
    H.rpc.mockImplementation((name: string) => (name === 'save_job' ? saving.promise : answer(name)));
    open();
    await ready();
    await pick(picker('Customer *'), 'cust-1');
    await pick(vehicle(), 'rig-1');
    await save();
    await waitFor(() => expect(saves()).toHaveLength(1));
    await act(async () => { reply.resolve({ available: true, defaultGpa: 15 }); });
    expect(carrierRate().value).toBe('');
    // The save failed, so the choice still stands and its rate is offered for the next try.
    await act(async () => { saving.resolve({ data: null, error: { message: 'denied', code: '42501' } }); });
    await waitFor(() => expect(carrierRate().value).toBe('15'));
  });

  it("is taken off again when it was filled from a service and is not active by the time its rate is read", async () => {
    H.carrierDefault.mockResolvedValue({ available: true, defaultGpa: 15, retired: true });
    H.serviceRig.mockResolvedValueOnce(rig('rig-1')).mockResolvedValue(rig(null));
    open();
    await ready();
    await pick(service(), 'svc-1');
    await waitFor(() => expect(H.carrierDefault).toHaveBeenCalledWith('rig-1'));
    await waitFor(() => expect(vehicle().value).toBe(''));
    expect(carrierRate().value).toBe('');
    expect(screen.queryByText(/^Saving will put/)).toBeNull();
  });

  it('says its rate is loading when the saved vehicle is chosen again, but not when the job just opened', async () => {
    H.carrierDefault.mockReturnValue(later<never>().promise);
    job = savedJob({ vehicle_id: 'rig-1' });
    open('/jobs/job-a');
    await ready();
    await waitFor(() => expect(vehicle().value).toBe('rig-1'));
    expect(screen.queryByText(/^Loading this vehicle's normal carrier rate/)).toBeNull();
    await pick(vehicle(), '');
    await pick(vehicle(), 'rig-1');
    expect(screen.getByText(/^Loading this vehicle's normal carrier rate/)).toBeInTheDocument();
  });

  it('gets no warning from its last read once it is chosen again', async () => {
    H.carrierDefault.mockResolvedValueOnce({ available: true, defaultGpa: 15, retired: true });
    open();
    await ready();
    await pick(vehicle(), 'rig-1');
    await screen.findByText(/is not active right now/);
    await pick(vehicle(), '');
    H.carrierDefault.mockResolvedValue({ available: false, defaultGpa: null });
    await pick(vehicle(), 'rig-1');
    await screen.findByText(RATE_FAILED);
    expect(screen.queryByText(/is not active right now/)).toBeNull();
  });

  it('says a rate could not be read only while the job has none', async () => {
    H.carrierDefault.mockResolvedValue({ available: false, defaultGpa: null });
    job = savedJob({ carrier_rate_gpa: 9 });
    open('/jobs/job-a');
    await ready();
    await waitFor(() => expect(carrierRate().value).toBe('9'));
    await pick(vehicle(), 'rig-1');
    await waitFor(() => expect(H.carrierDefault).toHaveBeenCalled());
    expect(screen.queryByText(RATE_FAILED)).toBeNull();
    fireEvent.change(carrierRate(), { target: { value: '' } });
    expect(await screen.findByText(RATE_FAILED)).toBeInTheDocument();
  });
});

it('keeps the billing summary when two customers share a default service', async () => {
  H.billing.mockResolvedValue({ available: true, billing: { billsCustomer: true, outsideVendorId: null } });
  open();
  await ready();
  await pick(picker('Customer *'), 'cust-2');
  expect(await screen.findByText('Billed by CRX: Yes')).toBeInTheDocument();
  await pick(picker('Customer *'), 'cust-3');
  await waitFor(() => expect(vehicle().value).toBe('rig-1'));
  expect(screen.getByText('Billed by CRX: Yes')).toBeInTheDocument();
});

describe("another rep's job", () => {
  const REASON = 'Only the sales rep who made this job, or an admin, can change its application service.';

  it('locks the service for a sales rep and says why, leaving the rest editable', async () => {
    H.profile.role = 'sales_rep';
    job = savedJob({ created_by: 'rep-2', application_service_id: 'svc-1' });
    open('/jobs/job-a');
    await ready();
    expect(service()).toBeDisabled();
    expect(service().value).toBe('svc-1');
    expect(screen.getByText(REASON)).toBeInTheDocument();
    expect(vehicle()).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeEnabled();
  });

  it.each([
    ["a sales rep's own job", 'sales_rep', 'rep-1', '/jobs/job-a'],
    ['an admin on any job', 'admin', 'rep-2', '/jobs/job-a'],
    ['a new job', 'sales_rep', 'rep-2', '/jobs/new'],
  ])('leaves the service open on %s', async (_name, role, createdBy, path) => {
    H.profile.role = role;
    job = savedJob({ created_by: createdBy });
    open(path);
    await ready();
    expect(service()).toBeEnabled();
    expect(screen.queryByText(REASON)).toBeNull();
  });

  it('names the saved service even after it was retired', async () => {
    H.profile.role = 'sales_rep';
    job = savedJob({ created_by: 'rep-2', application_service_id: 'svc-old', application_service: { name: 'Old Airplane' } });
    open('/jobs/job-a');
    await ready();
    expect(service()).toHaveDisplayValue('Old Airplane (not in the active list)');
  });
});
