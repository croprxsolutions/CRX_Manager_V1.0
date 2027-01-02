/** JobDetail: "This is Rep A's job" warns a rep before Save and Cancel, and never blocks (Mason, 2026-12-25). */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockFrom, mockRpc, mockToast, read, auth, batch } = vi.hoisted(() => ({
  batch: { on: false },
  mockFrom: vi.fn(), mockRpc: vi.fn(), mockToast: vi.fn(), read: vi.fn(),
  auth: { profile: { id: 'rep-b', role: 'sales_rep', full_name: 'Rep B' }, role: 'sales_rep' },
}));

const CHAIN_METHODS = ['select', 'insert', 'update', 'eq', 'neq', 'gte', 'lte', 'is', 'in', 'range', 'not', 'or', 'order', 'limit', 'single', 'maybeSingle'];
function buildChain(result: { data: unknown; error: unknown }): Record<string, unknown> {
  const self: Record<string, unknown> = {};
  for (const m of CHAIN_METHODS) self[m] = () => self;
  const promise = Promise.resolve(result);
  self.then = promise.then.bind(promise);
  self.catch = promise.catch.bind(promise);
  self.finally = promise.finally.bind(promise);
  return self;
}

vi.mock('../lib/jobOwners', () => ({ readOtherRepJobs: read }));
vi.mock('../lib/jobSourcedFrom', async (orig) => ({
  ...(await (orig() as Promise<object>)),
  get FIELD_SOURCED_FROM_DB_READY() { return batch.on; },
  loadJobStockPath: async () => ({ available: true, path: 'batch' }),
}));
vi.mock('../lib/db', async (orig) => ({
  ...(await (orig() as Promise<object>)),
  supabase: { from: mockFrom, rpc: mockRpc, storage: { from: vi.fn() } },
  supabaseUntyped: { from: mockFrom, rpc: mockRpc },
  checkMutationResult: vi.fn(),
  assertRpcResult: vi.fn((d) => d),
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));
vi.mock('../hooks/usePageMeta', () => ({ usePageMeta: () => {} }));
vi.mock('../hooks/useUnsavedChanges', () => ({ useUnsavedChanges: () => ({ state: 'unblocked', reset: vi.fn(), proceed: vi.fn() }) }));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn(), addBreadcrumb: vi.fn() } }));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));

vi.mock('../components/jobs/FieldWorkReview', async () => {
  const { useContext } = await import('react');
  const { OtherRepWarningContext } = await import('../hooks/useOtherRepWarning');
  return { default: function Panel() {
    const warning = useContext(OtherRepWarningContext);
    return <button onClick={() => warning?.ask(panelWrite)}>Correct job</button>;
  } };
});
const panelWrite = vi.fn();

import JobDetail from './JobDetail';

const JOB = {
  id: 'job-a', job_number: 'J-1001', job_date: '2026-03-01', customer_id: 'cust-1', applicator_id: null, ground_crew_id: null,
  status: 'scheduled', notes: 'As saved', customer: { farm_name: 'Farm Alpha' }, vehicle: null, quote: null, quote_section: null,
  job_fields: [], job_chemicals: [], job_field_shares: [], applied_info: null,
};
const calls = (fn: string) => mockRpc.mock.calls.filter(([name]) => name === fn).map(([, args]) => args as Record<string, unknown>);
const notes = () => screen.getByDisplayValue('As typed');
const press = async (name: RegExp | string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const question = () => screen.queryByText(/Go ahead anyway\?/);

async function openJob(status = 'scheduled') {
  mockFrom.mockImplementation((table: string) => buildChain({ data: table === 'jobs' ? { ...JOB, status } : [], error: null }));
  const router = createMemoryRouter([{ path: '/jobs/:id', element: <JobDetail /> }], { initialEntries: ['/jobs/job-a'] });
  const page = render(<RouterProvider router={router} />);
  await screen.findByRole('heading', { name: 'J-1001' });
  await act(async () => {});
  return page;
}
const typeNotes = () => fireEvent.change(screen.getByDisplayValue('As saved'), { target: { value: 'As typed' } });

beforeEach(() => {
  vi.clearAllMocks();
  batch.on = false;
  auth.role = auth.profile.role = 'sales_rep';
  read.mockResolvedValue({ jobIds: ['job-a'], names: ['Rep A'] });
  mockRpc.mockImplementation(async (fn: string) => {
    if (fn === 'job_edit_version') return { data: { core: 'c', dispatches: [], rev: 'r1' }, error: null };
    if (fn === 'save_job') return { data: null, error: { message: 'Failed to fetch' } };
    if (fn === 'edit_jobs') return { data: { updated: [], cancelled: ['job-a'], deleted: [], skipped: [] }, error: null };
    return { data: null, error: null };
  });
});

describe("another rep's job", () => {
  it('Go ahead saves exactly what an unwarned save sends, and a second save does not ask', async () => {
    auth.role = auth.profile.role = 'admin';
    const { unmount } = await openJob();
    typeNotes();
    await press('Save Changes');
    await waitFor(() => expect(calls('save_job')).toHaveLength(1));
    const unwarned = calls('save_job')[0].p_job_payload as Record<string, unknown>;
    expect(question()).toBeNull();
    unmount();
    mockRpc.mockClear();

    auth.role = auth.profile.role = 'sales_rep';
    await openJob();
    expect(screen.getByText("This is Rep A's job. You can still change it. Only its rep, its applicator, the office or an admin can start or complete it.")).toBeVisible();
    typeNotes();
    await press('Save Changes');
    expect(question()).toHaveTextContent("This is Rep A's job. Go ahead anyway?");
    expect(calls('save_job')).toHaveLength(0);
    await press('Go ahead');
    await waitFor(() => expect(calls('save_job')).toHaveLength(1));
    expect(calls('save_job')[0].p_job_payload).toEqual(unwarned);
    expect(unwarned.notes).toBe('As typed');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save Changes' })).toBeEnabled());
    await press('Save Changes');
    await waitFor(() => expect(calls('save_job')).toHaveLength(2));
    expect(question()).toBeNull();
  });

  it('Go back sends nothing and keeps what was typed', async () => {
    await openJob();
    typeNotes();
    await press('Save Changes');
    await press('Go back');
    expect(question()).toBeNull();
    expect(calls('save_job')).toHaveLength(0);
    expect(notes()).toBeVisible();
  });

  it.each([['scheduled', /Send Pre-Notification/, 'preview_job_pre_notice'], ['completed', /Send Post-Notification/, 'preview_job_post_notice']])(
    'asks before the notice on a %s job looks who would be told', async (status, name, look) => {
      await openJob(status);
      await waitFor(() => expect(screen.getByRole('button', { name })).toBeEnabled());
      await press(name);
      expect(question()).toHaveTextContent("This is Rep A's job. Go ahead anyway?");
      expect(calls(look)).toHaveLength(0);
      await press('Go back');
      expect(calls(look)).toHaveLength(0);
      await press(name);
      await press('Go ahead');
      await waitFor(() => expect(calls(look)).toHaveLength(1));
    });

  it('asks before the Cancel Job question, which still decides', async () => {
    await openJob();
    await press('Cancel Job');
    expect(screen.queryByText(/This action cannot be undone/)).toBeNull();
    await press('Go ahead');
    expect(screen.getByText(/This action cannot be undone/)).toBeVisible();
    expect(calls('edit_jobs')).toHaveLength(0);
    await act(async () => { fireEvent.click(within(screen.getByText(/This action cannot be undone/).closest<HTMLElement>('[role]')!).getByRole('button', { name: 'Cancel Job' })); });
    await waitFor(() => expect(calls('edit_jobs')).toHaveLength(1));
  });

  it('does not say a finished job can still be changed', async () => {
    await openJob('invoiced');
    expect(screen.getByText("This is Rep A's job.")).toBeVisible();
    expect(screen.queryByText(/You can still change it/)).toBeNull();
  });

  it("asks before the work review's changes on a closed job", async () => {
    batch.on = true;
    await openJob('completed');
    await press('Correct job');
    expect(question()).toHaveTextContent("This is Rep A's job. Go ahead anyway?");
    expect(panelWrite).not.toHaveBeenCalled();
    await press('Go ahead');
    expect(panelWrite).toHaveBeenCalledOnce();
  });
});

it.each([
  ["on the rep's own job", async () => ({ jobIds: [], names: [] })],
  ['when the owner could not be read', async () => { throw new Error('timeout'); }],
  ['while the owner is still being read', () => new Promise(() => {})],
])('saves at once %s', async (_when, answer) => {
  read.mockImplementation(answer);
  await openJob();
  await press('Save Changes');
  await waitFor(() => expect(calls('save_job')).toHaveLength(1));
  expect(question()).toBeNull();
});
