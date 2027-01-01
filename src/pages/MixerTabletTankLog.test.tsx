import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FieldLoad, MixInput, MixableJob } from '../components/field-app/mixerTabletApi';

const api = vi.hoisted(() => ({ loadFieldLoad: vi.fn(), loadMixableJobs: vi.fn(), loadJobLoads: vi.fn() }));
vi.mock('../components/field-app/mixerTabletApi', async (importOriginal) => ({
  ...(await importOriginal<object>()), ...api,
  loadRigs: async () => [], loadWarehouses: async () => [], loadProducts: async () => [], loadMixerNames: async () => [],
}));
const toast = vi.hoisted(() => vi.fn());
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'u1' } }) }));
const rpc = vi.hoisted(() => vi.fn());
vi.mock('../lib/db', () => ({
  supabase: {}, supabaseUntyped: { rpc },
  assertRpcResult: <T,>(data: T) => { if (data == null) throw new Error('empty reply'); return data; },
}));

import MixerTablet from './MixerTablet';

const jobId = '11111111-2222-4333-8444-555555555555';
const id = 'abcdef12-0000-4000-8000-000000000000';
const input = { product_id: 'p1', product_name: 'Weedout', amount: 12.5, unit: 'gal', source_label: null, warehouse: 'Main' } as MixInput;
const load = (over: Partial<FieldLoad> = {}): FieldLoad => ({
  load_id: id, vehicle_id: 'v1', vehicle_name: 'Rig 1', mixed_by_name: 'Sam', confirmed_at: '2026-12-05T16:00:00Z', finished_gallons: 400,
  water_gallons: 380, carried_in_gallons: 0, leftover_gallons: null, leftover_disposition: null, current_revision_id: 'r1', requires_review: false,
  review_flags: [], jobs: [{ job_id: jobId, job_number: 'J-1', customer_name: 'Acme', field_names: [] }],
  revisions: [{ revision_id: 'r1', revision_number: 1, kind: 'confirm', reason: null, created_at: '', inputs: [input] }], carried_in_mix: [], ...over,
});
const corrected = load({
  leftover_disposition: 'to_tote', leftover_gallons: 20, current_revision_id: 'r2',
  revisions: [...load().revisions, { revision_id: 'r2', revision_number: 2, kind: 'correct', reason: 'Typo', created_at: '', inputs: [input] }],
});
const job: MixableJob = {
  job_id: jobId, job_number: 'J-1', customer_name: 'Acme', field_names: [], rig_id: null, rig_name: null, planned_acres: 40, acres_sprayed_to_date: 0,
  acres_left: 40, latest_mix: [], rig_last_load: null, carried_leftover_gallons: null,
};
const open = (path: string) => render(
  <MemoryRouter initialEntries={[path]}>
    <Routes><Route path="/mixer" element={<MixerTablet />} /><Route path="/jobs/:id" element={<p>Job page</p>} /></Routes>
  </MemoryRouter>,
);

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset()); toast.mockReset(); rpc.mockReset(); localStorage.clear(); sessionStorage.clear();
  api.loadMixableJobs.mockResolvedValue([job]);
});

describe('MixerTablet tank log', () => {
  it('shows a recorded amount as it was saved, and rounds only the carried-in estimate', async () => {
    api.loadJobLoads.mockResolvedValue([{ load_id: id, confirmed_at: load().confirmed_at }]);
    api.loadFieldLoad.mockResolvedValue(load({ carried_in_gallons: 50, carried_in_mix: [{ ...input, amount: 1.23456 }],
      revisions: [{ ...load().revisions[0], inputs: [{ ...input, amount: 12.345 }] }] }));
    open('/mixer');
    fireEvent.click(await screen.findByRole('button', { name: 'All loads' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('Weedout 12.345 gal')).toBeInTheDocument();
    expect(within(dialog).getByText('Carried-in mix (estimate): Weedout: 1.235 gal')).toBeInTheDocument();
  });

  const otherTank = 'bbbbbb12-0000-4000-8000-000000000000';
  /** The mixer on a linked tank whose read is still on its way, with links to elsewhere beside it. */
  async function openPending() {
    const reads: Record<string, { answer: (value: FieldLoad) => void; fail: (error: Error) => void }> = {};
    api.loadFieldLoad.mockImplementation((which: string) => new Promise((answer, fail) => { reads[which] = { answer, fail }; }));
    render(
      <MemoryRouter initialEntries={[`/mixer?load=${id}&job=${jobId}`]}>
        <Link to="/orders">Orders</Link><Link to={`/mixer?load=${otherTank}&job=${jobId}`}>Other tank</Link>
        <Routes>
          <Route path="/mixer" element={<MixerTablet />} /><Route path="/jobs/:id" element={<p>Job page</p>} /><Route path="/orders" element={<p>Orders page</p>} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => expect(reads[id]).toBeDefined());
    return reads;
  }

  it('a tank read that fails after the mixer went to another page does not take them back to the job', async () => {
    const reads = await openPending();
    fireEvent.click(screen.getByRole('link', { name: 'Orders' }));
    expect(await screen.findByText('Orders page')).toBeInTheDocument();
    await act(async () => { reads[id].fail(new Error('FIELD_LOAD_ALREADY_INVOICED')); });
    expect(screen.getByText('Orders page')).toBeInTheDocument();
    expect(toast).not.toHaveBeenCalled();
  });

  it.each([
    ['fails', (read: { fail: (error: Error) => void }) => read.fail(new Error('FIELD_LOAD_ALREADY_INVOICED'))],
    ['answers', (read: { answer: (value: FieldLoad) => void }) => read.answer(load())],
  ])('a link to another tank opens that one, also when the first read %s late', async (_name, settle) => {
    const reads = await openPending();
    fireEvent.click(screen.getByRole('link', { name: 'Other tank' }));
    await waitFor(() => expect(reads[otherTank]).toBeDefined());
    await act(async () => { settle(reads[id]); });
    await act(async () => { reads[otherTank].answer(load({ load_id: otherTank })); });
    expect(await screen.findByText(/Mark the tank “Tank BBBBBB”/)).toBeInTheDocument();
    expect(toast).not.toHaveBeenCalled();
  });

  it.each([
    ['fails', (read: { fail: (error: Error) => void }) => read.fail(new Error('FIELD_LOAD_ALREADY_INVOICED'))],
    ['answers', (read: { answer: (value: FieldLoad) => void }) => read.answer(load())],
  ])('two tanks tapped one after the other: the last one opens, also when the first read %s before it', async (_name, settle) => {
    const reads: Record<string, { answer: (value: FieldLoad) => void; fail: (error: Error) => void }> = {};
    api.loadFieldLoad.mockImplementation((which: string) => new Promise((answer, fail) => { reads[which] = { answer, fail }; }));
    api.loadMixableJobs.mockResolvedValue([{ ...job, rig_last_load: load() }, { ...job, job_id: otherTank, job_number: 'J-2', rig_last_load: load({ load_id: otherTank }) }]);
    open('/mixer');
    const [first, second] = await screen.findAllByRole('button', { name: 'Latest load' });
    // Both taps land before the screen is drawn again.
    act(() => { first.click(); second.click(); });
    await act(async () => { settle(reads[id]); });
    expect(screen.queryByText(/Mark the tank/)).not.toBeInTheDocument();
    expect(toast).not.toHaveBeenCalled();
    await act(async () => { reads[otherTank].answer(load({ load_id: otherTank })); });
    expect(await screen.findByText(/Mark the tank “Tank BBBBBB”/)).toBeInTheDocument();
  });

  it('a leftover saved as the mixer goes back is still told, and the list stays', async () => {
    api.loadFieldLoad.mockResolvedValue(load());
    let answer: (reply: object) => void = () => {};
    rpc.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    open(`/mixer?load=${id}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Ran dry' }));
    const save = screen.getByRole('button', { name: 'Save leftover' });
    const back = screen.getByRole('button', { name: 'Back to jobs' });
    act(() => { save.click(); back.click(); });
    await act(async () => { answer({ data: { success: true }, error: null }); });
    await waitFor(() => expect(toast).toHaveBeenCalledWith('success', 'Leftover saved.'));
    expect(screen.getByRole('button', { name: 'All loads' })).toBeEnabled();
    expect(screen.queryByText(/Mark the tank/)).not.toBeInTheDocument();
  });

  it('a link to another tank replaces the tank on screen', async () => {
    const reads = await openPending();
    await act(async () => { reads[id].answer(load()); });
    expect(await screen.findByText(/Mark the tank “Tank ABCDEF”/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: 'Other tank' }));
    await waitFor(() => expect(reads[otherTank]).toBeDefined());
    await act(async () => { reads[otherTank].answer(load({ load_id: otherTank })); });
    expect(await screen.findByText(/Mark the tank “Tank BBBBBB”/)).toBeInTheDocument();
  });

  it('other gallons after a lost answer: the tank shows the leftover the first try saved', async () => {
    api.loadFieldLoad.mockResolvedValueOnce(load()).mockResolvedValue(load({ leftover_disposition: 'to_tote', leftover_gallons: 10 }));
    rpc.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue({ data: null, error: { code: 'P0001', message: 'IDEMPOTENCY_INTENT_MISMATCH' } });
    open(`/mixer?load=${id}&job=${jobId}`);
    fireEvent.click(await screen.findByRole('button', { name: 'To a tote' }));
    fireEvent.change(screen.getByLabelText('Gallons left'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save leftover' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringMatching(/may not have been saved/)));
    fireEvent.click(screen.getByRole('button', { name: 'Ran dry' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save leftover' }));
    await waitFor(() => expect(toast).toHaveBeenLastCalledWith('info', 'The leftover for this mix was already recorded, so nothing was changed.'));
    expect(screen.getByText(/^Leftover:/)).toHaveTextContent(/10 gal/);
    expect(screen.queryByRole('button', { name: 'Save leftover' })).not.toBeInTheDocument();
    expect(rpc.mock.calls.map(([, sent]) => [sent.p_leftover_gallons, sent.p_disposition])).toEqual([[10, 'to_tote'], [0, 'ran_dry']]);
  });

  it("shows what is in each of a job's tanks, and still opens one that could not be read", async () => {
    const other = 'bbbbbb12-0000-4000-8000-000000000000';
    api.loadJobLoads.mockResolvedValue([{ load_id: id, confirmed_at: load().confirmed_at }, { load_id: other, confirmed_at: load().confirmed_at }]);
    api.loadFieldLoad.mockImplementation(async (which: string) => { if (which === other) throw new Error('FIELD_LOAD_ALREADY_INVOICED'); return load(); });
    open('/mixer');
    fireEvent.click(await screen.findByRole('button', { name: /all loads|loads/i }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('Weedout 12.5 gal')).toBeInTheDocument();
    expect(within(dialog).getByText('Rig 1 · mixed by Sam · 400 gal')).toBeInTheDocument();
    expect(within(dialog).getByText('Leftover not recorded')).toBeInTheDocument();
    expect(await within(dialog).findByText("This tank's details could not be read.")).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Open Tank BBBBBB' })).toBeEnabled();
  });

  it('names what an earlier tank carried in when nothing was added', async () => {
    api.loadJobLoads.mockResolvedValue([{ load_id: id, confirmed_at: load().confirmed_at }]);
    api.loadFieldLoad.mockResolvedValue(load({ carried_in_gallons: 50, carried_in_mix: [{ ...input, amount: 1.5 }],
      revisions: [{ ...load().revisions[0], inputs: [{ ...input, amount: 0 }] }] }));
    open('/mixer');
    fireEvent.click(await screen.findByRole('button', { name: /all loads|loads/i }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('No product added')).toBeInTheDocument();
    expect(within(dialog).getByText('Carried-in mix (estimate): Weedout: 1.5 gal')).toBeInTheDocument();
  });

  it('offers the leftover again after a correction, and not once it is saved', async () => {
    api.loadFieldLoad.mockResolvedValue(corrected);
    rpc.mockResolvedValue({ data: { success: true }, error: null });
    open(`/mixer?load=${id}&job=${jobId}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Record leftover again' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ran dry' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save leftover' }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('record_field_load_leftover', {
      p_load_id: id, p_expected_revision_id: 'r2', p_leftover_gallons: 0, p_disposition: 'ran_dry', p_idempotency_key: expect.any(String),
    }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('success', 'Leftover saved.'));
    expect(screen.queryByRole('button', { name: /leftover/i })).not.toBeInTheDocument();
  });

  const endedJob = { job_id: '99999999-2222-4333-8444-555555555555', job_number: 'J-9', customer_name: 'Acme', field_names: [] };
  it.each([
    ['recorded for the mix it holds now, as after a reload', { ...corrected, leftover_is_current: true }, false],
    ['recorded before the correction', { ...corrected, leftover_is_current: false }, true],
    ['recorded before the correction, with another job on it ended', { ...corrected, leftover_is_current: false, jobs: [endedJob, ...corrected.jobs] }, true],
    ['recorded before the correction, with every job on it ended', { ...corrected, leftover_is_current: false, jobs: [endedJob] }, false],
    ['of a new tank, whose first reply comes before the stamp', { ...load({ leftover_disposition: 'to_tote', leftover_gallons: 20 }), leftover_is_current: false }, false],
  ])('a leftover %s', async (_name, tank, asked) => {
    api.loadFieldLoad.mockResolvedValue(tank);
    open(`/mixer?load=${id}`);
    expect(await screen.findByText(/^Leftover:/)).toHaveTextContent('20 gal');
    expect(screen.queryAllByRole('button', { name: 'Record leftover again' })).toHaveLength(asked ? 1 : 0);
  });

  it.each([
    [undefined, /^This load was corrected\. If its leftover was recorded before the correction, record it again/],
    [false, /^This load was corrected after its leftover was recorded\. Record the leftover again, even if it is the same/],
  ])('says what is known of a corrected tank (leftover_is_current %s)', async (current, words) => {
    api.loadFieldLoad.mockResolvedValue({ ...corrected, leftover_is_current: current });
    api.loadJobLoads.mockResolvedValue([{ load_id: id, confirmed_at: load().confirmed_at }]);
    const first = open(`/mixer?load=${id}`);
    expect(await screen.findByText(words)).toBeInTheDocument();
    first.unmount();
    open('/mixer');
    fireEvent.click(await screen.findByRole('button', { name: 'All loads' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('Leftover: To a tote, 20 gal');
    expect(within(dialog).queryAllByText(/corrected after its leftover was recorded/)).toHaveLength(current === false ? 1 : 0);
  });

  it('what the tank says wins over what was saved here', async () => {
    api.loadFieldLoad.mockResolvedValue({ ...corrected, leftover_is_current: false });
    rpc.mockResolvedValue({ data: { success: true }, error: null });
    open(`/mixer?load=${id}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Record leftover again' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ran dry' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save leftover' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('success', 'Leftover saved.'));
    expect(screen.getByText(/corrected after its leftover was recorded|Record leftover/)).toBeInTheDocument();
  });

  it('the list of loads names only the tank whose leftover is out of date', async () => {
    api.loadJobLoads.mockResolvedValue([{ load_id: id, confirmed_at: load().confirmed_at }, { load_id: otherTank, confirmed_at: load().confirmed_at }]);
    api.loadFieldLoad.mockImplementation(async (which: string) => ({ ...corrected, load_id: which, leftover_is_current: which === otherTank }));
    open('/mixer');
    fireEvent.click(await screen.findByRole('button', { name: 'All loads' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findAllByText('Leftover: To a tote, 20 gal')).toHaveLength(2);
    const [old, ...others] = within(dialog).getAllByText('This tank was corrected after its leftover was recorded. Open it to record the leftover again.');
    expect(others).toHaveLength(0);
    expect(old.closest('li')).toHaveTextContent('Tank ABCDEF');
  });

  it('says to enter a leftover the next tank took as it is shown', async () => {
    api.loadFieldLoad.mockResolvedValue({ ...corrected, leftover_is_current: false });
    rpc.mockResolvedValue({ data: null, error: { code: 'P0001', message: 'FIELD_LOAD_CARRY_ALREADY_TAKEN: a later load already used this carry; leftover details cannot change' } });
    open(`/mixer?load=${id}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Record leftover again' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ran dry' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save leftover' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', 'The next tank already took this leftover, so it cannot change. Enter it the same as shown on this tank. Nothing was saved.'));
  });

  it('sends the same leftover save again after an empty reply, so it cannot count twice', async () => {
    api.loadFieldLoad.mockResolvedValue(corrected);
    rpc.mockResolvedValueOnce({ data: null, error: null }).mockResolvedValue({ data: { success: true }, error: null });
    open(`/mixer?load=${id}&job=${jobId}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Record leftover again' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ran dry' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save leftover' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', 'The leftover may not have been saved. Tap Save leftover again; it will not be counted twice.'));
    fireEvent.click(screen.getByRole('button', { name: 'Save leftover' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('success', 'Leftover saved.'));
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc.mock.calls[1]).toEqual(rpc.mock.calls[0]);
  });

  it('a leftover refused after a lost reply never says nothing was saved', async () => {
    api.loadFieldLoad.mockResolvedValue(corrected);
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'Gateway Timeout' } }).mockResolvedValue({ data: null, error: { code: 'P0001', message: 'INSUFFICIENT_ROLE' } });
    open(`/mixer?load=${id}&job=${jobId}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Record leftover again' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ran dry' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save leftover' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringMatching(/may not have been saved/)));
    fireEvent.click(screen.getByRole('button', { name: 'Save leftover' }));
    await waitFor(() => expect(toast).toHaveBeenLastCalledWith('error', 'Your login cannot mix loads. Ask the office. It is not known whether your earlier try was saved, so ask the office to check this tank.'));
  });

  it('says the leftover is recorded when an earlier try with other gallons was the one saved', async () => {
    api.loadFieldLoad.mockResolvedValue(corrected);
    rpc.mockResolvedValue({ data: null, error: { code: 'P0001', message: 'IDEMPOTENCY_INTENT_MISMATCH' } });
    open(`/mixer?load=${id}&job=${jobId}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Record leftover again' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ran dry' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save leftover' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('info', 'The leftover for this mix was already recorded, so nothing was changed.'));
  });

  it('stops asking when the leftover turns out to be recorded for this mix already', async () => {
    api.loadFieldLoad.mockResolvedValue(corrected);
    rpc.mockResolvedValue({ data: null, error: { code: 'P0001', message: 'This load has changed since you opened it' } });
    open(`/mixer?load=${id}&job=${jobId}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Record leftover again' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ran dry' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save leftover' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('info', expect.stringMatching(/already recorded/)));
    expect(screen.queryByRole('button', { name: /leftover/i })).not.toBeInTheDocument();
  });

  it('a leftover refused because the mix itself changed shows the tank as it is now', async () => {
    api.loadFieldLoad.mockResolvedValueOnce(corrected).mockResolvedValue({ ...corrected, current_revision_id: 'r3', leftover_disposition: 'to_tote', leftover_gallons: 33 });
    rpc.mockResolvedValue({ data: null, error: { code: 'P0001', message: 'This load has changed since you opened it' } });
    open(`/mixer?load=${id}&job=${jobId}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Record leftover again' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ran dry' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save leftover' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', 'This tank has changed since you opened it, so this leftover was not saved. Check the tank, then record its leftover again.'));
    expect(screen.getByText(/^Leftover:/)).toHaveTextContent(/33 gal/);
  });

  it('other gallons after a lost answer, on a tank corrected since: shows that tank and sends the mixer to the office (Sol MED 5)', async () => {
    api.loadFieldLoad.mockResolvedValueOnce(corrected).mockResolvedValue({ ...corrected, current_revision_id: 'r3', leftover_disposition: 'to_tote', leftover_gallons: 33 });
    rpc.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue({ data: null, error: { code: 'P0001', message: 'IDEMPOTENCY_INTENT_MISMATCH' } });
    open(`/mixer?load=${id}&job=${jobId}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Record leftover again' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ran dry' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save leftover' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringMatching(/may not have been saved/)));
    fireEvent.click(screen.getByRole('button', { name: 'Save leftover' }));
    await waitFor(() => expect(toast).toHaveBeenLastCalledWith('error', expect.stringMatching(/^This tank has changed.*ask the office to check it\.$/)));
    expect(screen.getByText(/^Leftover:/)).toHaveTextContent(/33 gal/);
  });

  it('returns to the job when its linked tank cannot be opened, and ignores a link that names no real job', async () => {
    api.loadFieldLoad.mockRejectedValue(new Error('FIELD_LOAD_ALREADY_INVOICED'));
    const first = open(`/mixer?load=${id}&job=${jobId}`);
    expect(await screen.findByText('Job page')).toBeInTheDocument();
    expect(toast).toHaveBeenCalledWith('error', expect.any(String));
    first.unmount();
    api.loadFieldLoad.mockResolvedValue(load());
    open(`/mixer?load=${id}&job=../settings`);
    expect(await screen.findByRole('button', { name: 'Back to jobs' })).toBeInTheDocument();
  });

  it('shows the job list, and asks the database nothing, for a link that names no real tank', async () => {
    open(`/mixer?load=${encodeURIComponent('call this number')}&job=${jobId}`);
    expect(await screen.findByRole('button', { name: /all loads|loads/i })).toBeInTheDocument();
    expect(api.loadFieldLoad).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });

  it("does not offer it on a closed job, where the leftover follows the correction", async () => {
    api.loadMixableJobs.mockResolvedValue([]);
    api.loadFieldLoad.mockResolvedValue(corrected);
    open(`/mixer?load=${id}&job=${jobId}`);
    const back = await screen.findByRole('button', { name: 'Back to the job' });
    expect(screen.queryByRole('button', { name: 'Record leftover again' })).not.toBeInTheDocument();
    fireEvent.click(back);
    expect(await screen.findByText('Job page')).toBeInTheDocument();
    expect(api.loadFieldLoad).toHaveBeenCalledTimes(1);
  });
});
