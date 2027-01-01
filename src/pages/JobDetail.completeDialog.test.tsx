/**
 * JobDetail: the office Complete Job dialog across a lost or slow reply (#3439). Harness copied from
 * JobDetail.deletedJob.test.tsx.
 */
import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanup, act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const { mockFrom, mockRpc, mockToast, mockNavigate, dirty, who, keyResets } = vi.hoisted(() => ({
  who: { role: 'admin', today: '2026-08-19' },
  keyResets: {} as Record<string, ReturnType<typeof vi.fn>>,
  dirty: { value: false },
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  mockToast: vi.fn(),
  mockNavigate: vi.fn(),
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

// The page reads the job's edit version before Save (save_job checks it).
// An ordinary (at-completion) job: these cases predate field sourcing, so its reads stay off here.
vi.mock('../lib/jobSourcedFrom', async (orig) => ({
  ...(await (orig() as Promise<Record<string, unknown>>)),
  FIELD_SOURCED_FROM_DB_READY: false,
}));
vi.mock('../lib/jobStaleEdit', async (orig) => ({
  ...(await (orig() as Promise<Record<string, unknown>>)),
  readJobEditVersion: async () => ({ core: 'v', dispatches: [], rev: 'r' }),
}));
vi.mock('../lib/db', async (orig) => {
  const actual = await (orig() as Promise<Record<string, unknown>>);
  return {
    ...actual,
    supabase: { from: mockFrom, rpc: mockRpc, storage: { from: vi.fn() }, auth: { getSession: async () => ({ data: { session: { access_token: 'test' } }, error: null }) } },
    supabaseUntyped: { from: mockFrom, rpc: mockRpc },
    checkMutationResult: vi.fn(),
    assertRpcResult: vi.fn((d) => d),
  };
});
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: 'user-1', role: who.role, full_name: 'Test User' }, role: who.role }),
}));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return { ...actual, useNavigate: () => mockNavigate };
});
vi.mock('../hooks/useIdempotencyKey', () => ({
  useIdempotencyKey: (operation: string) => ({ getKey: () => 'test-idem-key', resetKey: (keyResets[operation] ??= vi.fn()), getKeyFor: () => 'test-idem-key', resetKeyFor: vi.fn() }),
}));
vi.mock('../hooks/usePageMeta', () => ({ usePageMeta: () => {} }));
vi.mock('../hooks/useUnsavedChanges', () => ({
  useUnsavedChanges: (isDirty: boolean) => { dirty.value = isDirty; return { state: 'unblocked', reset: vi.fn(), proceed: vi.fn() }; },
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
  return { ...actual, todayInBusinessTz: (at?: Date) => (at ? (actual.todayInBusinessTz as (now: Date) => string)(at) : who.today) };
});

import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import JobDetail from './JobDetail';


function makeJob(overrides: Record<string, unknown>) {
  return {
    id: 'job-x',
    job_number: 'J-0001',
    job_date: '2026-08-19',
    customer_id: 'cust-1',
    applicator_id: null,
    status: 'scheduled',
    deleted_at: null,
    notes: 'saved notes',
    loader_tank_capacity: 500,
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

let router: ReturnType<typeof createMemoryRouter>;
function mountAt(path: string) {
  router = createMemoryRouter([{ path: '/jobs/:id', element: <JobDetail /> }], { initialEntries: [path] });
  render(<RouterProvider router={router} />);
  return router;
}

// The job row as the database holds it now; a committed completion moves it on even when its reply is lost.
let dbStatus = 'scheduled';
// An assigned applicator's read of the jobs row returns no row (office-only policy); they read jobs_crew.
let current: Record<string, unknown> = {};
let readError: unknown = null;
function serveJob(job: Record<string, unknown>) {
  current = job;
  mockFrom.mockImplementation((table: string) => {
    if (table === 'jobs') return buildChain({ data: who.role === 'applicator' ? null : { ...current, status: dbStatus }, error: readError });
    if (table === 'jobs_crew') {
      const chain = buildChain({ data: { ...current, status: dbStatus }, error: null });
      // The crew snapshot check reads a list of versions; the page itself reads one row.
      chain.select = (columns: string) => (columns === 'id, updated_at' ? buildChain({ data: [{ id: current.id, updated_at: 'same' }], error: null }) : chain);
      return chain;
    }
    return buildChain({ data: [], error: null });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  dbStatus = 'scheduled';
  readError = null;
  who.role = 'admin';
  who.today = '2026-08-19';
  mockRpc.mockResolvedValue({ data: null, error: null });
});

async function openDialog() {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Complete Job/ })); });
  return screen.findByRole('dialog', { name: 'Complete Job' });
}
async function submitAndConfirm(dialog: HTMLElement) {
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: /Complete Job/ })); });
  const confirm = await screen.findByRole('alertdialog');
  await act(async () => { fireEvent.click(within(confirm).getByRole('button', { name: /Complete Job/ })); });
}
const calls = (fn: string) => mockRpc.mock.calls.filter((c) => c[0] === fn);

describe('JobDetail — office Complete Job (#3439)', () => {
  it('after a lost reply, a retry replays the saved result and does not run Start again', async () => {
    serveJob(makeJob({ status: 'scheduled' }));
    mockRpc.mockImplementation((fn: string) => {
      if (fn === 'start_job') {
        if (dbStatus !== 'scheduled') return Promise.resolve({ data: null, error: { message: 'Job must be scheduled to start' } });
        dbStatus = 'in_progress';
        return Promise.resolve({ data: { success: true }, error: null });
      }
      if (fn === 'complete_job') {
        // The first completion commits but its reply is lost; the retry replays the saved result.
        const first = dbStatus !== 'completed';
        dbStatus = 'completed';
        return Promise.resolve(first ? { data: null, error: { message: 'Failed to fetch' } } : { data: { record_number: 'AR-7' }, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    });
    mountAt('/jobs/job-x');
    await screen.findByRole('heading', { name: 'J-0001' });
    const dialog = await openDialog();
    await submitAndConfirm(dialog);
    await waitFor(() => expect(calls('complete_job')).toHaveLength(1));
    await submitAndConfirm(await screen.findByRole('dialog', { name: 'Complete Job' }));
    await waitFor(() => expect(calls('complete_job')).toHaveLength(2));
    expect(calls('start_job')).toHaveLength(1);
    expect(mockToast).toHaveBeenCalledWith('success', expect.stringContaining('AR-7'));
  });

  it('a refusal on a tank-stock job says so, not that it is split with another crew', async () => {
    dbStatus = 'in_progress';
    serveJob(makeJob({ status: 'in_progress' }));
    mockRpc.mockImplementation((fn: string) => Promise.resolve({ data: null, error: fn === 'complete_job'
      ? { code: 'P0001', message: 'BATCH_JOB_COMPLETION_FORBIDDEN: batch jobs close through field review' } : null }));
    mountAt('/jobs/job-x');
    await screen.findByRole('heading', { name: 'J-0001' });
    await submitAndConfirm(await openDialog());
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/takes its stock from the tank.*office closes the job/)));
  });

  it('while Complete is saving, the form is locked and cannot be closed', async () => {
    dbStatus = 'in_progress';
    serveJob(makeJob({ status: 'in_progress' }));
    let reply!: (value: unknown) => void;
    mockRpc.mockImplementation((fn: string) => (fn === 'complete_job'
      ? new Promise((resolve) => { reply = resolve; })
      : Promise.resolve({ data: null, error: null })));
    mountAt('/jobs/job-x');
    await screen.findByRole('heading', { name: 'J-0001' });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send Pre-Notification' })).toBeEnabled());
    const dialog = await openDialog();
    await submitAndConfirm(dialog);
    await waitFor(() => expect(calls('complete_job')).toHaveLength(1));
    expect(within(dialog).getByLabelText('Wind Speed (mph)')).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Send Pre-Notification' })).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('dialog', { name: 'Complete Job' })).toBeInTheDocument();
    await act(async () => { reply({ data: { record_number: 'AR-8' }, error: null }); });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Complete Job' })).toBeNull());
  });

  it('Cancel keeps the entries, and reopening says so and offers to clear them', async () => {
    dbStatus = 'in_progress';
    serveJob(makeJob({ status: 'in_progress' }));
    mountAt('/jobs/job-x');
    await screen.findByRole('heading', { name: 'J-0001' });
    let dialog = await openDialog();
    expect(within(dialog).queryByText(/entries from your last try/)).toBeNull();
    fireEvent.change(within(dialog).getByLabelText('Wind Speed (mph)'), { target: { value: '7' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    dialog = await openDialog();
    expect(within(dialog).getByText(/entries from your last try/)).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Wind Speed (mph)')).toHaveValue(7);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Clear entries' }));
    expect(within(dialog).getByLabelText('Wind Speed (mph)')).toHaveValue(null);
    expect(within(dialog).queryByText(/entries from your last try/)).toBeNull();
  });
});

const acresField = (id: string, name: string, planned: number) => ({
  id: `jf-${id}`, field_id: id, acres_to_treat: planned, sort_order: 0, crop: null, strip: null, pests: null, planted_acres: null,
  field: { id, field_name: name, total_acres: planned, override_acres: null, measured_acres: null },
});
const logged = (id: string, acres: number) => ({
  id, applied_acres: acres, application_date: '2026-08-19', job_applied_record_fields: [{ field_id: 'f1', applied_acres: acres }], job_applied_record_crew: [],
});
const thirtyOfEighty = (over: Record<string, unknown> = {}) => makeJob({
  updated_at: 't1', total_acres: 80, job_fields: [acresField('f1', 'North', 80)], job_applied_records: [logged('p1', 30)], ...over,
});
const sent = (n = 0) => (calls('complete_job')[n][1] as { p_applied_info: Record<string, unknown> }).p_applied_info;
function answer(complete: () => unknown) {
  mockRpc.mockImplementation((fn: string) => {
    if (fn === 'start_job') { dbStatus = 'in_progress'; current = { ...current, updated_at: 't2' }; return Promise.resolve({ data: { success: true }, error: null }); }
    if (fn === 'complete_job') return Promise.resolve(complete());
    return Promise.resolve({ data: who.role === 'applicator' ? [] : null, error: null });
  });
}
const done = () => ({ data: { record_number: 'AR-9' }, error: null });
async function openOn(job: Record<string, unknown>, status: string) {
  dbStatus = status;
  serveJob({ ...job, status });
  mountAt('/jobs/job-x');
  await screen.findByRole('heading', { name: 'J-0001' });
  const dialog = await openDialog();
  // The log says 30 of 80, so the box starts blank until someone takes the logged acres.
  expect(await box(dialog)).toHaveValue('');
  await takeLogged(dialog);
  expect(await box(dialog)).toHaveValue('30');
  return dialog;
}
const takeLogged = async (dialog: HTMLElement) => { fireEvent.click(await within(dialog).findByRole('button', { name: 'Use logged acres' })); };
const box = (dialog: HTMLElement) => within(dialog).findByLabelText(/North/);

describe('JobDetail — acres sprayed on Complete Job (#3269)', () => {
  it('with 30 of 80 acres logged, one tap fills 30, then the confirm box lists it in the confirm box and sends it with the job version', async () => {
    answer(done);
    const dialog = await openOn(thirtyOfEighty(), 'in_progress');
    expect(await box(dialog)).toHaveValue('30');
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: /Complete Job/ })); });
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('North: 30. Total 30 of 80 planned acres.');
    await act(async () => { fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: /Complete Job/ })); });
    await waitFor(() => expect(calls('complete_job')).toHaveLength(1));
    expect(sent()).toMatchObject({ field_acres: [{ field_id: 'f1', acres_applied: '30' }], acres_confirmed: true, expected_job_updated_at: 't1' });
    expect(calls('start_job')).toHaveLength(0);
  });

  it('sends the number typed over the suggestion, and going back to edit asks again', async () => {
    answer(done);
    const dialog = await openOn(thirtyOfEighty(), 'in_progress');
    await box(dialog);
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: /Complete Job/ })); });
    await act(async () => { fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' })); });
    fireEvent.change(await box(dialog), { target: { value: '25' } });
    expect(calls('complete_job')).toHaveLength(0);
    await submitAndConfirm(dialog);
    await waitFor(() => expect(calls('complete_job')).toHaveLength(1));
    expect(sent().field_acres).toEqual([{ field_id: 'f1', acres_applied: '25' }]);
  });

  it.each(['', '12e', '-5', '0', '800'])('%j is refused on the form and nothing starts', async (text) => {
    answer(done);
    const dialog = await openOn(thirtyOfEighty(), 'scheduled');
    fireEvent.change(await box(dialog), { target: { value: text } });
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: /Complete Job/ })); });
    expect(within(dialog).getByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(calls('start_job')).toHaveLength(0);
  });

  it('starts a scheduled job, then completes against the version Start left', async () => {
    answer(done);
    const dialog = await openOn(thirtyOfEighty(), 'scheduled');
    await box(dialog);
    await submitAndConfirm(dialog);
    await waitFor(() => expect(calls('complete_job')).toHaveLength(1));
    expect(sent()).toMatchObject({ expected_job_updated_at: 't2', field_acres: [{ field_id: 'f1', acres_applied: '30' }] });
  });

  it('goes on to Complete when Start itself wrote who pays, and keeps the acres typed', async () => {
    answer(done);
    const reply = mockRpc.getMockImplementation()!;
    mockRpc.mockImplementation((fn: string) => {
      const result = reply(fn);
      if (fn === 'start_job') current = { ...current, job_field_shares: [{ id: 's2', field_id: 'f1', customer_id: 'cust-2', split_pct: 100, is_primary: true }] };
      return result;
    });
    const dialog = await openOn(thirtyOfEighty({ job_field_shares: [{ id: 's1', field_id: 'f1', customer_id: 'cust-1', split_pct: 100, is_primary: true }] }), 'scheduled');
    fireEvent.change(await box(dialog), { target: { value: '25' } });
    await submitAndConfirm(dialog);
    await waitFor(() => expect(calls('complete_job')).toHaveLength(1));
    expect(sent()).toMatchObject({ expected_job_updated_at: 't2', field_acres: [{ field_id: 'f1', acres_applied: '25' }] });
  });

  it('stops before Start when the payer was changed while the form was open', async () => {
    answer(done);
    const dialog = await openOn(thirtyOfEighty(), 'scheduled');
    await box(dialog);
    current = { ...current, job_field_shares: [{ id: 's9', field_id: 'f1', customer_id: 'cust-2', split_pct: 100, is_primary: true }] };
    await submitAndConfirm(dialog);
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('warning', expect.stringContaining('changed while the form was open')));
    expect([calls('start_job').length, calls('complete_job').length]).toEqual([0, 0]);
  });

  it('when a pass changed while the form was open, sends nothing and shows the new acres', async () => {
    answer(done);
    const dialog = await openOn(thirtyOfEighty(), 'scheduled');
    await box(dialog);
    current = { ...current, job_applied_records: [logged('p1', 45)] };
    await submitAndConfirm(dialog);
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('warning', expect.stringContaining('changed while the form was open')));
    expect([calls('start_job').length, calls('complete_job').length]).toEqual([0, 0]);
    expect(await box(dialog)).toHaveValue('');
    await takeLogged(dialog);
    expect(await box(dialog)).toHaveValue('45');
  });

  it('when the job changed during Start, stops before Complete and says it was started', async () => {
    answer(done);
    const start = mockRpc.getMockImplementation()!;
    mockRpc.mockImplementation((fn: string) => { const reply = start(fn); if (fn === 'start_job') current = { ...current, customer_id: 'cust-2' }; return reply; });
    const dialog = await openOn(thirtyOfEighty(), 'scheduled');
    await box(dialog);
    await submitAndConfirm(dialog);
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('warning', expect.stringContaining('started but not completed')));
    expect(calls('complete_job')).toHaveLength(0);
    await takeLogged(dialog);
    await submitAndConfirm(dialog);
    await waitFor(() => expect(calls('complete_job')).toHaveLength(1));
    expect(calls('start_job')).toHaveLength(1);
  });

  it('the form started the job and was then left: the page reads the job again, and the weather typed is still there', async () => {
    answer(() => ({ data: null, error: { code: 'P0001', message: 'refused' } }));
    // The start saves the time it began, with every other detail empty.
    const start = mockRpc.getMockImplementation()!;
    mockRpc.mockImplementation((fn: string) => { if (fn === 'start_job') current = { ...current, applied_info: { actual_start_time: '2026-08-19T14:00:00Z', wind_speed: null, notes: null } }; return start(fn); });
    const dialog = await openOn(thirtyOfEighty(), 'scheduled');
    fireEvent.change(within(dialog).getByLabelText('Wind Speed (mph)'), { target: { value: '7' } });
    await submitAndConfirm(dialog);
    await waitFor(() => expect(calls('complete_job')).toHaveLength(1));
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeEnabled());
    mockFrom.mockClear();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(mockFrom).toHaveBeenCalledWith('jobs'));
    expect(within(await openDialog()).getByLabelText('Wind Speed (mph)')).toHaveValue(7);
  });

  it.each([['its reply was lost: the page reads the job again, and shows nothing to type in meanwhile', { message: 'Failed to fetch' }, true],
    ['the answer was empty: the same', null, true],
    ['it was refused: the page stays as it is', { code: 'P0001', message: 'refused' }, false]])('left after Start, when %s', async (_what, error, reads) => {
    answer(done);
    const reply = mockRpc.getMockImplementation()!;
    mockRpc.mockImplementation((fn: string) => (fn === 'start_job' ? Promise.resolve({ data: null, error }) : reply(fn)));
    const dialog = await openOn(thirtyOfEighty(), 'scheduled');
    await submitAndConfirm(dialog);
    await waitFor(() => expect(calls('start_job')).toHaveLength(1));
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeEnabled());
    mockFrom.mockClear();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('button', { name: /Save Changes/ }) === null).toBe(reads);
    if (reads) await waitFor(() => expect(mockFrom).toHaveBeenCalledWith('jobs'));
    else expect(mockFrom).not.toHaveBeenCalledWith('jobs');
    expect(await screen.findByRole('button', { name: /Save Changes/ })).toBeInTheDocument();
  });

  it('when someone else started the job meanwhile, asks for another look', async () => {
    answer(done);
    const dialog = await openOn(thirtyOfEighty(), 'scheduled');
    await box(dialog);
    expect(within(dialog).getByText(/hasn.t been started yet/)).toBeInTheDocument();
    dbStatus = 'in_progress';
    await submitAndConfirm(dialog);
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('warning', expect.stringContaining('changed')));
    expect(calls('complete_job')).toHaveLength(0);
    // The form goes by the job it just read, not by the page behind it.
    expect(within(dialog).queryByText(/hasn.t been started yet/)).toBeNull();
  });

  it('two quick confirms send one completion', async () => {
    answer(done);
    const dialog = await openOn(thirtyOfEighty(), 'in_progress');
    await box(dialog);
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: /Complete Job/ })); });
    const yes = within(await screen.findByRole('alertdialog')).getByRole('button', { name: /Complete Job/ });
    await act(async () => { yes.click(); yes.click(); });
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', expect.stringContaining('AR-9')));
    expect(calls('complete_job')).toHaveLength(1);
  });

  it('a failed read keeps Complete off until Try again works', async () => {
    dbStatus = 'in_progress';
    serveJob({ ...thirtyOfEighty(), status: 'in_progress' });
    mountAt('/jobs/job-x');
    await screen.findByRole('heading', { name: 'J-0001' });
    readError = { message: 'offline' };
    const dialog = await openDialog();
    expect(await within(dialog).findByText(/could not be loaded/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /Complete Job/ })).toBeDisabled();
    readError = null;
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' })); });
    expect(await box(dialog)).toHaveValue('');
    expect(within(dialog).getByRole('button', { name: /Complete Job/ })).toBeEnabled();
  });

  it('typed acres survive Cancel, count as entries, and Clear entries empties the box again', async () => {
    let dialog = await openOn(thirtyOfEighty(), 'in_progress');
    fireEvent.change(await box(dialog), { target: { value: '25' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    dialog = await openDialog();
    expect(await box(dialog)).toHaveValue('25');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Clear entries' }));
    expect(await box(dialog)).toHaveValue('');
  });

  it.each(['completed', 'invoiced'])('after a lost reply, a job found %s returns the saved result with the same key and acres', async (after) => {
    let first = true;
    answer(() => { if (!first) return done(); first = false; dbStatus = after; current = { ...current, updated_at: 't9' }; return { data: null, error: { message: 'Failed to fetch' } }; });
    const dialog = await openOn(thirtyOfEighty(), 'in_progress');
    fireEvent.change(await box(dialog), { target: { value: '25' } });
    await submitAndConfirm(dialog);
    await waitFor(() => expect(calls('complete_job')).toHaveLength(1));
    const readsBefore = mockFrom.mock.calls.length;
    const again = await screen.findByRole('dialog', { name: 'Complete Job' });
    expect(within(again).getByRole('status')).toHaveTextContent('may already be completed');
    expect(await box(again)).toBeDisabled();
    // Closing and reopening keeps the same request; nothing is read again.
    fireEvent.click(within(again).getByRole('button', { name: 'Cancel' }));
    const reopened = await openDialog();
    expect(mockFrom.mock.calls.length).toBe(readsBefore);
    await submitAndConfirm(reopened);
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', expect.stringContaining('AR-9')));
    expect(sent(1)).toEqual(sent(0));
    expect(sent(1).field_acres).toEqual([{ field_id: 'f1', acres_applied: '25' }]);
    const key = (n: number) => (calls('complete_job')[n][1] as { p_idempotency_key: string }).p_idempotency_key;
    expect(key(1)).toBe(key(0));
    expect(mockToast).not.toHaveBeenCalledWith('warning', expect.anything());
  });

  it.each(['cancelled', 'completed', 'invoiced'])('when someone else left the job %s, says so, closes the form and sends nothing', async (after) => {
    answer(done);
    const dialog = await openOn(thirtyOfEighty(), 'in_progress');
    await box(dialog);
    dbStatus = after;
    await submitAndConfirm(dialog);
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('warning', `This job is already ${after}. Nothing was completed here.`));
    expect(calls('complete_job')).toHaveLength(0);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Complete Job' })).toBeNull());
  });

  it('a change the form does not list, seen only as a new version, stops it once and keeps the typed acres', async () => {
    answer(done);
    const dialog = await openOn(thirtyOfEighty(), 'in_progress');
    fireEvent.change(await box(dialog), { target: { value: '25' } });
    current = { ...current, updated_at: 't5' };
    await submitAndConfirm(dialog);
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('warning', expect.stringContaining('changed')));
    expect(calls('complete_job')).toHaveLength(0);
    expect(await box(dialog)).toHaveValue('25');
    await submitAndConfirm(dialog);
    await waitFor(() => expect(calls('complete_job')).toHaveLength(1));
    expect(sent()).toMatchObject({ expected_job_updated_at: 't5', field_acres: [{ field_id: 'f1', acres_applied: '25' }] });
  });

  it('leaving the page during Start still finishes what was confirmed', async () => {
    answer(done);
    const reply = mockRpc.getMockImplementation()!;
    let release = () => {};
    mockRpc.mockImplementation((fn: string) => fn === 'start_job'
      ? new Promise((resolve) => { release = () => resolve(reply(fn)); }) : reply(fn));
    const dialog = await openOn(thirtyOfEighty(), 'scheduled');
    await box(dialog);
    await submitAndConfirm(dialog);
    await waitFor(() => expect(calls('start_job')).toHaveLength(1));
    cleanup();
    await act(async () => { release(); });
    await waitFor(() => expect(calls('complete_job')).toHaveLength(1));
  });

  it('leaving the page during Start names the job when the completion then stops', async () => {
    answer(done);
    const reply = mockRpc.getMockImplementation()!;
    let release = () => {};
    mockRpc.mockImplementation((fn: string) => fn === 'start_job'
      ? new Promise((resolve) => { release = () => { const r = reply(fn); current = { ...current, customer_id: 'cust-2' }; resolve(r); }; }) : reply(fn));
    const dialog = await openOn(thirtyOfEighty(), 'scheduled');
    await box(dialog);
    await submitAndConfirm(dialog);
    await waitFor(() => expect(calls('start_job')).toHaveLength(1));
    cleanup();
    await act(async () => { release(); });
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('warning', expect.stringMatching(/^Job J-0001: The job was started but not completed\./)));
    expect(calls('complete_job')).toHaveLength(0);
  });

  it('a lost Start reply says the job may have been started, and the next try completes it', async () => {
    answer(done);
    const reply = mockRpc.getMockImplementation()!;
    let lost = false;
    mockRpc.mockImplementation((fn: string) => {
      const result = reply(fn);
      if (fn !== 'start_job' || lost) return result;
      lost = true;
      return Promise.resolve({ data: null, error: { message: 'Failed to fetch' } });
    });
    const dialog = await openOn(thirtyOfEighty(), 'scheduled');
    await box(dialog);
    await submitAndConfirm(dialog);
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringContaining('may have been started')));
    await submitAndConfirm(dialog);
    await waitFor(() => expect(calls('complete_job')).toHaveLength(1));
    // Start is asked again with the same key, which returns its saved result.
    const keys = calls('start_job').map((c) => (c[1] as { p_idempotency_key: string }).p_idempotency_key);
    expect(keys).toEqual([keys[0], keys[0]]);
  });

  it('typed acres replaced by newer logged acres are not shown as the last try', async () => {
    let dialog = await openOn(thirtyOfEighty(), 'in_progress');
    fireEvent.change(await box(dialog), { target: { value: '25' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    current = { ...current, job_applied_records: [logged('p1', 45)] };
    dialog = await openDialog();
    expect(await box(dialog)).toHaveValue('');
    expect(within(dialog).getByText(/the acres you typed were replaced/)).toBeInTheDocument();
    expect(within(dialog).queryByText(/entries from your last try/)).toBeNull();
  });

  it('an applicator is held to the job version too', async () => {
    who.role = 'applicator';
    answer(done);
    const dialog = await openOn(thirtyOfEighty({ applicator_id: 'user-1' }), 'scheduled');
    expect(await box(dialog)).toHaveValue('30');
    current = { ...current, updated_at: 't5' };
    await submitAndConfirm(dialog);
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('warning', expect.stringContaining('changed')));
    expect(calls('start_job')).toHaveLength(0);
    await submitAndConfirm(dialog);
    await waitFor(() => expect(calls('complete_job')).toHaveLength(1));
    expect(sent()).toMatchObject({ expected_job_updated_at: 't2', field_acres: [{ field_id: 'f1', acres_applied: '30' }] });
  });

  it('when someone else starts it between the read and Start, asks for another look and does not claim the start', async () => {
    const reply = done;
    mockRpc.mockImplementation((fn: string) => {
      if (fn === 'complete_job') return Promise.resolve(reply());
      if (fn !== 'start_job') return Promise.resolve({ data: null, error: null });
      dbStatus = 'in_progress'; current = { ...current, updated_at: 't2' };
      return Promise.resolve({ data: { success: true, already_started: true }, error: null });
    });
    const dialog = await openOn(thirtyOfEighty(), 'scheduled');
    await box(dialog);
    await submitAndConfirm(dialog);
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('warning', expect.stringMatching(/^This job or its logged acres changed/)));
    expect(calls('complete_job')).toHaveLength(0);
    await submitAndConfirm(dialog);
    await waitFor(() => expect(calls('complete_job')).toHaveLength(1));
  });

  it('an applicator whose job is gone when they confirm is told so and the form closes', async () => {
    who.role = 'applicator';
    answer(done);
    const dialog = await openOn(thirtyOfEighty({ applicator_id: 'user-1' }), 'in_progress');
    await box(dialog);
    const read = mockFrom.getMockImplementation()!;
    mockFrom.mockImplementation((t: string) => (t === 'jobs_crew' ? buildChain({ data: null, error: null }) : read(t)));
    await submitAndConfirm(dialog);
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('warning', expect.stringContaining('can no longer be opened here')));
    expect(calls('complete_job')).toHaveLength(0);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Complete Job' })).toBeNull());
  });

  it('Clear entries while the acres are still loading does not bring the old acres back', async () => {
    let dialog = await openOn(thirtyOfEighty(), 'in_progress');
    fireEvent.change(await box(dialog), { target: { value: '25' } });
    fireEvent.change(within(dialog).getByLabelText('Wind Direction'), { target: { value: 'NW' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    const read = mockFrom.getMockImplementation()!;
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    mockFrom.mockImplementation((t: string) => {
      const c = read(t);
      if (t === 'jobs') c.then = (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => gate.then(() => ({ data: { ...current, status: dbStatus }, error: null })).then(ok, no);
      return c;
    });
    dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Clear entries' }));
    await act(async () => { release(); });
    expect(await box(dialog)).toHaveValue('');
  });

  it('a read that lands after the form was closed does not drop the typed acres unseen', async () => {
    let dialog = await openOn(thirtyOfEighty(), 'in_progress');
    fireEvent.change(await box(dialog), { target: { value: '25' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    current = { ...current, job_applied_records: [logged('p1', 45)] };
    dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    dialog = await openDialog();
    expect(await box(dialog)).toHaveValue('');
  });

  it('a repeated request the server refuses closes the form and unlocks it', async () => {
    let first = true;
    answer(() => { if (!first) return { data: null, error: { code: 'P0001', message: 'JOB_CHANGED_SINCE_LOADED: changed' } }; first = false; return { data: null, error: { message: 'Failed to fetch' } }; });
    let dialog = await openOn(thirtyOfEighty(), 'in_progress');
    await box(dialog);
    await submitAndConfirm(dialog);
    await waitFor(() => expect(calls('complete_job')).toHaveLength(1));
    await submitAndConfirm(await screen.findByRole('dialog', { name: 'Complete Job' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Complete Job' })).toBeNull());
    await screen.findByRole('heading', { name: 'J-0001' });
    dialog = await openDialog();
    expect(await box(dialog)).toBeEnabled();
  });

  it('a lost Start that never arrived does not take someone else\'s start for its own', async () => {
    let tries = 0;
    mockRpc.mockImplementation((fn: string) => {
      if (fn === 'complete_job') return Promise.resolve(done());
      if (fn !== 'start_job') return Promise.resolve({ data: null, error: null });
      tries += 1;
      return Promise.resolve(tries === 1 ? { data: null, error: { message: 'Failed to fetch' } } : { data: { success: true, already_started: true }, error: null });
    });
    const dialog = await openOn(thirtyOfEighty(), 'scheduled');
    await box(dialog);
    await submitAndConfirm(dialog);
    await waitFor(() => expect(calls('start_job')).toHaveLength(1));
    dbStatus = 'in_progress'; current = { ...current, updated_at: 't3' };
    await submitAndConfirm(dialog);
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('warning', expect.stringMatching(/^This job or its logged acres changed/)));
    expect(calls('complete_job')).toHaveLength(0);
  });

  it('a failed read after confirming turns Complete off until Try again, and keeps the typed acres', async () => {
    answer(done);
    const dialog = await openOn(thirtyOfEighty(), 'in_progress');
    fireEvent.change(await box(dialog), { target: { value: '25' } });
    readError = { message: 'offline' };
    await submitAndConfirm(dialog);
    expect(await within(dialog).findByText(/could not be loaded/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /Complete Job/ })).toBeDisabled();
    readError = null;
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' })); });
    expect(await box(dialog)).toHaveValue('25');
    expect(calls('complete_job')).toHaveLength(0);
  });

  it('a sales rep sends every field, the confirmation and the version, as the server asks on another rep\'s booking', async () => {
    who.role = 'sales_rep';
    answer(done);
    const dialog = await openOn(thirtyOfEighty(), 'scheduled');
    await submitAndConfirm(dialog);
    await waitFor(() => expect(calls('complete_job')).toHaveLength(1));
    expect(sent()).toMatchObject({ expected_job_updated_at: 't2', acres_confirmed: true, field_acres: [{ field_id: 'f1', acres_applied: '30' }] });
  });

  it('when the database refuses because the job just changed, the form reads the new figures', async () => {
    answer(() => {
      current = { ...current, updated_at: 't7', job_applied_records: [logged('p1', 45)] };
      return { data: null, error: { code: 'P0001', message: 'JOB_CHANGED_SINCE_LOADED: changed' } };
    });
    const dialog = await openOn(thirtyOfEighty(), 'in_progress');
    await submitAndConfirm(dialog);
    expect(await within(dialog).findByText(/Logged 45/)).toBeInTheDocument();
    expect(await box(dialog)).toHaveValue('');
    expect(await box(dialog)).toBeEnabled();
  });

  it('a job never started is filed under the day the crew logged, also when the first Complete is refused after Start', async () => {
    let first = true;
    answer(() => { if (!first) return done(); first = false; return { data: null, error: { code: 'P0001', message: 'Not enough stock' } }; });
    const reply = mockRpc.getMockImplementation()!;
    // Start stamps now, as the server does.
    mockRpc.mockImplementation((fn: string) => { const r = reply(fn); if (fn === 'start_job') current = { ...current, applied_info: { actual_start_time: new Date().toISOString() } }; return r; });
    const dialog = await openOn(thirtyOfEighty({ job_applied_records: [{ ...logged('p1', 30), application_date: '2026-08-18' }] }), 'scheduled');
    await submitAndConfirm(dialog);
    await waitFor(() => expect(calls('complete_job')).toHaveLength(1));
    expect(sent().sprayed_on).toBe('2026-08-18');
    await box(dialog);
    await submitAndConfirm(dialog);
    await waitFor(() => expect(calls('complete_job')).toHaveLength(2));
    expect(sent(1).sprayed_on).toBe('2026-08-18');
  });

  const daySegment = (dialog: HTMLElement) => within(dialog).findByRole('spinbutton', { name: /^day/i });
  const reopen = async (dialog: HTMLElement) => {
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' })); });
    return openDialog();
  };

  it('Clear entries goes back to the first suggestion, also when a picked date was sent and refused after Start', async () => {
    answer(() => ({ data: null, error: { code: 'P0001', message: 'Not enough stock' } }));
    const reply = mockRpc.getMockImplementation()!;
    mockRpc.mockImplementation((fn: string) => { const r = reply(fn); if (fn === 'start_job') current = { ...current, applied_info: { actual_start_time: '2026-08-19T15:00:00Z' } }; return r; });
    const dialog = await openOn(thirtyOfEighty({ job_applied_records: [{ ...logged('p1', 30), application_date: '2026-08-18' }] }), 'scheduled');
    fireEvent.keyDown(await daySegment(dialog), { key: 'ArrowDown' });
    await submitAndConfirm(dialog);
    await waitFor(() => expect(calls('complete_job')).toHaveLength(1));
    expect(sent().sprayed_on).toBe('2026-08-17');
    const clear = await within(dialog).findByRole('button', { name: 'Clear entries' });
    expect(await daySegment(dialog)).toHaveTextContent('17');
    await act(async () => { fireEvent.click(clear); });
    // The logged day, not the day picked before and not the day this form's own Start stamped.
    expect(await daySegment(dialog)).toHaveTextContent('18');
    const again = await reopen(dialog);
    expect(await daySegment(again)).toHaveTextContent('18');
    // Opened again, the form's first suggestion is what the job says now.
    fireEvent.change(await box(again), { target: { value: '25' } });
    const third = await reopen(again);
    await act(async () => { fireEvent.click(within(third).getByRole('button', { name: 'Clear entries' })); });
    expect(await daySegment(third)).toHaveTextContent('19');
  });

  it('Clear entries goes back to the first suggestion after someone else started the job', async () => {
    answer(done);
    const first = await openOn(thirtyOfEighty({ job_applied_records: [{ ...logged('p1', 30), application_date: '2026-08-18' }] }), 'scheduled');
    fireEvent.change(await box(first), { target: { value: '25' } });
    const dialog = await reopen(first);
    expect(await daySegment(dialog)).toHaveTextContent('18');
    dbStatus = 'in_progress';
    current = { ...current, updated_at: 't3', applied_info: { actual_start_time: '2026-08-19T15:00:00Z' } };
    await submitAndConfirm(dialog);
    await waitFor(async () => expect(await daySegment(dialog)).toHaveTextContent('19'));
    expect(calls('complete_job')).toHaveLength(0);
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Clear entries' })); });
    expect(await daySegment(dialog)).toHaveTextContent('18');
  });

  it('a kept form follows the real start when nobody picked a date', async () => {
    answer(done);
    const dialog = await openOn(thirtyOfEighty({ job_date: '2026-08-16', job_applied_records: [{ ...logged('p1', 30), application_date: '2026-08-16' }] }), 'scheduled');
    expect(await daySegment(dialog)).toHaveTextContent('16');
    // Started meanwhile from the job page or by the crew.
    dbStatus = 'in_progress';
    current = { ...current, updated_at: 't3', applied_info: { actual_start_time: '2026-08-18T15:00:00Z' } };
    const again = await reopen(dialog);
    expect(await daySegment(again)).toHaveTextContent('18');
    await submitAndConfirm(again);
    await waitFor(() => expect(calls('complete_job')).toHaveLength(1));
    expect(sent()).toMatchObject({ sprayed_on: '2026-08-18' });
    expect(sent()).not.toHaveProperty('actual_start_time');
  });

  it('started on an earlier day and sprayed today: today is sent as a day, never as a time', async () => {
    answer(done);
    const dialog = await openOn(thirtyOfEighty({ applied_info: { actual_start_time: '2026-08-17T15:00:00Z' } }), 'in_progress');
    expect(await daySegment(dialog)).toHaveTextContent('17');
    for (const _step of [1, 2]) fireEvent.keyDown(await daySegment(dialog), { key: 'ArrowUp' });
    expect(await daySegment(dialog)).toHaveTextContent('19');
    await submitAndConfirm(dialog);
    await waitFor(() => expect(calls('complete_job')).toHaveLength(1));
    expect(sent().sprayed_on).toBe('2026-08-19');
    expect(sent()).not.toHaveProperty('actual_start_time');
  });

  it('a page left open past midnight sends the day the person confirmed, and the same request again after a lost reply', async () => {
    let first = true;
    answer(() => { if (!first) return done(); first = false; return { data: null, error: { message: 'Failed to fetch' } }; });
    const dialog = await openOn(thirtyOfEighty(), 'scheduled');
    expect(await daySegment(dialog)).toHaveTextContent('19');
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: /Complete Job/ })); });
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Date sprayed: 8/19/2026.');
    who.today = '2026-08-20';
    await act(async () => { fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: /Complete|Confirm|Yes/ })); });
    await waitFor(() => expect(calls('complete_job')).toHaveLength(1));
    expect(sent().sprayed_on).toBe('2026-08-19');
    await submitAndConfirm(dialog);
    await waitFor(() => expect(calls('complete_job')).toHaveLength(2));
    expect(calls('complete_job')[1]).toEqual(calls('complete_job')[0]);
  });

  it('when the computer clock is a day ahead, the server\'s sentence is shown and the job stays open', async () => {
    who.today = '2026-08-20';
    answer(() => ({ data: null, error: { code: '22023', message: 'SPRAYED_ON_FUTURE: the date sprayed (8/20/2026) is still to come. Today is 8/19/2026 in Central time. Check the date on this computer, then enter the day the job was sprayed. Nothing was completed.' } }));
    const dialog = await openOn(thirtyOfEighty({ job_date: '2026-08-20' }), 'in_progress');
    await submitAndConfirm(dialog);
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.stringContaining('Check the date on this computer, then enter the day the job was sprayed.')));
    expect(within(dialog).getByRole('button', { name: /Complete Job/ })).toBeInTheDocument();
  });

  it('a picked date survives Cancel with the banner, and Clear entries puts the suggestion back', async () => {
    answer(done);
    const dialog = await openOn(thirtyOfEighty(), 'scheduled');
    fireEvent.keyDown(await daySegment(dialog), { key: 'ArrowDown' });
    expect(await daySegment(dialog)).toHaveTextContent('18');
    const again = await reopen(dialog);
    expect(await daySegment(again)).toHaveTextContent('18');
    await act(async () => { fireEvent.click(within(again).getByRole('button', { name: 'Clear entries' })); });
    expect(await daySegment(again)).toHaveTextContent('19');
  });

  it('a half-typed date is refused, and is not kept as a date on reopening', async () => {
    answer(done);
    const dialog = await openOn(thirtyOfEighty(), 'scheduled');
    fireEvent.keyDown(await daySegment(dialog), { key: 'Backspace' });
    fireEvent.keyDown(await daySegment(dialog), { key: 'Backspace' });
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: /Complete Job/ })); });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(within(dialog).getByText('Enter the whole date sprayed.')).toBeInTheDocument();
    expect(await daySegment(await reopen(dialog))).toHaveTextContent('19');
  });

  it('closing with half a date goes back to the last whole one chosen, also on a first opening', async () => {
    answer(done);
    const dialog = await openOn(thirtyOfEighty(), 'scheduled');
    const day = await daySegment(dialog);
    const month = await within(dialog).findByRole('spinbutton', { name: /^month/i });
    act(() => day.focus());
    fireEvent.keyDown(day, { key: 'ArrowDown' });
    fireEvent.keyDown(day, { key: 'ArrowDown' });
    expect(await daySegment(dialog)).toHaveTextContent('17');
    act(() => month.focus());
    fireEvent.keyDown(month, { key: 'Backspace' });
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: /Complete Job/ })); });
    expect(within(dialog).getByText('Enter the whole date sprayed.')).toBeInTheDocument();
    const again = await reopen(dialog);
    expect(await daySegment(again)).toHaveTextContent('17');
    await submitAndConfirm(again);
    await waitFor(() => expect(calls('complete_job')).toHaveLength(1));
    expect(sent().sprayed_on).toBe('2026-08-17');
  });

  it.each([
    ['the acres', async (dialog: HTMLElement) => { fireEvent.change(await box(dialog), { target: { value: '25' } }); }],
    ['the date', async (dialog: HTMLElement) => { fireEvent.keyDown(await daySegment(dialog), { key: 'ArrowDown' }); }],
    ['part of the date', async (dialog: HTMLElement) => { fireEvent.keyDown(await daySegment(dialog), { key: 'Backspace' }); fireEvent.keyDown(await daySegment(dialog), { key: 'Backspace' }); }],
    ['the notes', async (dialog: HTMLElement) => { fireEvent.change(dialog.querySelector('textarea')!, { target: { value: 'x' } }); }],
  ])('a form opened for the first time offers Clear entries once %s changed', async (_what, change) => {
    answer(done);
    dbStatus = 'scheduled';
    serveJob(thirtyOfEighty({ job_applied_records: [] }));
    mountAt('/jobs/job-x');
    await screen.findByRole('heading', { name: 'J-0001' });
    const dialog = await openDialog();
    expect(await box(dialog)).toHaveValue('80');
    const clear = () => within(dialog).queryByRole('button', { name: 'Clear entries' });
    expect(clear()).toBeNull();
    await change(dialog);
    await waitFor(() => expect(clear()).toBeInTheDocument());
    expect(within(dialog).queryByText(/entries from your last try/)).toBeNull();
    await act(async () => { fireEvent.click(clear()!); });
    expect(clear()).toBeNull();
    expect(await box(dialog)).toHaveValue('80');
    expect(await daySegment(dialog)).toHaveTextContent('19');
  });

  it('Clear entries after a half-typed date fills the date in again, and Complete goes on', async () => {
    answer(done);
    const dialog = await openOn(thirtyOfEighty(), 'scheduled');
    fireEvent.change(await box(dialog), { target: { value: '25' } });
    const again = await reopen(dialog);
    // One press blanks the 8, so the date the box last held is still the suggested one.
    const month = () => within(again).findByRole('spinbutton', { name: /^month/i });
    fireEvent.keyDown(await month(), { key: 'Backspace' });
    expect(await month()).not.toHaveTextContent('8');
    await act(async () => { fireEvent.click(within(again).getByRole('button', { name: 'Clear entries' })); });
    expect(await month()).toHaveTextContent('8');
    expect(await daySegment(again)).toHaveTextContent('19');
    fireEvent.change(await box(again), { target: { value: '30' } });
    await submitAndConfirm(again);
    await waitFor(() => expect(calls('complete_job')).toHaveLength(1));
    expect(sent().sprayed_on).toBe('2026-08-19');
  });

  describe('a weather reply that comes late', () => {
    const boxes = [[/Wind Speed/, '3'], [/Wind Direction/, 'E'], [/Temperature/, '61'], [/Humidity/, '40']] as const;
    const type = (dialog: HTMLElement, which: readonly (typeof boxes)[number][]) => {
      for (const [name, value] of which) fireEvent.change(within(dialog).getByLabelText(name), { target: { value } });
    };
    const shown = (dialog: HTMLElement) => boxes.map(([name]) => (within(dialog).getByLabelText(name) as HTMLInputElement).value);
    let reply: () => Promise<void>;
    const pendingLookup = async () => {
      answer(done);
      const other = mockRpc.getMockImplementation()!;
      mockRpc.mockImplementation((fn: string) => (fn === 'get_field_geojson'
        ? Promise.resolve({ data: [{ centroid_geojson: '{"type":"Point","coordinates":[-89,40]}' }], error: null }) : other(fn)));
      let land: (value: unknown) => void = () => {};
      vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => { land = resolve; })));
      reply = () => act(async () => {
        land({ ok: true, json: async () => ({ current: { temperature_2m: 72, relative_humidity_2m: 54, wind_speed_10m: 8, wind_direction_10m: 200 } }) });
      });
      const dialog = await openOn(thirtyOfEighty(), 'scheduled');
      const lookUp = async () => act(async () => { fireEvent.click(await within(dialog).findByRole('button', { name: /current weather/i })); });
      return { dialog, lookUp };
    };
    const dayBefore = async (dialog: HTMLElement) => {
      fireEvent.keyDown(await daySegment(dialog), { key: 'ArrowDown' });
      expect(await daySegment(dialog)).toHaveTextContent('18');
    };
    afterEach(() => { vi.unstubAllGlobals(); });

    it('keeps four typed readings, also when the date then moves', async () => {
      const { dialog, lookUp } = await pendingLookup();
      await lookUp();
      type(dialog, boxes);
      await reply();
      expect(shown(dialog)).toEqual(['3', 'E', '61', '40']);
      await dayBefore(dialog);
      expect(shown(dialog)).toEqual(['3', 'E', '61', '40']);
      await submitAndConfirm(dialog);
      await waitFor(() => expect(calls('complete_job')).toHaveLength(1));
      expect(sent()).toMatchObject({ sprayed_on: '2026-08-18', wind_speed: '3', wind_direction: 'E', temperature: '61', humidity: '40' });
    });

    it('fills only the boxes nobody typed in, and moving the date empties only those', async () => {
      const { dialog, lookUp } = await pendingLookup();
      await lookUp();
      type(dialog, boxes.slice(0, 2));
      await reply();
      expect(shown(dialog)).toEqual(['3', 'E', '72', '54']);
      await dayBefore(dialog);
      await waitFor(() => expect(shown(dialog)).toEqual(['3', 'E', '', '']));
    });

    it('belongs to the day it was looked up, also when the page stays open overnight', async () => {
      const { dialog, lookUp } = await pendingLookup();
      await lookUp();
      await reply();
      who.today = '2026-08-20';
      type(dialog, boxes.slice(0, 1));
      expect(shown(dialog)).toEqual(['3', 'SSW', '72', '54']); // still the 19th, whose weather it is
      fireEvent.keyDown(await daySegment(dialog), { key: 'ArrowUp' });
      expect(await daySegment(dialog)).toHaveTextContent('20');
      await waitFor(() => expect(shown(dialog)).toEqual(['', '', '', '']));
    });

    it('is dropped when the day changed before it came, and says to look again', async () => {
      const { dialog, lookUp } = await pendingLookup();
      await lookUp();
      who.today = '2026-08-20';
      await reply();
      expect(shown(dialog)).toEqual(['', '', '', '']);
      expect(mockToast).toHaveBeenLastCalledWith('info', 'The day changed while the weather was looked up, so it was not filled in. Look it up again or enter it.');
    });

    it('keeps a reading typed back to what it was before the lookup', async () => {
      const { dialog, lookUp } = await pendingLookup();
      type(dialog, boxes);
      await lookUp();
      fireEvent.change(within(dialog).getByLabelText(/Temperature/), { target: { value: '6' } });
      fireEvent.change(within(dialog).getByLabelText(/Temperature/), { target: { value: '61' } });
      await reply();
      expect(shown(dialog)).toEqual(['8', 'SSW', '61', '54']);
    });

    it('is dropped when the form was closed meanwhile', async () => {
      const { dialog, lookUp } = await pendingLookup();
      await lookUp();
      const again = await reopen(dialog);
      type(again, boxes.slice(0, 1));
      await reply();
      expect(shown(again)).toEqual(['3', '', '', '']);
      expect(within(again).getByRole('button', { name: /current weather/i })).toBeEnabled();
    });

    // The route remounts the page for another job; this file mounts it without that key, so the form's own guards are tested.
    const jobB = (applied_info: unknown) => thirtyOfEighty({ id: 'job-b', job_number: 'J-0002', job_fields: [acresField('f1', 'North', 80)], applied_info });
    const moveTo = async (job: Record<string, unknown>, heading: string) => {
      current = job;
      await act(async () => { await router.navigate(`/jobs/${job.id as string}`); });
      await screen.findByRole('heading', { name: heading });
    };
    const formOnScreen = async () => screen.queryByRole('dialog', { name: 'Complete Job' }) ?? openDialog();

    it.each([
      ['nothing saved', null, ['', '', '', '']],
      ['saved weather', { actual_start_time: null, wind_speed: 11, wind_direction: 'N', temperature: 50, humidity: 30 }, ['11', 'N', '50', '30']],
    ])('never reaches another job, with %s there', async (_name, saved, want) => {
      const { dialog, lookUp } = await pendingLookup();
      type(dialog, boxes.slice(0, 1));
      fireEvent.change(within(dialog).getByLabelText(/Actual Gallons/), { target: { value: '12' } });
      await lookUp();
      await moveTo(jobB(saved), 'J-0002');
      await reply();
      const onB = await formOnScreen();
      expect(shown(onB)).toEqual(want);
      expect(within(onB).getByLabelText(/Actual Gallons/)).toHaveValue(null);
      expect(mockToast).not.toHaveBeenCalledWith('success', expect.stringContaining('Weather'));
    });

    it('is dropped when the first job is back on screen', async () => {
      const { lookUp } = await pendingLookup();
      const first = current;
      await lookUp();
      await moveTo(jobB(null), 'J-0002');
      await moveTo(first, 'J-0001');
      await reply();
      expect(shown(await formOnScreen())).toEqual(['', '', '', '']);
    });

    it('is not asked for at the place of the last job', async () => {
      await pendingLookup();
      const other = mockRpc.getMockImplementation()!;
      mockRpc.mockImplementation((fn: string) => (fn === 'get_field_geojson' ? new Promise(() => {}) : other(fn)));
      await moveTo({ ...jobB(null), job_fields: [acresField('f2', 'South', 80)], job_applied_records: [] }, 'J-0002');
      const onB = await formOnScreen();
      await within(onB).findByLabelText(/South/);
      expect(within(onB).queryByRole('button', { name: /current weather/i })).toBeNull();
    });

    it('the acres of the last job, read late, do not show on another job', async () => {
      answer(done);
      serveJob(thirtyOfEighty());
      mountAt('/jobs/job-x');
      await screen.findByRole('heading', { name: 'J-0001' });
      const serve = mockFrom.getMockImplementation()!;
      let land: () => void = () => {};
      const gate = new Promise<void>((resolve) => { land = resolve; });
      const late = { data: { ...current }, error: null };
      mockFrom.mockImplementation((table: string) => {
        const chain = serve(table) as Record<string, unknown>;
        if (table === 'jobs') chain.then = (ok: (value: unknown) => unknown, no: (err: unknown) => unknown) => gate.then(() => late).then(ok, no);
        return chain;
      });
      await openDialog();
      mockFrom.mockImplementation(serve);
      await moveTo({ ...jobB(null), job_fields: [acresField('f2', 'South', 60)], job_applied_records: [] }, 'J-0002');
      await act(async () => { land(); await gate; });
      const onB = await formOnScreen();
      expect(await within(onB).findByLabelText(/South/)).toHaveValue('60');
      expect(within(onB).queryByLabelText(/North/)).toBeNull();
    });

    it("is asked for at the form's own first field, also when the page still shows the field it replaced", async () => {
      const { dialog } = await pendingLookup();
      expect(await within(dialog).findByRole('button', { name: 'Use current weather at North' })).toBeInTheDocument();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      current = { ...current, job_fields: [acresField('f2', 'South', 80)], job_applied_records: [] };
      const again = await openDialog();
      await act(async () => { fireEvent.click(await within(again).findByRole('button', { name: 'Use current weather at South' })); });
      expect(calls('get_field_geojson').at(-1)![1]).toEqual({ p_field_id: 'f2' });
      await reply();
      expect(shown(again)).toEqual(['8', 'SSW', '72', '54']);
    });

    it('is taken out when the first field is replaced while the form is open; typed readings stay', async () => {
      const { dialog, lookUp } = await pendingLookup();
      await lookUp();
      type(dialog, boxes.slice(0, 2));
      await reply();
      expect(shown(dialog)).toEqual(['3', 'E', '72', '54']);
      current = { ...current, job_fields: [acresField('f2', 'South', 80)], job_applied_records: [] };
      await submitAndConfirm(dialog);
      await within(dialog).findByLabelText(/South/);
      await waitFor(() => expect(shown(dialog)).toEqual(['3', 'E', '', '']));
      expect(calls('complete_job')).toHaveLength(0);
      expect(mockToast).toHaveBeenCalledWith('info', expect.stringContaining("the job's first field changed"));
    });

    it('is forgotten by Clear entries: readings typed after it stay when the date moves', async () => {
      const { dialog, lookUp } = await pendingLookup();
      await lookUp();
      await reply();
      expect(shown(dialog)).toEqual(['8', 'SSW', '72', '54']);
      const again = await reopen(dialog);
      await act(async () => { fireEvent.click(within(again).getByRole('button', { name: 'Clear entries' })); });
      type(again, boxes);
      await dayBefore(again);
      expect(shown(again)).toEqual(['3', 'E', '61', '40']);
    });
  });

  it("today's weather is taken out when the date moves to an earlier day", async () => {
    answer(done);
    const reply = mockRpc.getMockImplementation()!;
    mockRpc.mockImplementation((fn: string) => (fn === 'get_field_geojson'
      ? Promise.resolve({ data: [{ centroid_geojson: '{"type":"Point","coordinates":[-89,40]}' }], error: null }) : reply(fn)));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({
      current: { temperature_2m: 72, relative_humidity_2m: 54, wind_speed_10m: 8, wind_direction_10m: 200 },
    }) }));
    try {
      const dialog = await openOn(thirtyOfEighty(), 'scheduled');
      await act(async () => { fireEvent.click(await within(dialog).findByRole('button', { name: /current weather/i })); });
      await waitFor(() => expect(within(dialog).getByLabelText(/Temperature/)).toHaveValue(72));
      // One reading corrected by hand: the other three must not stay behind.
      fireEvent.change(within(dialog).getByLabelText(/Wind Speed/), { target: { value: '9' } });
      fireEvent.keyDown(await daySegment(dialog), { key: 'ArrowDown' });
      await waitFor(() => expect(within(dialog).getByLabelText(/Temperature/)).toHaveValue(null));
      for (const name of [/Wind Speed/, /Humidity/]) expect(within(dialog).getByLabelText(name)).toHaveValue(null);
      expect(within(dialog).getByLabelText(/Wind Direction/)).toHaveValue('');
      expect(within(dialog).queryByRole('button', { name: /current weather/i })).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('a job with product and no planned acres is stopped before Start, and says what to enter', async () => {
    who.role = 'sales_rep'; // an admin's cost columns are a second read this file does not serve
    answer(done);
    dbStatus = 'scheduled';
    serveJob(makeJob({
      status: 'scheduled', updated_at: 't1', total_acres: 0, job_fields: [acresField('f1', 'North', 0)], job_applied_records: [],
      job_chemicals: [{ id: 'c1', product_id: 'p1', quantity: 20, unit: 'Gal', rate_per_acre: null, rate_unit: null, sort_order: 0, product: { id: 'p1', product_name: 'Typed amount' } }],
    }));
    mountAt('/jobs/job-x');
    await screen.findByRole('heading', { name: 'J-0001' });
    const dialog = await openDialog();
    fireEvent.change(await box(dialog), { target: { value: '30' } });
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: /Complete Job/ })); });
    expect(within(dialog).getByText(/Enter the planned acres on the job's fields first/)).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect([...calls('start_job'), ...calls('complete_job')]).toHaveLength(0);
  });

  it('a Start refused because someone cancelled the job closes the form and says so', async () => {
    answer(done);
    const reply = mockRpc.getMockImplementation()!;
    mockRpc.mockImplementation((fn: string) => {
      if (fn !== 'start_job') return reply(fn);
      dbStatus = 'cancelled';
      return Promise.resolve({ data: null, error: { code: 'P0001', message: 'Job cannot be started' } });
    });
    const dialog = await openOn(thirtyOfEighty(), 'scheduled');
    await submitAndConfirm(dialog);
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('warning', expect.stringMatching(/cancel/i)));
    expect(calls('complete_job')).toHaveLength(0);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  describe('after completion, planned the 1st', () => {
    const finished = (start: string | null) => makeJob({
      job_date: '2026-08-01', status: 'completed', updated_at: 't9', total_acres: 80, job_fields: [acresField('f1', 'North', 80)],
      applied_info: start ? { actual_start_time: start } : null,
      job_chemicals: [{ id: 'c1', product_id: 'p1', quantity: 20, unit: 'Gal', rate_per_acre: 32, rate_unit: 'fl oz', phi_days: 14, sort_order: 0, product: { id: 'p1', product_name: 'Fourteen day product' } }],
    });
    const show = async (start: string | null, logged: unknown[] = []) => {
      who.role = 'sales_rep'; // an admin's cost columns are a second read this file does not serve
      dbStatus = 'completed';
      serveJob(finished(start));
      const serve = mockFrom.getMockImplementation()!;
      mockFrom.mockImplementation((table: string) => {
        if (table === 'job_applied_records') return buildChain({ data: logged, error: null });
        return table === 'field_crop_history' ? buildChain({ data: [{ harvest_date: '2026-08-15' }], error: null }) : serve(table);
      });
      mountAt('/jobs/job-x');
      await screen.findByRole('heading', { name: 'J-0001' });
      await waitFor(() => expect(mockFrom.mock.calls.some(([table]) => table === 'field_crop_history')).toBe(true));
      await act(async () => {});
    };

    it.each([
      // 14 days from the 1st clears a harvest on the 15th; from the 3rd it does not.
      ['the day sprayed', '2026-08-03T15:00:00Z', true],
      ['the planned day when no start was kept', null, false],
      ['the planned day when the job was started before it', '2026-07-30T15:00:00Z', false],
    ])('the harvest warning counts from %s', async (_name, start, warns) => {
      await show(start);
      if (warns) expect(await screen.findByText(/Harvest 2026-08-15 is inside the 14-day PHI window/)).toBeInTheDocument();
      else expect(screen.queryByText(/inside the 14-day PHI window/)).toBeNull();
    });

    it.each([
      ['a later pass', { applied_acres: null, review_decision: null, job_applied_record_fields: [{ applied_acres: '10' }] }, true],
      ['no later pass that was taken out', { applied_acres: 10, review_decision: 'removed', job_applied_record_fields: [] }, false],
      ['no later entry that holds only weather', { applied_acres: 0, review_decision: null, job_applied_record_fields: [] }, false],
    ])('the harvest warning on a job sprayed over several days counts from %s', async (_name, later, warns) => {
      const pass = (application_date: string, over: object) => ({ application_date, spray_date: null, applied_acres: 40, review_decision: null, job_applied_record_fields: [], ...over });
      await show('2026-08-01T15:00:00Z', [pass('2026-08-05', later), pass('2026-08-01', {})]);
      await waitFor(() => expect(mockFrom.mock.calls.some(([table]) => table === 'job_applied_records')).toBe(true));
      await act(async () => {});
      if (warns) expect(await screen.findByText(/Harvest 2026-08-15 is inside the 14-day PHI window/)).toBeInTheDocument();
      else expect(screen.queryByText(/inside the 14-day PHI window/)).toBeNull();
    });

    /** Harvest dates by season; a season left out is never answered. */
    const harvests = (bySeason: Record<number, string | null>) => {
      const serve = mockFrom.getMockImplementation()!;
      mockFrom.mockImplementation((table: string) => {
        if (table !== 'field_crop_history') return serve(table);
        let seasons: number[] = [];
        const chain = chainShell();
        for (const name of ['in', 'eq']) chain[name] = (column: string, value: number | number[]) => { if (column === 'season') seasons = [value].flat(); return chain; };
        chain.then = (ok: (v: unknown) => unknown) => (seasons.every((s) => s in bySeason)
          ? Promise.resolve({ data: seasons.map((s) => bySeason[s]).filter(Boolean).sort().map((harvest_date) => ({ harvest_date })), error: null }).then(ok)
          : new Promise(() => undefined));
        return chain;
      });
    };

    it.each([
      ['sprayed in the season after', '2026-09-30', '2026-10-02T15:00:00Z', { 2026: null, 2027: '2026-10-10' }],
      ['sprayed in the season before', '2026-10-02', '2026-09-30T15:00:00Z', { 2026: '2026-10-10', 2027: null }],
    ])('the harvest warning reads the seasons of the planned day and the day sprayed: %s', async (_name, job_date, start, bySeason) => {
      who.role = 'sales_rep';
      dbStatus = 'completed';
      serveJob({ ...finished(start), job_date });
      harvests(bySeason);
      mountAt('/jobs/job-x');
      expect(await screen.findByText(/Harvest 2026-10-10 is inside the 14-day PHI window/)).toBeInTheDocument();
    });

    it("the harvest warning never shows another season's harvest while the next one is read", async () => {
      who.role = 'sales_rep';
      dbStatus = 'scheduled';
      serveJob({ ...finished(null), status: 'scheduled', job_date: '2026-08-05' });
      harvests({ 2026: '2026-08-15' }); // the next season is never answered
      mountAt('/jobs/job-x');
      expect(await screen.findByText(/Harvest 2026-08-15 is inside the 14-day PHI window/)).toBeInTheDocument();
      fireEvent.change(screen.getByLabelText('Job Date *'), { target: { value: '2026-10-05' } });
      expect(screen.queryByText(/PHI window/)).toBeNull();
    });

    it('a job ended unsprayed offers no notice', async () => {
      who.role = 'sales_rep';
      dbStatus = 'completed';
      serveJob({ ...finished(null), field_ended_unsprayed_at: '2026-08-03T15:00:00Z' });
      mountAt('/jobs/job-x');
      expect(await screen.findByText('Customer Notifications')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Post-Notification/ })).toBeNull();
    });

    const sendNotice = async () => {
      await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /Post-Notification/ })); });
      const confirm = await screen.findByRole('alertdialog');
      await act(async () => { fireEvent.click(within(confirm).getAllByRole('button').at(-1)!); });
    };
    /** What the server says about who would be told; the rest answers as it did. */
    const told = (farms: Array<Record<string, unknown>> | null) => {
      const serve = mockRpc.getMockImplementation() ?? (() => Promise.resolve({ data: null, error: null }));
      mockRpc.mockImplementation((fn: string, args: unknown) => (fn !== 'preview_job_post_notice' ? serve(fn, args)
        : Promise.resolve(farms ? { data: { farms }, error: null } : { data: null, error: { message: 'down' } })));
    };
    const alpha = { customer_id: 'cust-1', farm_name: 'Farm Alpha', account_number: null, spray_day: '2026-08-02', day_source: 'spray_record', has_email: true, field_ids: null };
    beforeEach(() => told([alpha]));

    it('the window lists each farm with the day the server gives it, not the start day', async () => {
      await show('2026-08-03T15:00:00Z');
      told([alpha, { ...alpha, customer_id: 'cust-2', farm_name: 'Farm Beta', spray_day: '2026-08-05', day_source: 'job_date' }]);
      await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /Post-Notification/ })); });
      const confirm = await screen.findByRole('alertdialog');
      expect(confirm).toHaveTextContent('This emails 2 farms sprayed on job J-0001, the whole job: Farm Alpha (sprayed Aug 2), Farm Beta (sprayed Aug 5).');
      expect(confirm).toHaveTextContent('No spray day is on record for Farm Beta; Aug 5 is used.');
      await act(async () => { fireEvent.click(within(confirm).getAllByRole('button').at(-1)!); });
      await waitFor(() => expect(calls('record_job_post_notifications')).toHaveLength(1));
      expect(JSON.stringify(calls('record_job_post_notifications')[0][1])).not.toMatch(/Farm (Alpha|Beta)|2026-08/);
    });

    it('when the server cannot say who would be told, nothing is sent', async () => {
      await show('2026-08-03T15:00:00Z');
      told(null);
      await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Send Post-Notification' })); }); // read at the button, so no window opens
      await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', "We couldn't check who would be told, so nothing was sent. Try again."));
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(calls('record_job_post_notifications')).toHaveLength(0);
    });

    it.each([
      ['NO_RECIPIENTS: no customer on this job had acres sprayed on its spray record. Nothing was sent.', 'No customer on this job had acres sprayed on its spray record. Nothing was sent.', false, 1],
      ['NO_RECIPIENTS: none of the growers in the first try has sprayed acres any more, so nothing more was sent. Send the notice again to tell any grower who does.',
        'None of the growers in the first try has sprayed acres any more, so nothing more was sent. Send the notice again to tell any grower who does.', false, 1],
      ['APPLICATION_RECORD_BEING_CORRECTED: this job\'s spray record is being corrected.', "Nothing was sent. This job's spray record is being corrected. Finish the correction, then send the notice.", false, 0],
      ['PAGE_ACCESS_DENIED: jobs, field-invoices', 'You do not have access to this page. Ask an administrator if you need access', true, 0],
      ['connection lost', 'Failed to send post-notification', true, 0],
    ])('a notice refused with "%s" says so; only a real failure is reported', async (message, says, reported, newKeys) => {
      await show('2026-08-03T15:00:00Z');
      const { Sentry } = await import('../lib/sentry');
      vi.mocked(Sentry.captureException).mockClear();
      keyResets.record_job_post_notifications.mockClear();
      mockRpc.mockResolvedValue({ data: null, error: { code: 'P0001', message } });
      told([alpha]);
      await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /Post-Notification/ })); });
      const confirm = await screen.findByRole('alertdialog');
      expect(confirm).toHaveTextContent('Farm Alpha (sprayed Aug 2)');
      await act(async () => { fireEvent.click(within(confirm).getAllByRole('button').at(-1)!); });
      await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', says));
      const contexts = vi.mocked(Sentry.captureException).mock.calls.map(([, hint]) => JSON.stringify(hint));
      expect(contexts.some((hint) => hint?.includes('"send_post_notification"'))).toBe(reported);
      // Nobody to tell is a definite answer, so the next try has a new key. A try that failed, or has to wait, keeps its key.
      expect(keyResets.record_job_post_notifications).toHaveBeenCalledTimes(newKeys);
    });

    it.each([
      ['before', 'scheduled', /Pre-Notification/, 'jobs', '0 sent; 1 email(s) failed.'],
      ['after', 'completed', /Post-Notification/, 'jobs, field-invoices', '0 sent. The email service would not send to Farm Alpha. Call them.'],
    ])('a notice %s spraying whose email is refused because the page went off says so, and is not marked as sent', async (_when, status, button, pages, said) => {
      who.role = 'sales_rep';
      dbStatus = status;
      serveJob(makeJob({ status, started_at: '2026-08-03T15:00:00Z', completed_at: '2026-08-03T16:00:00Z' }));
      mountAt('/jobs/job-x');
      await screen.findByRole('heading', { name: 'J-0001' });
      const list = { job_date: '2026-08-01', marked_done: false, no_fields: false, double_entry_fields: [], unlinked_acres: 0, farms: [alpha], split_only_farms: [] };
      mockRpc.mockImplementation(async (name: string) => ({ error: null, data: /^preview_job_/.test(name) ? list : /^record_job_/.test(name) ? {
        job_date: list.job_date, recipients_with_email: 1, recipients_without_email: 0,
        recipients: [{ ...alpha, field_ids: null, email: 'grower@example.invalid', notification_id: 'notice-1', email_idempotency_key: 'notice-key' }],
      } : { success: true } }));
      // The email function's own answer, read by the app's real mail client.
      const refuse = vi.fn(async () => new Response(JSON.stringify({ error: `PAGE_ACCESS_DENIED: ${pages}` }), { status: 403 }));
      vi.stubGlobal('fetch', refuse);
      try {
        const open = await screen.findByRole('button', { name: button });
        await waitFor(() => expect(open).toBeEnabled());
        await act(async () => { fireEvent.click(open); });
        await act(async () => { fireEvent.click(within(await screen.findByRole('alertdialog')).getAllByRole('button').at(-1)!); });
        await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', `${said} You do not have access to this page. Ask an administrator if you need access`));
        expect(refuse).toHaveBeenCalledOnce();
        expect(calls('confirm_job_notification_sent')).toHaveLength(0);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    const alreadySent = { id: 'n-1', job_id: 'job-x', notification_type: 'post', customer_id: 'cust-1', recipient_email: 'a@example.test', status: 'sent',
      sent_at: '2026-08-04T15:00:00Z', created_at: '2026-08-04T15:00:00Z', customer: { farm_name: 'Farm Alpha' } };
    const log = (rows: unknown[]) => {
      const serve = mockFrom.getMockImplementation()!;
      mockFrom.mockImplementation((table: string) => (table === 'job_notifications' ? buildChain({ data: rows, error: null }) : serve(table)));
    };

    it('a notice sent from the invoice while this page was open is seen at the press', async () => {
      await show('2026-08-03T15:00:00Z');
      expect(await screen.findByRole('button', { name: 'Send Post-Notification' })).toBeEnabled();
      log([alreadySent]);
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send Post-Notification' })); });
      expect(await screen.findByRole('alertdialog')).toHaveTextContent('This job already has post-notifications sent to 1 customer.');
    });

    it('one sent while the window was open stops the send, and the window asks again', async () => {
      await show('2026-08-03T15:00:00Z');
      await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Send Post-Notification' })); });
      const first = await screen.findByRole('alertdialog');
      log([alreadySent]);
      await act(async () => { fireEvent.click(within(first).getAllByRole('button').at(-1)!); });
      const again = await screen.findByRole('alertdialog');
      expect(again).toHaveTextContent('Nothing was sent yet: something changed while this window was open.');
      expect(calls('record_job_post_notifications')).toHaveLength(0);
      await act(async () => { fireEvent.click(within(again).getByRole('button', { name: 'Re-send Anyway' })); });
      await waitFor(() => expect(calls('record_job_post_notifications')).toHaveLength(1));
    });

    it('the notice names the job as just read, not as on the form', async () => {
      await show('2026-08-03T15:00:00Z');
      current = { ...current, job_number: 'J-0099' };
      await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /Post-Notification/ })); });
      const confirm = await screen.findByRole('alertdialog');
      expect(confirm).toHaveTextContent('sprayed on job J-0099, the whole job');
      await act(async () => { fireEvent.click(within(confirm).getAllByRole('button').at(-1)!); });
      await waitFor(() => expect(calls('record_job_post_notifications')).toHaveLength(1));
      expect(calls('record_job_post_notifications')[0][1]).toMatchObject({ p_subject: 'Spraying notice for job J-0099' });
    });

    it('a try marked Failed is warned about here too', async () => {
      await show('2026-08-03T15:00:00Z');
      await screen.findByRole('button', { name: 'Send Post-Notification' });
      log([{ ...alreadySent, status: 'failed', sent_at: null }]);
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send Post-Notification' })); });
      expect(await screen.findByRole('alertdialog')).toHaveTextContent('An earlier try to Farm Alpha is marked Failed, but its email may have gone out. Check with them first.');
    });

    it('a job ended unsprayed by someone else since asks for a reload and sends nothing', async () => {
      await show('2026-08-03T15:00:00Z');
      const button = await screen.findByRole('button', { name: 'Send Post-Notification' });
      current = { ...current, field_ended_unsprayed_at: '2026-08-04T15:00:00Z' };
      await act(async () => { fireEvent.click(button); });
      await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'Nothing was sent. This job changed while you had it open: reload the page, then send the notice.'));
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(screen.queryByRole('button', { name: /Post-Notification/ })).toBeNull();
    });

    it('a job that changed after the first email was tried: the result is said, and no "Nothing was sent"', async () => {
      const beta = { ...alpha, customer_id: 'cust-2', farm_name: 'Farm Beta' };
      await show('2026-08-03T15:00:00Z');
      let looks = 0;
      const serve = mockRpc.getMockImplementation()!;
      mockRpc.mockImplementation((fn: string, args: unknown) => {
        if (fn === 'preview_job_post_notice') {
          if (++looks < 4) return Promise.resolve({ data: { farms: [alpha, beta] }, error: null }); // the button, Send, Farm Alpha
          current = { ...current, field_ended_unsprayed_at: '2026-08-04T15:00:00Z' };
          return Promise.resolve({ data: { farms: [alpha] }, error: null });
        }
        return fn !== 'record_job_post_notifications' ? serve(fn, args) : Promise.resolve({ error: null, data: { recipients_with_email: 2, recipients_without_email: 0,
          // Without a server key Farm Alpha's email is refused before it leaves.
          recipients: [alpha, beta].map((f) => ({ ...f, notification_id: `n-${f.customer_id}`, email: 'x@example.test', email_idempotency_key: null })) } });
      });
      await sendNotice();
      await waitFor(() => expect(screen.queryByRole('button', { name: /Post-Notification/ })).toBeNull());
      const said = mockToast.mock.calls.map(([, text]) => String(text));
      expect(said).toContainEqual(expect.stringContaining('The email service would not send to Farm Alpha.'));
      expect(said).toContainEqual(expect.stringContaining('Not tried: Farm Beta, because the list changed.'));
      expect(said.join(' ')).not.toContain('Nothing was sent');
    });

    it('the notice before spraying says when Job Schedule was switched off', async () => {
      who.role = 'sales_rep';
      dbStatus = 'scheduled';
      serveJob(makeJob({ status: 'scheduled' }));
      mountAt('/jobs/job-x');
      await screen.findByRole('heading', { name: 'J-0001' });
      mockRpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'PAGE_ACCESS_DENIED: jobs' } });
      const open = await screen.findByRole('button', { name: /Pre-Notification/ });
      await waitFor(() => expect(open).toBeEnabled());
      await act(async () => { fireEvent.click(open); }); // read at the button, so no window opens
      await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'You do not have access to this page. Ask an administrator if you need access'));
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(calls('record_job_pre_notifications')).toHaveLength(0);
    });
  });
});

describe('JobDetail: the notice log', () => {
  // Row security gives crew no log rows and no error, so an empty answer tells them nothing.
  it.each([
    ['applicator', 'The office can see which notices were sent.', 'No notifications have been sent yet.'],
    ['admin', 'No notifications have been sent yet.', 'The office can see which notices were sent.'],
  ])('an empty log reads right to the %s', async (role, shown, hidden) => {
    who.role = role;
    mockRpc.mockResolvedValue({ data: [], error: null });
    serveJob(makeJob({ status: 'scheduled', applicator_id: 'user-1' }));
    mountAt('/jobs/job-x');
    expect(await screen.findByText(shown)).toBeInTheDocument();
    expect(screen.queryByText(hidden)).not.toBeInTheDocument();
  });
});
