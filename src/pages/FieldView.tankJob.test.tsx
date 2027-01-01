/** My Day on a tank-stock job: it opens the work entry page, never Start or Complete; ordinary jobs keep theirs. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const H = vi.hoisted(() => ({
  toast: vi.fn(), completeJob: vi.fn(), untypedRpc: vi.fn(), role: 'applicator', denied: [] as string[], status: 'in_progress', mine: true, dispatch: 'dispatched', online: true, startError: null as unknown, tank: [] as string[],
}));

/** The office asks for the jobs with stock_path 'batch'; every other filter is ignored. */
const reply = (given: unknown[] = []) => {
  let rows = given;
  const chain: object = new Proxy({}, {
    get: (_target, prop) => (prop === 'then'
      ? (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => Promise.resolve({ data: rows, error: null, count: rows.length }).then(resolve, reject)
      : (...args: unknown[]) => { if (prop === 'eq' && args[0] === 'stock_path') rows = H.tank.map((id) => ({ id })); return chain; }),
  });
  return chain;
};
const row = (n: number) => ({
  dispatch_id: `d${n}`, job_field_id: `jf${n}`, job_id: `job-${n}`, job_number: `J-10${n}`, job_status: H.status, job_date: null, field_id: `f${n}`,
  dispatch_status: H.dispatch, assignee_kind: 'applicator', applicator_id: 'user-1', crew_id: null, assignee_name: 'A', field_name: 'North 40',
  customer_name: 'Big Farm', location_acres: 40, job_applied_acres: 0, job_total_acres: 40, job_updated_at: '2026-12-10T16:00:00.123456+00:00',
});

vi.mock('../lib/db', async () => ({
  ...(await vi.importActual<typeof import('../lib/db')>('../lib/db')),
  supabase: {
    from: (table: string) => reply(/^jobs/.test(table) && H.mine ? [{ id: 'job-1' }, { id: 'job-2' }] : []),
    rpc: (name: string, params: unknown) => name === 'complete_job' ? H.completeJob(params) : name === 'start_job' ? Promise.resolve({ data: null, error: H.startError }) : reply(name === 'get_dispatched_list' ? [row(1), row(2)] : []),
  },
  supabaseUntyped: { rpc: H.untypedRpc },
}));
vi.mock('../lib/offlineQueue', async () => ({
  ...(await vi.importActual<typeof import('../lib/offlineQueue')>('../lib/offlineQueue')), getQueuedJobCompletionIds: async () => new Set(),
}));
vi.mock('../hooks/useOnlineStatus', () => ({ useOnlineStatus: () => H.online }));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../hooks/usePageMeta', () => ({ usePageMeta: vi.fn() }));
vi.mock('../contexts/AuthContext', () => {
  const profile = { id: 'user-1', full_name: 'A' };
  return { useAuth: () => ({ profile, role: H.role, deniedPages: H.denied }) };
});
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));
vi.mock('../components/map/CRXMap', () => ({ default: () => <div /> }));
vi.mock('../components/map/FieldBoundaryLayer', () => ({ default: () => <div /> }));

import FieldView from './FieldView';

/** Job 1 is the tank-stock job, job 2 an ordinary one. */
const tankJobs = (ids: string[]) => {
  H.tank = ids;
  H.untypedRpc.mockImplementation(async (name: string, args?: { p_job_id: string }) => {
    if (name !== 'get_field_job_work') throw new Error(`My Day must not read ${name}`);
    return ids.includes(args!.p_job_id) ? { data: { job_id: args!.p_job_id }, error: null } : { data: null, error: { message: 'FIELD_WORK_BATCH_ONLY: Work entries are only available for batch jobs.' } };
  });
};
const card = (n: number) => within(screen.getByRole('button', { name: new RegExp(`J-10${n}`) }).parentElement!);
const show = async () => { render(<MemoryRouter><FieldView /></MemoryRouter>); await screen.findByText('J-101'); };

beforeEach(() => { vi.clearAllMocks(); Object.assign(H, { role: 'applicator', denied: [], status: 'in_progress', mine: true, dispatch: 'dispatched', online: true }); tankJobs(['job-1']); });
afterEach(cleanup);

describe('My Day: tank-stock jobs', () => {
  it.each([['in_progress', 'Complete Job'], ['scheduled', 'Start Job']])('a %s one opens its work entries; the ordinary job keeps %s', async (status, button) => {
    H.status = status;
    await show();
    expect(await card(1).findByRole('link', { name: 'Record Field Work' })).toHaveAttribute('href', '/applicator-phone?job=job-1');
    expect(card(1).queryByRole('button', { name: button })).not.toBeInTheDocument();
    expect(card(2).getByRole('button', { name: button })).toBeInTheDocument();
    expect(card(2).queryByRole('link')).not.toBeInTheDocument();
  });

  it('opens the work entries of another applicator\'s job for an applicator sent to it', async () => {
    H.mine = false;
    await show();
    expect(await card(1).findByRole('link', { name: 'Record Field Work' })).toHaveAttribute('href', '/applicator-phone?job=job-1');
  });

  it('gives no button that leads nowhere once their assignment is finished, to the office, or to someone who may not open the page', async () => {
    Object.assign(H, { mine: false, dispatch: 'completed' });
    await show();
    expect(await card(1).findByText(/Your part of this job is finished/)).toBeInTheDocument();
    expect(card(1).queryByRole('link')).not.toBeInTheDocument();
    cleanup();
    Object.assign(H, { mine: false, role: 'admin', dispatch: 'dispatched' });
    await show();
    expect(await card(1).findByText(/The applicator records the spraying/)).toBeInTheDocument();
    expect(card(1).queryByRole('link', { name: 'Record Field Work' })).not.toBeInTheDocument();
    cleanup();
    // An admin may be a job's applicator, but the database files a work entry only under an applicator's name.
    Object.assign(H, { mine: true });
    await show();
    expect(await card(1).findByRole('link', { name: 'Open the job' })).toHaveAttribute('href', '/jobs/job-1');
    expect(card(1).queryByRole('link', { name: 'Record Field Work' })).not.toBeInTheDocument();
    cleanup();
    Object.assign(H, { mine: true, role: 'sales_rep' });
    await show();
    expect(await card(1).findByRole('link', { name: 'Open the job' })).toHaveAttribute('href', '/jobs/job-1');
    expect(card(1).queryByRole('link', { name: 'Record Field Work' })).not.toBeInTheDocument();
  });

  it('says to connect first without signal, as the work entry page keeps no copy on the phone', async () => {
    H.online = false;
    await show();
    expect(await card(1).findByText('Connect to the internet to record field work.')).toBeInTheDocument();
    expect(card(1).queryByRole('link')).not.toBeInTheDocument();
  });

  it('a refused Start closes its question and mends the card', async () => {
    Object.assign(H, { status: 'scheduled', startError: { code: 'P0001', message: 'BATCH_JOB_START_FORBIDDEN: This job takes stock in batches' } });
    tankJobs([]);
    await show();
    fireEvent.click(card(1).getByRole('button', { name: 'Start Job' }));
    const confirm = await screen.findByRole('alertdialog');
    tankJobs(['job-1']);
    await act(async () => { fireEvent.click(within(confirm).getByRole('button', { name: /Start/ })); });
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('error', expect.stringMatching(/it is not started here/)));
    expect(await screen.findByRole('link', { name: 'Record Field Work' })).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('keeps every button when the tank jobs could not be read, and then a refusal says the true reason and mends the card', async () => {
    H.untypedRpc.mockResolvedValue({ data: null, error: { message: 'Failed to fetch' } });
    H.completeJob.mockResolvedValue({ data: null, error: { code: 'P0001', message: 'Not authorized to complete this job' }, status: 400 });
    await show();
    fireEvent.click(card(1).getAllByRole('button', { name: 'Complete Job' })[0]);
    await screen.findByRole('heading', { name: 'Complete Job' });
    fireEvent.click(card(1).getAllByRole('button', { name: 'Complete Job' }).at(-1)!);
    const confirm = await screen.findByRole('alertdialog');
    tankJobs(['job-1']);
    await act(async () => { fireEvent.click(within(confirm).getByRole('button', { name: 'Complete' })); });
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('error', expect.stringMatching(/takes its stock from the tank/)));
    expect(await screen.findByRole('link', { name: 'Record Field Work' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Complete Job' })).not.toBeInTheDocument();
  });
});
