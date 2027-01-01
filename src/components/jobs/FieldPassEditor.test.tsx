import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const rpc = vi.fn();
const toast = vi.fn();
const peopleRead = vi.fn();
const table = (rows: unknown[]) => {
  const answer = () => Promise.resolve({ data: rows, error: null });
  return { select: () => ({ eq: answer, in: answer }) };
};
/** The tank's current revision and what it holds. */
const tank = vi.hoisted(() => ({ revision: 'V2', amount: 10, fails: false, other: false }));
vi.mock('../../lib/db', () => ({
  supabaseUntyped: {
    rpc: (...args: unknown[]) => rpc(...args),
    from: (name: string) => {
      if (name === 'jobs') return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { created_by: 'boss' }, error: null }) }) }) };
      if (name === 'field_load_jobs') return table(tank.other ? [{ load_id: 'L1' }, { load_id: 'L2' }] : [{ load_id: 'L1' }]);
      if (name === 'field_loads' && tank.fails) return { select: () => ({ in: async () => ({ data: null, error: { message: 'offline' } }) }) };
      // A tank no pass used, whose read fails.
      if (name === 'field_loads' && tank.other) return { select: () => ({ in: async (_: string, ids: string[]) => (ids.includes('L2') ? { data: null, error: { message: 'offline' } }
        : { data: [{ id: 'L1', confirmed_at: '2026-06-01T14:00:00Z', finished_gallons: 400, mixed_by_name: 'Pat', current_revision_id: 'V2', vehicle_id: 'v1' }], error: null }) }) };
      if (name === 'field_loads') return table([{ id: 'L1', confirmed_at: '2026-06-01T14:00:00Z', finished_gallons: 400, mixed_by_name: 'Pat', current_revision_id: tank.revision, vehicle_id: 'v1' }]);
      if (name === 'field_load_inputs') return { select: () => ({ in: () => ({ order: () => ({ range: async () => ({ data: [{ id: 'i1', load_id: 'L1', revision_id: tank.revision, product_name: 'Weedout', input_amount: tank.amount, input_unit: 'gal', stock_amount: tank.amount, stock_unit: 'gal' }], count: 1, error: null }) }) }) }) };
      return table([]);
    },
  },
  assertRpcResult: (data: unknown) => data,
  sanitizeError: () => 'Something went wrong.',
}));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('./passPeople', () => ({ loadPassPeople: () => peopleRead() }));
// The kit's own calendar has its own tests; here it is a plain day box.
vi.mock('../ui/DatePicker', () => ({ default: ({ label, value, onChange }: { label: string; value: string | null; onChange: (day: string) => void }) => (
  <label>{label}<input value={value ?? ''} onChange={(e) => onChange(e.target.value)} /></label>
) }));
// Its own tests: FieldJobBilling.test.tsx.
vi.mock('./FieldJobBilling', () => ({ default: () => null }));

import FieldWorkReview from './FieldWorkReview';

const pass = (over: Record<string, unknown> = {}) => ({
  record_id: 'R1', applicator_id: 'a1', vehicle_id: 'v1', spray_date: '2026-06-01', start_at: '2026-06-01T14:30:00Z', end_at: '2026-06-01T16:00:00Z', entry_source: 'phone',
  entry_version: 3, review_decision: null, review_reason: null, notes: null, applied_acres: 40, carrier_rate_gpa: 10, duplicate: false, created_by: 'a1', crew_member_ids: [],
  field: { field_id: 'F1', field_name: 'North', extra_field: false, extra_field_note: null, acres_left: 0, resume_note: null, rup_values: [] },
  segments: [{ segment_id: 'S1', load_id: 'L1', applied_acres: 40, changed: true, sprayed_revision_id: 'V1', current_revision_id: 'V2' }], ...over,
});
const work = (over: Record<string, unknown> = {}) => ({
  job_id: 'J1', status: 'completed', ready_for_review: false, planned_acres: 60, applied_acres: 40, passes: [pass()], close_blockers: [],
  fields: [{ field_id: 'F1', field_name: 'North', planned_acres: 60, sprayed_acres: 40, closed_acres: 20, acres_left: 0, reported_acres_left: 0, rup_prompts: [{ prompt_id: 'Q1', label: 'Certification' }] }], ...over,
});
const usage = (over: Record<string, unknown> = {}) => ({
  job_id: 'J1', status: 'completed', invoiced: false, products: [], fields: [], flags: [], label_notes: [], label_over: [], label_unchecked: [], ready_reasons: [], open_correction_id: 'C1',
  tanks: [{ load_id: 'L1', confirmed_at: '2026-06-01T14:00:00Z', vehicle_id: 'v1', mixed_by_name: 'Pat', finished_gallons: 400, carried_in_gallons: 0, leftover_gallons: 0, leftover_disposition: 'ran_dry', contents: [], acres_by_job: [] }],
  corrections: [{ id: 'C1', reason: 'x', had_invoice: false, opened_by_name: null, opened_at: '2026-06-03T15:00:00Z', closed_at: null, billable_before: [], billable_after: null, usage_changed: false }], ...over,
});
type Reply = { data?: unknown; error?: { message: string; code?: string } | null };
let workNow: Record<string, unknown>;
let usageNow: Record<string, unknown>;
let readFails = false;
/** Replies to save_field_work_pass, in order. */
let saves: (() => Reply)[] = [];
const onPassSaved = vi.fn();
const show = (over: { isAdmin?: boolean; actorId?: string } = {}) => render(
  <MemoryRouter><FieldWorkReview jobId="J1" actorId={over.actorId ?? 'u1'} isAdmin={over.isAdmin ?? true} hasUnsavedEdits={false} chemicalsLoading={false} shownCustomerId="C1" onWritten={vi.fn()} onRead={vi.fn()} onPassSaved={onPassSaved}
    applicators={[{ id: 'a1', full_name: 'Sam Spray', role: 'applicator' }, { id: 'u1', full_name: 'Olive Office', role: 'admin' }]} vehicles={[{ id: 'v1', vehicle_name: 'Rig 3' }]} /></MemoryRouter>,
);
const PEOPLE = { applicators: [{ id: 'a1', name: 'Sam Spray', detail: null }, { id: 'a9', name: 'Fern Former', detail: 'no longer active' }], crew: [{ id: 'm1', name: 'Casey', detail: 'Crew A' }] };
const saveCalls = () => rpc.mock.calls.filter((c) => c[0] === 'save_field_work_pass').map((c) => c[1]);
const dialog = () => within(screen.getByRole('dialog'));
const openEdit = async () => { fireEvent.click(await screen.findByRole('button', { name: /^Edit pass North/ })); };
const type = (label: string | RegExp, value: string) => fireEvent.change(dialog().getByLabelText(label), { target: { value } });
const choose = async (label: RegExp, option: RegExp) => {
  fireEvent.click(dialog().getByRole('button', { name: label }));
  fireEvent.click(await screen.findByRole('option', { name: option }));
};
const fillMissed = async () => {
  await choose(/Field$/, /North/);
  await choose(/Applicator$/, /Sam Spray/);
  await choose(/Tank$/, /Rig 3/);
  type('Acres sprayed', '12'); type('Gallons per acre', '10');
  type('Start day', '2026-06-02');
  type('Start time (Central)', '10:15 AM');
};

describe('changing a pass on a closed job', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    workNow = work(); usageNow = usage(); readFails = false; saves = []; Object.assign(tank, { revision: 'V2', amount: 10, fails: false, other: false });
    peopleRead.mockResolvedValue(PEOPLE);
    rpc.mockImplementation(async (name: string) => {
      if (name === 'get_field_job_usage') return { data: usageNow, error: null };
      if (name === 'get_field_job_work') return readFails ? { data: null, error: { message: 'FIELD_WORK_AUTH: Sign in again.' } } : { data: workNow, error: null };
      return { data: null, error: null, ...(saves.shift() ?? (() => ({ data: { success: true } })))() };
    });
  });

  it('is offered only while a correction is open, and Edit only to those who may change that pass', async () => {
    usageNow = usage({ open_correction_id: null, corrections: [] });
    const closed = show();
    expect(await screen.findByRole('button', { name: 'Correct job' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Edit pass|missed pass/ })).not.toBeInTheDocument();
    closed.unmount();
    usageNow = usage();
    const other = show({ isAdmin: false });
    expect(await screen.findByRole('button', { name: 'Add a missed pass' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Edit pass/ })).not.toBeInTheDocument();
    other.unmount();
    show({ isAdmin: false, actorId: 'boss' });
    expect(await screen.findByRole('button', { name: /^Edit pass/ })).toBeInTheDocument();
  });

  it('on an invoiced job an admin can correct a tank and a pass; a rep neither', async () => {
    workNow = work({ status: 'invoiced' }); usageNow = usage({ status: 'invoiced', invoiced: true });
    const admin = show();
    expect(await screen.findByText(/^Fix the passes, closed acres or tanks below/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show all tanks' }));
    expect(screen.getByRole('link', { name: /Correct/ })).toHaveAttribute('href', '/mixer?load=L1&job=J1');
    await openEdit();
    expect(dialog().getByText('The invoice does not change.')).toBeInTheDocument();
    admin.unmount();
    show({ isAdmin: false, actorId: 'boss' });
    expect(await screen.findByText(/only an admin can change it/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Edit pass|missed pass/ })).not.toBeInTheDocument();
  });

  it('saves the new acres with the version on screen, then reads the job and the tank flags again', async () => {
    show();
    await openEdit();
    expect(dialog().getByRole('button', { name: 'Save pass' })).toBeDisabled();
    type('Acres sprayed', '32');
    fireEvent.click(dialog().getByRole('button', { name: 'Save pass' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(saveCalls()).toEqual([{ p_job_id: 'J1', p_record_id: 'R1', p_expected_version: 3, p_load_finished: null, p_idempotency_key: expect.any(String),
      p_pass: expect.objectContaining({ start_at: '2026-06-01T14:30:00Z', segments: [{ load_id: 'L1', sprayed_revision_id: 'V1', observed_revision_id: 'V2', applied_acres: '32' }] }) }]);
    expect(toast).toHaveBeenCalledWith('success', 'Pass changed.');
    expect(onPassSaved).toHaveBeenCalledTimes(1);
  });

  it('an edit whose reply was lost keeps the typed numbers and sends the very same request until it is answered', async () => {
    // The tank is corrected between the first try and the next read: the request still goes again as it was.
    saves = [() => { readFails = true; tank.revision = 'V3'; throw new TypeError('Failed to fetch'); }, () => { readFails = false; workNow = work({ passes: [pass({ entry_version: 4, applied_acres: 32 })] }); throw new TypeError('Failed to fetch'); }, () => ({ data: { success: true } })];
    show();
    await openEdit();
    type('Acres sprayed', '32');
    fireEvent.click(dialog().getByRole('button', { name: 'Save pass' }));
    expect(await screen.findByText(/Field work could not load/)).toBeInTheDocument();
    expect(toast).toHaveBeenLastCalledWith('error', expect.stringMatching(/may already be saved.*cannot save it twice/));
    expect(dialog().getByLabelText('Acres sprayed')).toHaveValue('32');
    fireEvent.click(dialog().getByRole('button', { name: 'Save pass' }));
    // The second request did land. The form cannot know whose new version this is, so it stays and says how to find out.
    expect(await dialog().findByText(/^The pass in the list changed after this form was opened/)).toBeInTheDocument();
    expect(dialog().getByLabelText('Acres sprayed')).toHaveValue('32');
    await waitFor(() => expect(dialog().getByRole('button', { name: 'Save pass' })).toBeEnabled());
    fireEvent.click(dialog().getByRole('button', { name: 'Save pass' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const [first, second, third] = saveCalls();
    expect(second).toEqual(first);
    expect(third).toEqual(first);
    expect(first.p_expected_version).toBe(3);
  });

  it("someone else's save keeps the typed numbers and never sends them over the new version", async () => {
    saves = [() => { workNow = work({ passes: [pass({ entry_version: 4, notes: 'by Bob' })] }); throw new TypeError('Failed to fetch'); },
      () => ({ error: { message: 'FIELD_PASS_CHANGED: This pass changed on another device. Reload it.', code: 'P0001' } })];
    show();
    await openEdit();
    type('Acres sprayed', '32');
    fireEvent.click(dialog().getByRole('button', { name: 'Save pass' }));
    expect(await dialog().findByText(/^The pass in the list changed/)).toBeInTheDocument();
    await waitFor(() => expect(dialog().getByRole('button', { name: 'Save pass' })).toBeEnabled());
    fireEvent.click(dialog().getByRole('button', { name: 'Save pass' }));
    await waitFor(() => expect(toast).toHaveBeenLastCalledWith('error', 'This pass changed on another device. Reload it.'));
    expect(dialog().getByLabelText('Acres sprayed')).toHaveValue('32');
    expect(saveCalls().map((c) => c.p_expected_version)).toEqual([3, 3]);
  });

  it('acres left can be corrected from zero, for the correction the form was opened in; crew and answers are kept', async () => {
    show();
    await openEdit();
    type(/^Acres the crew said were left/, '6');
    expect(dialog().getByText('Before Finish, you may need to close the 6 ac left on this field as not sprayed, even if you closed them before.')).toBeInTheDocument();
    fireEvent.click(dialog().getByRole('button', { name: 'Save pass' }));
    await waitFor(() => expect(saveCalls()).toHaveLength(1));
    expect(saveCalls()[0].p_pass).toMatchObject({ acres_left: '6', correction_id: 'C1', crew_member_ids: 'keep', rup_values: 'keep' });
    expect(peopleRead).not.toHaveBeenCalled();
  });

  it("a refusal keeps the form and shows the database's words, also when its correction was finished meanwhile", async () => {
    saves = [() => ({ error: { message: 'FIELD_LOAD_CHANGED: This load changed.', code: 'P0001' } }),
      () => { usageNow = usage({ open_correction_id: null }); return { error: { message: 'FIELD_WORK_JOB_CLOSED: This job is closed.', code: 'P0001' } }; }];
    show();
    await openEdit();
    type('Gallons per acre', '12');
    fireEvent.click(dialog().getByRole('button', { name: 'Save pass' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', 'This load changed.'));
    await waitFor(() => expect(dialog().getByRole('button', { name: 'Save pass' })).toBeEnabled());
    fireEvent.click(dialog().getByRole('button', { name: 'Save pass' }));
    await waitFor(() => expect(toast).toHaveBeenLastCalledWith('error', 'This job is closed.'));
    expect(await dialog().findByText(/^The correction this form was opened in has ended/)).toBeInTheDocument();
    expect(dialog().getByLabelText('Gallons per acre')).toHaveValue('12');
  });

  it('a database that does not know "keep" yet refuses the edit, and the page says so in plain words', async () => {
    saves = [() => ({ error: { message: 'FIELD_PASS_RUP_INVALID: Restricted-use answers must be an array.', code: 'P0001' } })];
    show();
    await openEdit();
    type('Acres sprayed', '32');
    fireEvent.click(dialog().getByRole('button', { name: 'Save pass' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', 'Changing a pass is not available: the database needs its update first. This try changed nothing.'));
  });

  it('without an answer the same request can go again even when the tanks can no longer be read', async () => {
    saves = [() => { tank.fails = true; throw new TypeError('Failed to fetch'); }];
    show();
    await openEdit();
    type('Acres sprayed', '32');
    fireEvent.click(dialog().getByRole('button', { name: 'Save pass' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringMatching(/may already be saved/)));
    await waitFor(() => expect(dialog().getByRole('button', { name: 'Save pass' })).toBeEnabled());
    // A change makes it a new request, and that one needs the tanks.
    type('Acres sprayed', '33');
    expect(dialog().getByText(/^The tanks could not load/)).toBeInTheDocument();
    expect(dialog().getByRole('button', { name: 'Save pass' })).toBeDisabled();
  });

  it('a refused request is made anew from the tank as it is now', async () => {
    saves = [() => { tank.revision = 'V3'; return { error: { message: 'FIELD_LOAD_CHANGED: This load changed.', code: 'P0001' } }; }];
    show();
    await openEdit();
    type('Acres sprayed', '32');
    fireEvent.click(dialog().getByRole('button', { name: 'Save pass' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', 'This load changed.'));
    await waitFor(() => expect(dialog().getByRole('button', { name: 'Save pass' })).toBeEnabled());
    expect(dialog().getByText(/^The tank was corrected after this form was opened/)).toBeInTheDocument();
    fireEvent.click(dialog().getByRole('button', { name: 'Save pass' }));
    await waitFor(() => expect(saveCalls()).toHaveLength(2));
    expect(saveCalls().map((c) => c.p_pass.segments[0].observed_revision_id)).toEqual(['V2', 'V3']);
  });

  it('a half-typed number is refused, never saved as a blank', async () => {
    show();
    await openEdit();
    fireEvent.change(dialog().getAllByLabelText('Wind speed (mph)')[0], { target: { value: '1e' } });
    expect(dialog().getByText('Enter the wind speed as a number.')).toBeInTheDocument();
    expect(dialog().getByRole('button', { name: 'Save pass' })).toBeDisabled();
  });

  it('a tank no pass used that cannot be read leaves the passes and their edit working, and the missed-pass form says so', async () => {
    tank.other = true;
    show();
    await openEdit();
    type('Acres sprayed', '32');
    expect(dialog().getByRole('button', { name: 'Save pass' })).toBeEnabled();
    fireEvent.click(dialog().getByRole('button', { name: 'Cancel' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add a missed pass' }));
    expect(dialog().getByText(/^Some of this job's tanks could not be read/)).toBeInTheDocument();
  });

  it('an answer to a question retired meanwhile is not sent again', async () => {
    const field = (workNow.fields as Record<string, unknown>[])[0];
    saves = [() => { workNow = work({ fields: [{ ...field, rup_prompts: [] }] }); return { error: { message: 'FIELD_PASS_RUP_INVALID: A restricted-use answer names a prompt not active.', code: 'P0001' } }; }];
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a missed pass' }));
    await waitFor(() => expect(dialog().getByRole('button', { name: /Applicator$/ })).toBeEnabled());
    await fillMissed();
    type('Certification', '55');
    fireEvent.click(dialog().getByRole('button', { name: 'Add pass' }));
    await waitFor(() => expect(dialog().queryByLabelText('Certification')).not.toBeInTheDocument());
    await waitFor(() => expect(dialog().getByRole('button', { name: 'Add pass' })).toBeEnabled());
    fireEvent.click(dialog().getByRole('button', { name: 'Add pass' }));
    await waitFor(() => expect(saveCalls()).toHaveLength(2));
    expect(saveCalls().map((c) => c.p_pass.rup_values.length)).toEqual([1, 0]);
  });

  it("a late reply never takes away a newer add's retry key", async () => {
    let late: () => void = () => {};
    const slow = new Promise<void>((resolve) => { late = resolve; });
    saves = [() => ({ data: { success: true }, wait: slow }) as Reply, () => ({ data: { success: true } }), () => { throw new TypeError('Failed to fetch'); }];
    const answer = rpc.getMockImplementation()!;
    rpc.mockImplementation(async (name: string, args: unknown) => { const reply = await answer(name, args); await reply.wait; return reply; });
    const add = async (acres: string, calls: number) => {
      fireEvent.click(await screen.findByRole('button', { name: 'Add a missed pass' }));
      await waitFor(() => expect(dialog().getByRole('button', { name: /Applicator$/ })).toBeEnabled());
      await fillMissed();
      type('Acres sprayed', acres);
      fireEvent.click(dialog().getByRole('button', { name: 'Add pass' }));
      await waitFor(() => expect(saveCalls()).toHaveLength(calls));
    };
    const first = show();
    await add('12', 1);
    first.unmount();
    show();
    await add('12', 2);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await add('9', 3);
    await waitFor(() => expect(toast).toHaveBeenLastCalledWith('error', expect.stringMatching(/may already be saved/)));
    late();
    await waitFor(() => expect(toast).toHaveBeenLastCalledWith('success', 'Pass added.'));
    fireEvent.click(dialog().getByRole('button', { name: 'Add pass' }));
    await waitFor(() => expect(saveCalls()).toHaveLength(4));
    const keys = saveCalls().map((c) => c.p_idempotency_key);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(keys[3]).toBe(keys[2]);
  });

  it('a tank that holds only water is not offered for a missed pass', async () => {
    tank.amount = 0;
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a missed pass' }));
    expect(dialog().getByText('The tanks mixed for this job. Not listed, because a pass from them cannot be filed: 1.')).toBeInTheDocument();
  });

  it('a missed pass keeps one key after a lost reply; a changed copy is refused once, then is a new pass', async () => {
    saves = [() => { throw new TypeError('Failed to fetch'); }, () => ({ error: { message: 'IDEMPOTENCY_INTENT_MISMATCH', code: 'P0001' } })];
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a missed pass' }));
    await fillMissed();
    expect(dialog().queryByRole('option', { name: /Olive/ })).not.toBeInTheDocument();
    fireEvent.click(await dialog().findByRole('checkbox', { name: /Casey/ }));
    type('Certification', '55');
    const add = () => dialog().getByRole('button', { name: 'Add pass' });
    await waitFor(() => expect(add()).toBeEnabled());
    fireEvent.click(add());
    await waitFor(() => expect(toast).toHaveBeenLastCalledWith('error', expect.stringMatching(/may already be saved/)));
    await waitFor(() => expect(add()).toBeEnabled());
    type('Acres sprayed', '13');
    fireEvent.click(add());
    await waitFor(() => expect(toast).toHaveBeenLastCalledWith('error', expect.stringMatching(/^This pass was saved the first time/)));
    await waitFor(() => expect(add()).toBeEnabled());
    fireEvent.click(add());
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const calls = saveCalls();
    expect(calls[0]).toMatchObject({ p_record_id: null, p_expected_version: null, p_pass: { applicator_id: 'a1', field_id: 'F1', vehicle_id: 'v1', start_at: '2026-06-02T15:15:00.000Z',
      crew_member_ids: ['m1'], rup_values: [{ prompt_id: 'Q1', value: '55' }], segments: [{ load_id: 'L1', sprayed_revision_id: 'V2', observed_revision_id: 'V2', applied_acres: '12' }] } });
    expect(calls[1].p_idempotency_key).toBe(calls[0].p_idempotency_key);
    expect(calls[2].p_idempotency_key).not.toBe(calls[0].p_idempotency_key);
  });

  it('a pass that landed earlier keeps its key until the list could be read again', async () => {
    const mismatch = () => ({ error: { message: 'IDEMPOTENCY_INTENT_MISMATCH', code: 'P0001' } });
    saves = [() => { throw new TypeError('Failed to fetch'); }, () => { readFails = true; return mismatch(); }, () => { readFails = false; return mismatch(); }];
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a missed pass' }));
    await waitFor(() => expect(dialog().getByRole('button', { name: /Applicator$/ })).toBeEnabled());
    await fillMissed();
    const add = async (calls: number) => {
      await waitFor(() => expect(dialog().getByRole('button', { name: 'Add pass' })).toBeEnabled());
      fireEvent.click(dialog().getByRole('button', { name: 'Add pass' }));
      await waitFor(() => expect(saveCalls()).toHaveLength(calls));
    };
    await add(1);
    await waitFor(() => expect(dialog().getByRole('button', { name: 'Add pass' })).toBeEnabled());
    type('Acres sprayed', '13');
    await add(2);
    expect(await screen.findByText(/Field work could not load/)).toBeInTheDocument();
    await add(3);
    await waitFor(() => expect(screen.queryByText(/Field work could not load/)).not.toBeInTheDocument());
    await add(4);
    const keys = saveCalls().map((c) => c.p_idempotency_key);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).toBe(keys[0]);
    expect(keys[3]).not.toBe(keys[0]);
  });

  it('an add without an answer keeps its key through another save, closing the form and leaving the job', async () => {
    saves = [() => { throw new TypeError('Failed to fetch'); }];
    const page = show();
    const openAdd = async () => { fireEvent.click(await screen.findByRole('button', { name: 'Add a missed pass' })); await fillMissed(); };
    const press = async (name: string) => {
      await waitFor(() => expect(dialog().getByRole('button', { name })).toBeEnabled());
      fireEvent.click(dialog().getByRole('button', { name }));
    };
    await openAdd();
    await press('Add pass');
    await waitFor(() => expect(toast).toHaveBeenLastCalledWith('error', expect.stringMatching(/may already be saved/)));
    await press('Cancel');
    await openEdit();
    type('Acres sprayed', '32');
    await press('Save pass');
    await waitFor(() => expect(toast).toHaveBeenLastCalledWith('success', 'Pass changed.'));
    page.unmount();
    show();
    await openAdd();
    await press('Add pass');
    await waitFor(() => expect(toast).toHaveBeenLastCalledWith('success', 'Pass added.'));
    const adds = saveCalls().filter((c) => c.p_record_id === null);
    expect(adds).toHaveLength(2);
    expect(adds[1]).toEqual(adds[0]);
  });

  it('a missed pass waits for the list of people, offers former staff, and offers nobody without the list', async () => {
    let answer: (people: typeof PEOPLE) => void = () => {};
    peopleRead.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const first = show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a missed pass' }));
    expect(dialog().getByRole('button', { name: /Applicator$/ })).toBeDisabled();
    answer(PEOPLE);
    await waitFor(() => expect(dialog().getByRole('button', { name: /Applicator$/ })).toBeEnabled());
    await fillMissed();
    expect(dialog().getByRole('button', { name: 'Add pass' })).toBeEnabled();
    await choose(/Applicator$/, /^Fern Former · no longer active$/);
    first.unmount();
    peopleRead.mockRejectedValueOnce(new Error('offline'));
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a missed pass' }));
    expect(await dialog().findByText(/^The list of people could not load/)).toBeInTheDocument();
    expect(dialog().getByRole('button', { name: /Applicator$/ })).toBeDisabled();
    expect(dialog().getByRole('button', { name: 'Add pass' })).toBeDisabled();
    fireEvent.click(dialog().getByRole('button', { name: 'Try again' }));
    expect(await dialog().findByRole('checkbox', { name: /Casey/ })).toBeInTheDocument();
    await fillMissed();
    expect(dialog().getByRole('button', { name: 'Add pass' })).toBeEnabled();
  });

  it('a possible duplicate can still be edited when its details could not load', async () => {
    // No carrier rate came back for the pass, so Keep and Remove wait.
    workNow = work({ passes: [pass({ duplicate: true }), pass({ record_id: 'R2', duplicate: true })] });
    show();
    expect((await screen.findAllByText(/could not load\. Refresh before keeping or removing/)).length).toBe(2);
    expect(screen.getAllByRole('button', { name: /^Edit pass/ })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /^(Keep|Remove) pass/ })).not.toBeInTheDocument();
  });

  it('a pass on a field that cannot be told from another of its name has no Edit', async () => {
    const twin = { ...pass({ record_id: 'R2', duplicate: true }), field: { ...pass().field, field_id: 'F2' } };
    workNow = work({ passes: [pass({ duplicate: true }), twin] });
    show();
    expect((await screen.findAllByText(/could not load\. Refresh before keeping or removing/)).length).toBe(2);
    expect(screen.queryByRole('button', { name: /^Edit pass/ })).not.toBeInTheDocument();
  });
});
