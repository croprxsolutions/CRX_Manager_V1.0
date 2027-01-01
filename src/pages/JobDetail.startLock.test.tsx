/**
 * JobDetail: editing pauses while Start saves and reloads the job (#3804). Harness copied from
 * JobDetail.deletedJob.test.tsx.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const { mockFrom, mockRpc, mockToast, mockNavigate, dirty } = vi.hoisted(() => ({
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
// An ordinary (at-completion) job: these cases predate field sourcing, so its reads stay off here, but for the tank-stock one.
const sourced = vi.hoisted(() => ({ value: false }));
vi.mock('../lib/jobSourcedFrom', async (orig) => ({
  ...(await (orig() as Promise<Record<string, unknown>>)),
  get FIELD_SOURCED_FROM_DB_READY() { return sourced.value; },
}));
vi.mock('../lib/jobStaleEdit', async (orig) => ({
  ...(await (orig() as Promise<Record<string, unknown>>)),
  readJobEditVersion: async () => ({ core: 'v', dispatches: [], rev: 'r' }),
}));
vi.mock('../lib/db', async (orig) => {
  const actual = await (orig() as Promise<Record<string, unknown>>);
  return {
    ...actual,
    supabase: { from: mockFrom, rpc: mockRpc, storage: { from: vi.fn() } },
    supabaseUntyped: { from: mockFrom, rpc: mockRpc },
    checkMutationResult: vi.fn(),
    assertRpcResult: vi.fn((d) => d),
    sanitizeError: vi.fn((e: unknown) => (e as Error)?.message || 'Error'),
  };
});
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: 'user-1', role: 'admin', full_name: 'Test Admin' }, role: 'admin' }),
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
  return { ...actual, todayInBusinessTz: () => '2026-08-19' };
});

/** What the page gives the field work panel of a tank-stock job. The panel has its own tests. */
interface Panel { onRead: (jobId: string, status: string, endedUnsprayed?: boolean) => void; onWritten: (jobId: string, status: string, endedUnsprayed?: boolean) => void }
const panel = vi.hoisted(() => ({ props: null as Panel | null }));
vi.mock('../components/jobs/FieldWorkReview', () => ({ default: (props: Panel) => { panel.props = props; return null; } }));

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

function mountAt(path: string) {
  const router = createMemoryRouter([{ path: '/jobs/:id', element: <JobDetail /> }], { initialEntries: [path] });
  render(<RouterProvider router={router} />);
  return router;
}

// jobsCalls counts page loads. The later job is served from the second load on.
let jobsCalls = 0;
function serveJob(job: Record<string, unknown>, later: Record<string, unknown> = job) {
  jobsCalls = 0;
  mockFrom.mockImplementation((table: string) => {
    if (table === 'jobs') {
      jobsCalls += 1;
      return buildChain({ data: jobsCalls === 1 ? job : later, error: null });
    }
    if (table === 'ground_crews') return buildChain({ data: [{ id: 'crew-1', name: 'Crew One' }], error: null });
    return buildChain({ data: [], error: null });
  });
}


beforeEach(() => {
  vi.clearAllMocks();
  sourced.value = false;
  mockRpc.mockResolvedValue({ data: null, error: null });
});

describe('JobDetail — editing while a job saves (#4401)', () => {
  it('locks the form until the saved job has reloaded, then lets editing resume', async () => {
    serveJob(makeJob({}), makeJob({ notes: 'server notes' }));
    let reply: (v: { data: unknown; error: unknown }) => void = () => {};
    mockRpc.mockImplementation((fn: string) => (fn === 'save_job'
      ? new Promise((resolve) => { reply = resolve; })
      : Promise.resolve({ data: null, error: null })));
    mountAt('/jobs/job-x');
    await screen.findByRole('heading', { name: 'J-0001' });
    const notes = () => screen.getByPlaceholderText('Job notes...') as HTMLTextAreaElement;
    fireEvent.click(await screen.findByRole('button', { name: /Save as worksheet/ }));
    const worksheetTank = () => screen.getByLabelText('Tank capacity (gal)') as HTMLInputElement;
    fireEvent.change(worksheetTank(), { target: { value: '777' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Save Changes/ })); });
    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('save_job', expect.anything()));
    expect(notes().disabled).toBe(true);
    expect(screen.getByRole('button', { name: /Save Changes/ })).toBeDisabled();
    await act(async () => { reply({ data: { job_id: 'job-x' }, error: null }); });
    await waitFor(() => expect(notes().value).toBe('server notes'));
    await waitFor(() => expect(notes().disabled).toBe(false));
    // The separate worksheet draft is untouched by the lock.
    expect(worksheetTank().value).toBe('777');
  });

  it('a refused save unlocks the form and keeps what was typed', async () => {
    serveJob(makeJob({}));
    mockRpc.mockImplementation((fn: string) => Promise.resolve(fn === 'save_job'
      ? { data: null, error: { code: 'P0001', message: 'Refused', details: null, hint: null } } : { data: null, error: null }));
    mountAt('/jobs/job-x');
    await screen.findByRole('heading', { name: 'J-0001' });
    const notes = () => screen.getByPlaceholderText('Job notes...') as HTMLTextAreaElement;
    fireEvent.change(notes(), { target: { value: 'typed' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Save Changes/ })); });
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', expect.any(String)));
    expect(notes().disabled).toBe(false);
    expect(notes().value).toBe('typed');
  });
});

describe('JobDetail — what the field work panel tells the page', () => {
  const CHANGED = 'This job changed while you had it open. Copy anything you typed, then reload.';
  const notes = () => screen.getByPlaceholderText('Job notes...') as HTMLTextAreaElement;
  const open = async (status: string, endedUnsprayedAt: string | null = null) => {
    sourced.value = true;
    panel.props = null;
    serveJob(makeJob({ status, stock_path: 'batch', field_ended_unsprayed_at: endedUnsprayedAt }));
    mountAt('/jobs/job-x');
    await screen.findByRole('heading', { name: 'J-0001' });
    await waitFor(() => expect(panel.props).not.toBeNull());
  };

  it('a read with another status changes nothing: it asks for a reload, and saving, notices and cancelling wait', async () => {
    await open('in_progress');
    fireEvent.change(notes(), { target: { value: 'typed' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel Job' }));
    const loads = jobsCalls;
    await act(async () => { panel.props!.onRead('job-x', 'in_progress'); });
    expect(screen.queryByText(CHANGED)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send Pre-Notification' })).toBeInTheDocument();
    await act(async () => { panel.props!.onRead('job-x', 'completed'); });
    expect(screen.getByText(CHANGED)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    expect(screen.getByText('in progress')).toBeInTheDocument();
    expect(notes().value).toBe('typed');
    expect(screen.queryByRole('button', { name: /Save Changes|Cancel Job|Send Pre-Notification/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(jobsCalls).toBe(loads);
    // A later read that agrees again does not bring back what the page has missed.
    await act(async () => { panel.props!.onRead('job-x', 'in_progress'); });
    expect(screen.getByText(CHANGED)).toBeInTheDocument();
  });

  it('takes the status over from this person’s own write, and the read after it is no surprise, also before the next render', async () => {
    await open('in_progress');
    await act(async () => { panel.props!.onWritten('job-x', 'completed'); panel.props!.onRead('job-x', 'completed'); });
    expect(screen.getByText('completed')).toBeInTheDocument();
    expect(screen.queryByText(CHANGED)).not.toBeInTheDocument();
  });

  const notice = () => screen.queryByRole('button', { name: 'Send Post-Notification' });

  it.each([['Close', false], ['End unsprayed', true]])('after this person’s %s the notice button follows at once, without a reload', async (_write, unsprayed) => {
    await open('in_progress');
    const loads = jobsCalls;
    await act(async () => { panel.props!.onWritten('job-x', 'completed', unsprayed); panel.props!.onRead('job-x', 'completed', unsprayed); });
    expect(screen.getByText('completed')).toBeInTheDocument();
    expect(notice() === null).toBe(unsprayed);
    expect(screen.queryByText(CHANGED)).not.toBeInTheDocument();
    expect(jobsCalls).toBe(loads);
  });

  it('follows a finished correction that puts acres back or takes the last out; invoices and sending back leave that as it is', async () => {
    await open('completed', '2026-08-03T15:00:00Z');
    const write = (status: string, unsprayed: boolean, sent?: boolean) => act(async () => {
      panel.props!.onWritten('job-x', status, sent); panel.props!.onRead('job-x', status, unsprayed);
    });
    expect(notice()).not.toBeInTheDocument();
    await write('completed', false, false);
    expect(notice()).toBeInTheDocument();
    await write('invoiced', false);
    expect(notice()).toBeInTheDocument();
    await write('completed', false);
    expect(notice()).toBeInTheDocument();
    await write('completed', true, true);
    expect(notice()).not.toBeInTheDocument();
    expect(screen.queryByText(CHANGED)).not.toBeInTheDocument();
  });

  it('someone else’s correction that changed whether anything was sprayed asks for a reload, and no notice goes out', async () => {
    await open('completed');
    expect(await screen.findByRole('button', { name: 'Send Post-Notification' })).toBeInTheDocument();
    // Not known is not a change.
    await act(async () => { panel.props!.onRead('job-x', 'completed', undefined); });
    expect(screen.queryByText(CHANGED)).not.toBeInTheDocument();
    await act(async () => { panel.props!.onRead('job-x', 'completed', true); });
    expect(screen.getByText(CHANGED)).toBeInTheDocument();
    expect(notice()).not.toBeInTheDocument();
  });

  it.each([['the same', makeJob({ stock_path: 'batch', status: 'completed' })], ['another day', makeJob({ stock_path: 'batch', status: 'completed', job_date: '2026-08-21' })]])(
    'the notice after a Close goes out only while the saved job still has the day on screen (%s)', async (what, saved) => {
      await open('in_progress');
      await act(async () => { panel.props!.onWritten('job-x', 'completed', false); });
      const serve = mockFrom.getMockImplementation()!;
      mockFrom.mockImplementation((table: string) => (table === 'jobs' ? buildChain({ data: saved, error: null })
        : table === 'application_records' || table === 'app_settings' ? buildChain({ data: null, error: null }) : serve(table)));
      const farm = { customer_id: 'cust-1', farm_name: 'Farm Alpha', account_number: null, spray_day: '2026-08-02', day_source: 'spray_record', has_email: false, field_ids: null };
      mockRpc.mockImplementation((fn: string) => Promise.resolve({ error: null, data: fn === 'preview_job_post_notice' ? { farms: [farm] }
        : { success: true, recipients_with_email: 0, recipients_without_email: 1, recipients: [{ ...farm, notification_id: 'n-1', email: null, email_idempotency_key: null }] } }));
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send Post-Notification' })); });
      const confirm = await screen.findByRole('alertdialog');
      await act(async () => { fireEvent.click(within(confirm).getAllByRole('button').at(-1)!); });
      const recorded = () => mockRpc.mock.calls.filter(([fn]) => fn === 'record_job_post_notifications').length;
      if (what === 'the same') {
        await waitFor(() => expect(recorded()).toBe(1));
        expect(screen.queryByText(CHANGED)).not.toBeInTheDocument();
      } else {
        expect(await screen.findByText(CHANGED)).toBeInTheDocument();
        expect(mockToast).toHaveBeenCalledWith('error', expect.stringMatching(/^Nothing was sent/));
        expect(recorded()).toBe(0);
        expect(notice()).not.toBeInTheDocument();
      }
    });

  it('ignores a late answer or read of another job', async () => {
    await open('in_progress');
    await act(async () => { panel.props!.onWritten('job-other', 'invoiced'); panel.props!.onRead('job-other', 'completed'); });
    expect(screen.getByText('in progress')).toBeInTheDocument();
    expect(screen.queryByText(CHANGED)).not.toBeInTheDocument();
  });
});

describe('JobDetail — editing while Start saves (#3804)', () => {
  it('pauses editing until the started job has reloaded, then lets it resume', async () => {
    serveJob(makeJob({}), makeJob({ status: 'in_progress', notes: 'server notes' }));
    let replyToStart: (v: { data: unknown; error: unknown }) => void = () => {};
    mockRpc.mockImplementation((fn: string) => (fn === 'start_job'
      ? new Promise((resolve) => { replyToStart = resolve; })
      : Promise.resolve({ data: null, error: null })));
    mountAt('/jobs/job-x');
    await screen.findByRole('heading', { name: 'J-0001' });
    const notes = () => screen.getByPlaceholderText('Job notes...') as HTMLTextAreaElement;
    expect(notes().disabled).toBe(false);
    // An open loader worksheet editor keeps its own draft, saved separately from the job.
    fireEvent.click(await screen.findByRole('button', { name: /Save as worksheet/ }));
    const worksheetTank = () => screen.getByLabelText('Tank capacity (gal)') as HTMLInputElement;
    fireEvent.change(worksheetTank(), { target: { value: '777' } });

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Start Job/ })); });
    expect(mockRpc).toHaveBeenCalledWith('start_job', expect.objectContaining({ p_job_id: 'job-x' }));
    // Start is still saving: nothing on the form can be changed, so nothing can be lost.
    expect(notes().disabled).toBe(true);
    expect((screen.getByLabelText('Ground crew') as HTMLSelectElement).disabled).toBe(true);
    // Complete Job waits too: its dialog's weather and notes would be replaced by Start's reload.
    expect((screen.getByRole('button', { name: /Complete Job/ }) as HTMLButtonElement).disabled).toBe(true);
    // ...and the worksheet editor keeps its draft.
    expect(worksheetTank().value).toBe('777');

    await act(async () => { replyToStart({ data: { success: true }, error: null }); });
    await waitFor(() => expect(notes().value).toBe('server notes'));
    expect(mockToast).toHaveBeenCalledWith('success', 'Job started');
    await waitFor(() => expect(notes().disabled).toBe(false));
    expect((screen.getByRole('button', { name: /Complete Job/ }) as HTMLButtonElement).disabled).toBe(false);
    expect(worksheetTank().value).toBe('777');
    fireEvent.change(notes(), { target: { value: 'typed after start' } });
    expect(notes().value).toBe('typed after start');
    expect(dirty.value).toBe(true);
  });

  it('a refused Start unlocks the form', async () => {
    serveJob(makeJob({}));
    mockRpc.mockImplementation((fn: string) => Promise.resolve(fn === 'start_job'
      ? { data: null, error: { code: 'P0001', message: 'Job is not scheduled', details: null, hint: null } }
      : { data: null, error: null }));
    mountAt('/jobs/job-x');
    await screen.findByRole('heading', { name: 'J-0001' });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Start Job/ })); });
    expect(mockToast).toHaveBeenCalledWith('error', 'Job is not scheduled');
    const notes = screen.getByPlaceholderText('Job notes...') as HTMLTextAreaElement;
    expect(notes.disabled).toBe(false);
    expect(notes.value).toBe('saved notes');
  });
});
