/** Mixer tablet: "This tank has a job that belongs to Rep A" warns a rep, and never blocks (Mason, 2026-12-25). */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MixableJob, RecipeLine } from '../components/field-app/mixerTabletApi';

const api = vi.hoisted(() => ({
  loadMixableJobs: vi.fn(), loadRecipe: vi.fn(), loadFieldLoad: vi.fn(), confirmLoad: vi.fn(), correctLoad: vi.fn(),
}));
const { toast, read, rpc, auth } = vi.hoisted(() => ({
  toast: vi.fn(), read: vi.fn(), rpc: vi.fn(), auth: { profile: { id: 'rep-b', role: 'sales_rep' } },
}));
vi.mock('../components/field-app/mixerTabletApi', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...api,
  loadRigCarryIn: async () => ({ reason: 'NO_EARLIER_LOAD', gallons: 0, leftover_is_current: null, products: [] }),
  loadRigs: async () => [{ id: 'r1', name: 'Rig 1' }],
  loadWarehouses: async () => [{ id: 'w-main', name: 'Main Warehouse' }],
  loadProducts: async () => [],
  loadMixerNames: async () => ['Sam'],
}));
vi.mock('../lib/jobOwners', () => ({ readOtherRepJobs: read }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../lib/db', () => ({ supabase: {}, supabaseUntyped: { rpc }, assertRpcResult: <T,>(data: T) => data }));

import MixerTablet from './MixerTablet';

const loadId = '33333333-3333-4333-8333-333333333333';
const job = (id: string): MixableJob => ({
  job_id: id, job_number: id.toUpperCase(), customer_name: 'Acme', field_names: ['North'], rig_id: 'r1', rig_name: 'Rig 1',
  planned_acres: 80, acres_sprayed_to_date: 0, acres_left: 40, latest_mix: [], rig_last_load: null, carried_leftover_gallons: null,
});
const line = (jobId: string): RecipeLine => ({
  id: `line-${jobId}`, job_id: jobId, product_id: 'p-1', product_name: 'Herbicide', rate_per_acre: 1, rate_unit: 'gal/ac', unit: 'gal',
  warehouse: 'Main Warehouse', source_label: null, customer_supplied: false, saved_at: null,
});
const input = {
  input_id: 'in-1', product_id: 'p-1', product_name: 'Herbicide', rate_per_acre: 1, rate_unit: 'gal/ac', amount: 10, unit: 'gal', source_label: null,
  customer_supplied: false, warehouse: 'Main Warehouse', warehouse_id: 'w-main', originating_job_id: 'j-1', originating_job_chemical_id: 'line-j-1',
};
const saved = (id = loadId, revision = 'r-1') => ({
  load_id: id, vehicle_id: 'r1', vehicle_name: 'Rig 1', mixed_by_name: 'Sam', confirmed_at: '2026-12-05T10:00:00Z', finished_gallons: 60,
  water_gallons: 20, carried_in_gallons: 0, leftover_gallons: null, leftover_disposition: null, current_revision_id: revision, requires_review: false,
  review_flags: [], carried_in_mix: [], jobs: [{ job_id: 'j-1', job_number: 'J-1', customer_name: 'Acme', field_names: ['North'] }],
  revisions: [{ revision_id: revision, revision_number: revision === 'r-1' ? 1 : 2, kind: 'confirm', reason: null, created_at: '', inputs: [input] }],
});
const lost = new TypeError('Failed to fetch');
const press = async (name: string | RegExp) => {
  await waitFor(() => expect(screen.getByRole('button', { name })).toBeEnabled());
  await act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
};
const question = () => screen.queryByText(/Go ahead anyway\?/);
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

async function fillTank(ids = ['j-1'], listed = ids) {
  api.loadMixableJobs.mockResolvedValue(listed.map(job));
  api.loadRecipe.mockImplementation(async (jobIds: string[]) => jobIds.map(line));
  render(<MemoryRouter><MixerTablet /></MemoryRouter>);
  for (const id of ids) fireEvent.click(await screen.findByLabelText(`Mix for ${id.toUpperCase()}`));
  await press(/mix a load/i);
  await screen.findByLabelText(/Gallons mixed now/);
  type(/Gallons mixed now/, '60');
  type('Water gallons', '20');
  screen.getAllByLabelText('Tank amount').forEach((box) => fireEvent.change(box, { target: { value: '37' } }));
}
async function openTank() {
  api.loadMixableJobs.mockResolvedValue([job('j-1')]);
  api.loadRecipe.mockResolvedValue([line('j-1')]);
  api.loadFieldLoad.mockResolvedValue(saved());
  render(<MemoryRouter initialEntries={[`/mixer?load=${loadId}`]}><MixerTablet /></MemoryRouter>);
  await screen.findByText(/Mark the tank/);
  await act(async () => {});
}

beforeEach(() => {
  Object.defineProperty(navigator, 'locks', { configurable: true, value: {
    request: (_key: string, _options: unknown, run: (lock: object) => Promise<void>) => run({}),
  } });
  localStorage.clear();
  sessionStorage.clear();
  [toast, rpc, ...Object.values(api)].forEach((fn) => fn.mockReset());
  read.mockReset().mockResolvedValue({ jobIds: ['j-1'], names: ['Rep A'] });
  auth.profile = { id: 'rep-b', role: 'sales_rep' };
});

describe("a tank with another rep's job", () => {
  it('Confirm load asks once for the whole tank, sends what was typed, and a retry does not ask again', async () => {
    read.mockResolvedValue({ jobIds: ['j-1', 'j-2'], names: ['Rep A', 'Rep C'] });
    api.confirmLoad.mockRejectedValue(lost);
    await fillTank(['j-1', 'j-2']);
    await press('Confirm load');
    expect(question()).toHaveTextContent("This tank has jobs that belong to Rep A and Rep C. A job that has not started yet starts now. It then bills each field by Field Setup, or to the field's owner, also where another farm was picked by hand. Go ahead anyway?");
    expect(api.confirmLoad).not.toHaveBeenCalled();
    await press('Go ahead');
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringMatching(/Tap Confirm load again/)));
    expect(api.confirmLoad.mock.calls[0][0]).toMatchObject({
      jobIds: ['j-1', 'j-2'], finishedGallons: 60, waterGallons: 20, vehicleId: 'r1', mixedByName: 'Sam', inputs: [{ amount: 37 }, { amount: 37 }],
    });
    await press('Confirm load');
    await waitFor(() => expect(api.confirmLoad).toHaveBeenCalledTimes(2));
    expect(question()).toBeNull();
    expect(api.confirmLoad.mock.calls[1]).toEqual(api.confirmLoad.mock.calls[0]);
  });

  it('Go back confirms nothing and keeps the tank as typed', async () => {
    await fillTank();
    await press('Confirm load');
    await press('Go back');
    expect(question()).toBeNull();
    expect(api.confirmLoad).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/Gallons mixed now/)).toHaveValue('60');
    expect(screen.getByLabelText('Tank amount')).toHaveValue('37');
  });

  it('a retry is not asked about even when the owner was read only after the first try', async () => {
    let answer = (_: unknown) => {};
    read.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    api.confirmLoad.mockRejectedValue(lost);
    await fillTank();
    await press('Confirm load');
    await waitFor(() => expect(api.confirmLoad).toHaveBeenCalledOnce());
    await act(async () => answer({ jobIds: ['j-1'], names: ['Rep A'] }));
    expect(screen.getByText('This tank has a job that belongs to Rep A.')).toBeVisible();
    await press('Confirm load');
    await waitFor(() => expect(api.confirmLoad).toHaveBeenCalledTimes(2));
    expect(question()).toBeNull();
  });

  it('a tank refused for one job asks again when it is mixed for another rep\'s job (Sol MED 2)', async () => {
    read.mockImplementation(async (ids: string[]) => (ids.includes('j-2') ? { jobIds: ['j-2'], names: ['Rep C'] } : { jobIds: [], names: [] }));
    api.confirmLoad.mockRejectedValue({ code: 'P0001', message: 'FIELD_LOAD_RIG_INVALID: select an active rig' });
    api.loadFieldLoad.mockRejectedValue({ code: 'P0001', message: 'FIELD_LOAD_NOT_FOUND' });
    await fillTank(['j-1'], ['j-1', 'j-2']);
    await press('Confirm load');
    await waitFor(() => expect(api.confirmLoad).toHaveBeenCalledOnce());
    await press('Back to jobs');
    fireEvent.click(await screen.findByLabelText('Mix for J-2'));
    if ((screen.getByLabelText('Mix for J-1') as HTMLInputElement).checked) fireEvent.click(screen.getByLabelText('Mix for J-1'));
    await press(/mix a load/i);
    await screen.findByLabelText(/Gallons mixed now/);
    type(/Gallons mixed now/, '60');
    type('Water gallons', '20');
    type('Tank amount', '37');
    await press('Confirm load');
    expect(question()).toHaveTextContent(/^This tank has a job that belongs to Rep C\. A job that has not started yet starts now\./);
    expect(api.confirmLoad).toHaveBeenCalledOnce();
    await press('Go ahead');
    await waitFor(() => expect(api.confirmLoad).toHaveBeenCalledTimes(2));
    // The same unsaved tank, now for the other job.
    expect(api.confirmLoad.mock.calls[1][0]).toMatchObject({ loadId: api.confirmLoad.mock.calls[0][0].loadId, jobIds: ['j-2'] });
  });

  it('Correct load asks before the form opens, and nothing after it asks again', async () => {
    api.correctLoad.mockRejectedValue(lost);
    await openTank();
    expect(screen.getByText('This tank has a job that belongs to Rep A.')).toBeVisible();
    await press('Correct load');
    await press('Go back');
    expect(screen.queryByRole('button', { name: 'Save correction' })).toBeNull();
    await press('Correct load');
    await press('Go ahead');
    type('Tank amount', '12');
    type('Reason for the correction', 'Meter was off');
    await press('Save correction');
    await waitFor(() => expect(api.correctLoad).toHaveBeenCalledOnce());
    await press('Save correction');
    await waitFor(() => expect(api.correctLoad).toHaveBeenCalledTimes(2));
    expect(question()).toBeNull();
    expect(api.correctLoad.mock.calls[1]).toEqual(api.correctLoad.mock.calls[0]);
    expect(api.correctLoad.mock.calls[0].slice(0, 3)).toEqual([loadId, 'r-1', 'Meter was off']);
    expect(api.correctLoad.mock.calls[0][3]).toMatchObject([{ amount: 12, saved_input_id: 'in-1' }]);
  });

  it('Save correction asks when the owner was read only after the form opened, and its retry does not', async () => {
    let answer = (_: unknown) => {};
    read.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    api.correctLoad.mockRejectedValue(lost);
    await openTank();
    await press('Correct load');
    type('Tank amount', '12');
    type('Reason for the correction', 'Meter was off');
    await act(async () => answer({ jobIds: ['j-1'], names: ['Rep A'] }));
    await press('Save correction');
    expect(question()).toHaveTextContent('This tank has a job that belongs to Rep A. Go ahead anyway?');
    await press('Go back');
    expect(api.correctLoad).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Tank amount')).toHaveValue('12');
    expect(screen.getByLabelText('Reason for the correction')).toHaveValue('Meter was off');
    await press('Save correction');
    await press('Go ahead');
    await waitFor(() => expect(api.correctLoad).toHaveBeenCalledOnce());
    expect(api.correctLoad.mock.calls[0].slice(0, 3)).toEqual([loadId, 'r-1', 'Meter was off']);
    await press('Save correction');
    await waitFor(() => expect(api.correctLoad).toHaveBeenCalledTimes(2));
    expect(question()).toBeNull();
  });

  it('a correction sent before the owner was read is not asked about on its retry', async () => {
    let answer = (_: unknown) => {};
    read.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    api.correctLoad.mockRejectedValue(lost);
    await openTank();
    await press('Correct load');
    type('Tank amount', '12');
    type('Reason for the correction', 'Meter was off');
    await press('Save correction');
    await waitFor(() => expect(api.correctLoad).toHaveBeenCalledOnce());
    await act(async () => answer({ jobIds: ['j-1'], names: ['Rep A'] }));
    await press('Save correction');
    await waitFor(() => expect(api.correctLoad).toHaveBeenCalledTimes(2));
    expect(question()).toBeNull();
    expect(api.correctLoad.mock.calls[1]).toEqual(api.correctLoad.mock.calls[0]);
  });

  it('Save leftover asks, keeps what was picked on Go back, and sends it on Go ahead', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'Failed to fetch' } });
    await openTank();
    await press(/tote/i);
    type('Gallons left', '7');
    await press('Save leftover');
    await press('Go back');
    expect(rpc).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Gallons left')).toHaveValue('7');
    await press('Save leftover');
    await press('Go ahead');
    await waitFor(() => expect(rpc).toHaveBeenCalledOnce());
    expect(rpc).toHaveBeenCalledWith('record_field_load_leftover', expect.objectContaining({ p_load_id: loadId, p_leftover_gallons: 7, p_disposition: 'to_tote' }));
    await press('Save leftover');
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(2));
    expect(question()).toBeNull();
    expect(rpc.mock.calls[1]).toEqual(rpc.mock.calls[0]);
  });
});

it.each([
  ["the rep's own jobs", 'sales_rep', async () => ({ jobIds: [], names: [] })],
  ['an admin', 'admin', async () => ({ jobIds: ['j-1'], names: ['Rep A'] })],
  ['an applicator', 'applicator', async () => ({ jobIds: ['j-1'], names: ['Rep A'] })],
  ['an owner that could not be read', 'sales_rep', async () => { throw new Error('timeout'); }],
])('confirms at once for %s', async (_who, role, answer) => {
  auth.profile = { id: 'rep-b', role };
  read.mockImplementation(answer);
  api.confirmLoad.mockRejectedValue(lost);
  await fillTank();
  await press('Confirm load');
  await waitFor(() => expect(api.confirmLoad).toHaveBeenCalledOnce());
  expect(question()).toBeNull();
});
