import { describe, expect, it, vi, beforeEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { act, render, renderHook, screen, waitFor, fireEvent, within } from '@testing-library/react';

const rpc = vi.fn();
// Read beside every get_field_job_work; its own mock keeps the ordered replies above it in step.
const usageRpc = vi.fn();
const toast = vi.fn();
const creator = vi.fn(() => ({ data: { created_by: 'someone-else', customer_id: 'C1' }, error: null }));
// Direct office reads: the job's tanks and the fields' farm / FSA tags (fieldWorkDetails).
const defaultTables = (): Record<string, unknown[]> => ({
  field_load_jobs: [{ load_id: 'L1' }],
  field_loads: [{ id: 'L1', confirmed_at: '2026-12-01T14:00:00Z', finished_gallons: 400, mixed_by_name: 'Pat Mixer', current_revision_id: 'V1' }],
  field_load_inputs: [{ load_id: 'L1', revision_id: 'V1', product_name: 'Weedout', input_amount: 10, input_unit: 'gal' },
    { load_id: 'L1', revision_id: 'V0', product_name: 'Old mix', input_amount: 5, input_unit: 'gal' }],
  job_applied_records: [{ id: 'R1', carrier_rate_gpa: 10 }, { id: 'R2', carrier_rate_gpa: 5 }],
  fields: [{ id: 'F1', county: 'Story', fsa_farm_number: '12', fsa_tract_number: '3', fsa_field_number: '4', customer: { farm_name: 'Hill Farm' } }],
});
let tables = defaultTables();
let tableError: { message: string } | null = null;
// How many tanks each input read asked for.
let inputReads: number[] = [];
let loadReads: number[] = [];
// Only these tables fail to read.
let failing: Record<string, { message: string }> = {};
vi.mock('../../lib/db', () => ({
  supabaseUntyped: {
    rpc: (...args: unknown[]) => (args[0] === 'get_field_job_usage' ? usageRpc(...args) : rpc(...args)),
    from: (table: string) => {
      if (table === 'jobs') return { select: () => ({ eq: () => ({ maybeSingle: async () => creator() }) }) };
      // One read answers at most 1,000 rows, as the API does; pages come from order().range().
      const reply = (rows: unknown[]) => Object.assign(Promise.resolve({ data: rows.slice(0, 1000), count: rows.length, error: failing[table] ?? tableError }), {
        order: () => ({ range: (from: number, to: number) => Promise.resolve({ data: rows.slice(from, Math.min(to + 1, from + 1000)), count: rows.length, error: failing[table] ?? tableError }) }),
      });
      const result = () => reply(tables[table] ?? []);
      const within = (column: string, ids: unknown[]) => reply((tables[table] ?? []).filter((row) => {
        const value = (row as Record<string, unknown>)[column];
        return value === undefined || ids.includes(value);
      }));
      if (table === 'field_loads') return { select: () => ({ in: (_: string, ids: string[]) => { loadReads.push(ids.length); return Promise.resolve({
        data: tables.field_loads.filter((row) => ids.includes((row as { id: string }).id)), error: tableError,
      }); } }) };
      if (table === 'field_load_inputs') {
        const rows = tables[table];
        const range = (from: number, to: number) => Promise.resolve({
          data: rows.slice(from, to + 1), count: rows.length, error: tableError,
        });
        return { select: () => ({ in: (_: string, ids: string[]) => { inputReads.push(ids.length); return { order: () => ({ range }) }; } }) };
      }
      return { select: () => ({ eq: result, in: within }) };
    },
  },
  assertRpcResult: (data: unknown) => data,
  sanitizeError: () => 'Something went wrong.',
}));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast }) }));

const captureException = vi.hoisted(() => vi.fn());
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException } }));

// Its own tests: FieldJobBilling.test.tsx.
vi.mock('./FieldJobBilling', () => ({ default: () => <p>Billing part</p> }));

import FieldWorkReview from './FieldWorkReview';
import { fieldWorkErrorMessage, suggestedClosureAcres, type FieldJobWork, type FieldWorkPass } from './fieldWorkReviewModel';
import { distinctLabels } from './fieldWorkDetails';
import type { FieldJobUsage } from './fieldJobUsageModel';
import { useFieldWork } from './useFieldWork';

const pass = (over: Partial<FieldWorkPass> = {}): FieldWorkPass => ({
  record_id: 'R1', applicator_id: 'a1', vehicle_id: 'v1', spray_date: '2026-12-01', start_at: '2026-12-01T15:00:00Z',
  end_at: '2026-12-01T16:00:00Z', entry_source: 'phone', entry_version: 3, review_decision: null, review_reason: null,
  notes: null, applied_acres: 40, duplicate: false, created_by: 'a1',
  field: { field_id: 'F1', field_name: 'North', extra_field: false, extra_field_note: null, acres_left: 0, resume_note: null },
  segments: [{ segment_id: 'S1', load_id: 'L1', applied_acres: 40, changed: false }],
  ...over,
});
const work = (over: Partial<FieldJobWork> = {}): FieldJobWork => ({
  job_id: 'J1', status: 'in_progress', ready_for_review: true, planned_acres: 40, applied_acres: 40,
  fields: [{ field_id: 'F1', field_name: 'North', planned_acres: 40, sprayed_acres: 40, closed_acres: 0, acres_left: 0, reported_acres_left: 0 }],
  passes: [pass()], close_blockers: [], ...over,
});
const usage = (over: Partial<FieldJobUsage> = {}): FieldJobUsage => ({
  job_id: 'J1', status: 'in_progress', invoiced: false, products: [], fields: [], tanks: [], flags: [], label_notes: [], label_over: [],
  label_unchecked: [], corrections: [], open_correction_id: null, ready_reasons: [], ...over,
});
const onWritten = vi.fn();
const onRead = vi.fn();
const onPassesRead = vi.fn();
const show = (props: Partial<{ isAdmin: boolean; hasUnsavedEdits: boolean; chemicalsLoading: boolean }> = {}) => render(
  <MemoryRouter><FieldWorkReview jobId="J1" actorId="u1" applicators={[{ id: 'a1', full_name: 'Sam Spray' }]}
    vehicles={[{ id: 'v1', vehicle_name: 'Rig 3' }]} isAdmin={props.isAdmin ?? true}
    hasUnsavedEdits={props.hasUnsavedEdits ?? false} chemicalsLoading={props.chemicalsLoading ?? false} shownCustomerId="C1" onWritten={onWritten} onRead={onRead} onPassesRead={onPassesRead} /></MemoryRouter>,
);

describe('fieldWorkReviewModel', () => {
  it('shows the database sentence after its code, else the shared wording', () => {
    expect(fieldWorkErrorMessage({ message: 'FIELD_PASS_CHANGED: This pass changed. Reload it before reviewing.' }))
      .toBe('This pass changed. Reload it before reviewing.');
    expect(fieldWorkErrorMessage({ message: 'IDEMPOTENCY_PAYLOAD_CONFLICT: That retry key was used for another change.' }))
      .toBe('That retry key was used for another change.');
    expect(fieldWorkErrorMessage({ message: 'permission denied for table jobs' })).toBe('Something went wrong.');
  });

  it('suggests the crew-reported acres left first, else the plan acres left', () => {
    const f = { field_id: 'F', field_name: 'F', planned_acres: 100, sprayed_acres: 60, closed_acres: 0, acres_left: 40, reported_acres_left: 10 };
    expect(suggestedClosureAcres(f)).toBe(10);
    expect(suggestedClosureAcres({ ...f, reported_acres_left: 0 })).toBe(40);
    // Changing an existing closure starts from what is closed: accepting it never quietly reopens acres.
    expect(suggestedClosureAcres({ ...f, closed_acres: 45, acres_left: 15, reported_acres_left: 0 })).toBe(45);
    expect(suggestedClosureAcres({ ...f, closed_acres: 5, reported_acres_left: 10 })).toBe(10);
  });

  it('tells same-named fields apart by tag, and refuses a label it cannot make unique', () => {
    const items = [{ id: 'A', name: 'North' }, { id: 'B', name: 'North' }, { id: 'C', name: 'South' }];
    expect([...distinctLabels(items, new Map([['A', 'Hill Farm'], ['B', 'Lake Farm']])).values()])
      .toEqual(['North (Hill Farm)', 'North (Lake Farm)', 'South']);
    expect([...distinctLabels(items, new Map([['A', 'Hill Farm'], ['B', 'Hill Farm']])).values()]).toEqual([null, null, 'South']);
    expect([...distinctLabels(items, new Map()).values()]).toEqual([null, null, 'South']);
  });
});

describe('FieldWorkReview', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    rpc.mockReset(); usageRpc.mockReset(); usageRpc.mockResolvedValue({ data: usage(), error: null }); toast.mockReset(); onWritten.mockReset(); onRead.mockReset(); tables = defaultTables(); tableError = null; failing = {}; inputReads = []; captureException.mockReset();
    creator.mockReset(); creator.mockImplementation(() => ({ data: { created_by: 'someone-else', customer_id: 'C1' }, error: null }));
  });

  it('shows nothing on a job that is not a batch job (the reader refuses those)', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'FIELD_WORK_BATCH_ONLY: Work entries are only available for batch jobs.' } });
    const { container } = show();
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('get_field_job_work', { p_job_id: 'J1' }));
    expect(container).toBeEmptyDOMElement();
  });

  it('a failed read shows the error with Try again, never an empty review with Close', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'FIELD_WORK_SCOPE: You do not have access to this job.' } });
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('You do not have access to this job.');
    expect(screen.queryByRole('button', { name: 'Close job' })).not.toBeInTheDocument();
  });

  it('lists fields and passes; blockers disable Close', async () => {
    rpc.mockResolvedValueOnce({ data: work({ close_blockers: ['Reported acres remain open.'],
      fields: [{ field_id: 'F1', field_name: 'North', planned_acres: 100, sprayed_acres: 60, closed_acres: 0, acres_left: 40, reported_acres_left: 10 }] }), error: null });
    show();
    expect(await screen.findByText('Reported acres remain open.')).toBeInTheDocument();
    expect(screen.getByText(/Sam Spray · Rig 3 · logged on the phone · 1 tank/)).toBeInTheDocument();
    const row = screen.getByRole('row', { name: /North/ });
    expect(within(row).getByText('40 ac')).toBeInTheDocument();
    expect(within(row).getByText('10 ac')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close job' })).toBeDisabled();
  });

  it('Close re-reads, confirms, sends one retry key, and tells the page', async () => {
    rpc.mockResolvedValueOnce({ data: work(), error: null })
      .mockResolvedValueOnce({ data: work({ ready_for_review: false }), error: null })
      .mockResolvedValueOnce({ data: work({ ready_for_review: false }), error: null })
      .mockResolvedValueOnce({ data: { success: true, status: 'completed' }, error: null })
      .mockResolvedValueOnce({ data: work({ status: 'completed' }), error: null });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Close job' }));
    expect(await screen.findByText(/\(1 pass, 40 ac sprayed.*The crew has not marked this job done/)).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Close job' }).at(-1)!);
    await waitFor(() => expect(onWritten).toHaveBeenCalledWith('J1', 'completed', false));
    expect(rpc.mock.calls[3][0]).toBe('close_field_job');
    expect(rpc.mock.calls[3][1]).toEqual({ p_job_id: 'J1', p_idempotency_key: expect.any(String) });
    expect(await screen.findByText('Closed', { selector: 'span' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Close job' })).not.toBeInTheDocument();
  });

  it('a lost reply on Close keeps the same retry key for the next try', async () => {
    rpc.mockResolvedValueOnce({ data: work(), error: null })
      .mockResolvedValueOnce({ data: work(), error: null })
      .mockResolvedValueOnce({ data: work(), error: null })
      .mockResolvedValueOnce({ data: null, error: { message: 'Failed to fetch' } })
      .mockResolvedValueOnce({ data: work(), error: null })
      .mockResolvedValueOnce({ data: work(), error: null })
      .mockResolvedValueOnce({ data: work(), error: null })
      .mockResolvedValueOnce({ data: { success: true }, error: null })
      .mockResolvedValueOnce({ data: work({ status: 'completed' }), error: null });
    show();
    for (let round = 0; round < 2; round += 1) {
      fireEvent.click(await screen.findByRole('button', { name: 'Close job' }));
      await screen.findByText('Close this job?');
      fireEvent.click(screen.getAllByRole('button', { name: 'Close job' }).at(-1)!);
      await waitFor(() => expect(rpc).toHaveBeenCalledTimes(round === 0 ? 5 : 9));
    }
    const closes = rpc.mock.calls.filter((c) => c[0] === 'close_field_job');
    expect(closes[0][1].p_idempotency_key).toBe(closes[1][1].p_idempotency_key);
    await waitFor(() => expect(onWritten).toHaveBeenCalledWith('J1', 'completed', false));
  });

  it.each([['Close job', { }, false], ['End unsprayed', { applied_acres: 0, passes: [] }, true]])('%s: the page follows its answer when the read after it fails', async (button, over, unsprayed) => {
    let done = false;
    rpc.mockImplementation(async (name: string) => {
      if (name === 'get_field_job_work') return done ? { data: null, error: { message: 'timeout' } } : { data: work(over), error: null };
      done = true;
      return { data: { success: true, status: 'completed' }, error: null };
    });
    show();
    fireEvent.click(await screen.findByRole('button', { name: button }));
    await screen.findByText(/^(Close this job|End this job unsprayed)\?$/);
    const reason = screen.queryByRole('textbox', { name: /reason/i });
    if (reason) fireEvent.change(reason, { target: { value: 'Rained out' } });
    fireEvent.click(screen.getAllByRole('button', { name: button }).at(-1)!);
    expect(await screen.findByText(/Field work could not load/)).toBeInTheDocument();
    expect(onWritten).toHaveBeenLastCalledWith('J1', 'completed', unsprayed);
  });

  it.each([[null, false], ['2026-12-03T15:00:00Z', true]])('every read tells the page whether the job ended with nothing sprayed (%s)', async (endedAt, unsprayed) => {
    creator.mockImplementation(() => ({ data: { created_by: 'someone-else', customer_id: 'C1', field_ended_unsprayed_at: endedAt }, error: null }));
    rpc.mockResolvedValue({ data: work({ status: 'completed' }), error: null });
    show();
    await waitFor(() => expect(onRead).toHaveBeenLastCalledWith('J1', 'completed', unsprayed));
  });

  it('a close that committed but lost its reply reaches the page as a read, not as an answer', async () => {
    rpc.mockResolvedValueOnce({ data: work(), error: null })
      .mockResolvedValueOnce({ data: work(), error: null })
      .mockResolvedValueOnce({ data: work(), error: null })
      .mockResolvedValueOnce({ data: null, error: { message: 'Failed to fetch' } })
      .mockResolvedValueOnce({ data: work({ status: 'completed' }), error: null });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Close job' }));
    await screen.findByText('Close this job?');
    fireEvent.click(screen.getAllByRole('button', { name: 'Close job' }).at(-1)!);
    await waitFor(() => expect(onRead).toHaveBeenLastCalledWith('J1', 'completed', undefined));
    expect(onWritten).not.toHaveBeenCalled();
  });

  it('passes that change while the close confirmation is open withdraw it; nothing is filed', async () => {
    rpc.mockResolvedValueOnce({ data: work(), error: null })
      .mockResolvedValueOnce({ data: work(), error: null })
      .mockResolvedValueOnce({ data: work({ passes: [pass(), pass({ record_id: 'R2' })], applied_acres: 80 }), error: null });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Close job' }));
    await screen.findByText('Close this job?');
    fireEvent.click(screen.getAllByRole('button', { name: 'Close job' }).at(-1)!);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', 'The passes changed while the confirmation was open. Review them and press Close job again.'));
    expect(rpc.mock.calls.some((c) => c[0] === 'close_field_job')).toBe(false);
    expect(screen.queryByText('Close this job?')).not.toBeInTheDocument();
  });

  it('look-alike passes show their gallons per acre, and a pass whose rate cannot be read cannot be kept', async () => {
    tables.job_applied_records = [{ id: 'R1', carrier_rate_gpa: 10 }, { id: 'R2', carrier_rate_gpa: 5 }];
    rpc.mockResolvedValueOnce({ data: work({ passes: [pass({ duplicate: true }), pass({ record_id: 'R2', duplicate: true }), pass({ record_id: 'R3', duplicate: true })] }), error: null });
    show();
    expect(await screen.findByText(/10 gal\/acre/)).toBeInTheDocument();
    expect(screen.getByText(/· 5 gal\/acre/)).toBeInTheDocument();
    expect(screen.getAllByText('Tank details, gallons per acre or crew could not load. Refresh before keeping or removing this pass.')).toHaveLength(3);
    expect(screen.queryByText(/Differs from pass/)).not.toBeInTheDocument();
  });

  it('each pass names the tank it sprayed and what is in it now', async () => {
    rpc.mockResolvedValueOnce({ data: work(), error: null });
    show();
    expect(await screen.findByText(/^40 ac from: Tank mixed Dec 1, 8:00 AM by Pat Mixer, 400 gal: Weedout 10 gal$/)).toBeInTheDocument();
    expect(screen.queryByText(/Old mix/)).not.toBeInTheDocument();
  });

  it('reads past the tank input cap but still holds decisions for a missing tank', async () => {
    tables.field_load_inputs = Array.from({ length: 1001 }, (_, i) => ({ id: i, load_id: 'L1', revision_id: 'V1', product_name: `P${i}`, input_amount: 1, input_unit: 'gal' }));
    rpc.mockResolvedValueOnce({ data: work({ passes: [pass({ duplicate: true })] }), error: null });
    const view = show();
    expect(await screen.findByText(/P1000 1 gal$/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Keep pass/ })).toBeEnabled();
    view.unmount();
    tables = defaultTables();
    rpc.mockResolvedValueOnce({ data: work({ passes: [pass({ duplicate: true, segments: [{ segment_id: 'S9', load_id: 'L9', applied_acres: 40, changed: false }] })] }), error: null });
    show();
    expect(await screen.findByText('Tank details, gallons per acre or crew could not load. Refresh before keeping or removing this pass.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^(Keep|Remove) pass/ })).not.toBeInTheDocument();
  });

  it('look-alike passes on the same tanks show how many acres each tank sprayed', async () => {
    tables.field_load_jobs = [{ load_id: 'L1' }, { load_id: 'L2' }];
    tables.field_loads = [
      { id: 'L1', confirmed_at: '2026-12-01T14:00:00Z', finished_gallons: 400, mixed_by_name: 'Pat Mixer', current_revision_id: 'V1' },
      { id: 'L2', confirmed_at: '2026-12-01T15:00:00Z', finished_gallons: 400, mixed_by_name: 'Pat Mixer', current_revision_id: 'V2' }];
    tables.field_load_inputs = [];
    const split = (id: string, a: number, b: number) => pass({ record_id: id, duplicate: true, segments: [
      { segment_id: `${id}-1`, load_id: 'L1', applied_acres: a, changed: false }, { segment_id: `${id}-2`, load_id: 'L2', applied_acres: b, changed: false }] });
    rpc.mockResolvedValueOnce({ data: work({ passes: [split('R1', 30, 10), split('R2', 10, 30)] }), error: null });
    show();
    const cards = await screen.findAllByRole('listitem');
    const first = cards.find((c) => c.textContent?.includes('30 ac from: Tank mixed Dec 1, 8:00 AM'));
    const second = cards.find((c) => c.textContent?.includes('10 ac from: Tank mixed Dec 1, 8:00 AM'));
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(within(first!).getByText(/^10 ac from: Tank mixed Dec 1, 9:00 AM/)).toBeInTheDocument();
    expect(within(second!).getByText(/^30 ac from: Tank mixed Dec 1, 9:00 AM/)).toBeInTheDocument();
  });

  it('without tank details a duplicate pass cannot be kept or removed', async () => {
    tableError = { message: 'permission denied' };
    rpc.mockResolvedValueOnce({ data: work({ passes: [pass({ duplicate: true })] }), error: null });
    show();
    expect(await screen.findByText('Tank details, gallons per acre or crew could not load. Refresh before keeping or removing this pass.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^(Keep|Remove) pass/ })).not.toBeInTheDocument();
  });

  it('same-named fields show their farm and FSA numbers', async () => {
    tables.fields = [
      { id: 'F1', county: null, fsa_farm_number: '12', fsa_tract_number: null, fsa_field_number: null, customer: { farm_name: 'Hill Farm' } },
      { id: 'F2', county: null, fsa_farm_number: '99', fsa_tract_number: null, fsa_field_number: null, customer: { farm_name: 'Lake Farm' } },
    ];
    rpc.mockResolvedValueOnce({ data: work({ fields: [
      { field_id: 'F1', field_name: 'North', planned_acres: 40, sprayed_acres: 40, closed_acres: 0, acres_left: 0, reported_acres_left: 0 },
      { field_id: 'F2', field_name: 'North', planned_acres: 40, sprayed_acres: 0, closed_acres: 0, acres_left: 40, reported_acres_left: 0 }] }), error: null });
    show();
    expect(await screen.findByRole('rowheader', { name: 'North (Hill Farm · FSA farm 12)' })).toBeInTheDocument();
    expect(screen.getByRole('rowheader', { name: 'North (Lake Farm · FSA farm 99)' })).toBeInTheDocument();
    expect(screen.getByText(/^North \(Hill Farm · FSA farm 12\) · Dec 1, 2026/)).toBeInTheDocument();
  });

  it('same-named fields that cannot be told apart offer no acre closure', async () => {
    tables.fields = [];
    rpc.mockResolvedValueOnce({ data: work({ passes: [], fields: [
      { field_id: 'F1', field_name: 'North', planned_acres: 40, sprayed_acres: 30, closed_acres: 0, acres_left: 10, reported_acres_left: 0 },
      { field_id: 'F2', field_name: 'North', planned_acres: 40, sprayed_acres: 30, closed_acres: 0, acres_left: 10, reported_acres_left: 0 }] }), error: null });
    show();
    expect(await screen.findAllByText('Same name as another field: Refresh to tell them apart')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /^Close remaining acres/ })).not.toBeInTheDocument();
  });

  it('a tank shows its full volume and the products carried in from earlier tanks, two tanks back (#3431)', async () => {
    tables.field_loads = [
      { id: 'L1', confirmed_at: '2026-12-01T14:00:00Z', finished_gallons: 300, mixed_by_name: 'Pat Mixer', current_revision_id: 'V1', carried_in_gallons: 100, carried_in_from_load_id: 'L0' },
      { id: 'L0', confirmed_at: '2026-11-30T14:00:00Z', finished_gallons: 150, mixed_by_name: 'Pat Mixer', current_revision_id: 'V0', carried_in_gallons: 50, carried_in_from_load_id: 'LA' },
      { id: 'LA', confirmed_at: '2026-11-29T14:00:00Z', finished_gallons: 100, mixed_by_name: 'Pat Mixer', current_revision_id: 'VA', carried_in_gallons: 0, carried_in_from_load_id: null }];
    tables.field_load_inputs = [
      { load_id: 'L1', revision_id: 'V1', product_name: 'Boost', input_amount: 1, input_unit: 'gal', stock_amount: 1, stock_unit: 'gal' },
      { load_id: 'L0', revision_id: 'V0', product_name: 'Weedout', input_amount: 20, input_unit: 'gal', stock_amount: 20, stock_unit: 'gal' },
      { load_id: 'LA', revision_id: 'VA', product_name: 'Grassout', input_amount: 8, input_unit: 'qt', stock_amount: 8, stock_unit: 'qt' }];
    rpc.mockResolvedValueOnce({ data: work(), error: null });
    show();
    // Half of L0 (100 of 200 gal) came forward, and L0 held a quarter of LA's tank.
    expect(await screen.findByText(/^40 ac from: Tank mixed Dec 1, 8:00 AM by Pat Mixer, 400 gal: Boost 1 gal; carried in from an earlier tank: 100 gal holding Grassout 2 qt, Weedout 10 gal$/)).toBeInTheDocument();
  });

  it.each(['unreadable', 'no source', 'missing upstream source'])('holds both duplicate decisions for %s (#3728)', async (problem) => {
    const load = { id: 'L1', confirmed_at: '2026-12-01T14:00:00Z', finished_gallons: 400, mixed_by_name: 'Pat Mixer', current_revision_id: 'V1', carried_in_gallons: 50, carried_in_from_load_id: problem === 'no source' ? null : 'LX' };
    tables.field_loads = [load];
    if (problem === 'missing upstream source') tables.field_loads.push({ ...load, id: 'LX', current_revision_id: 'VX', carried_in_from_load_id: null });
    tables.field_load_inputs = [{ load_id: 'L1', revision_id: 'V1', product_name: 'Weedout', input_amount: 10, input_unit: 'gal', is_carried_in: false, stock_amount: 10, stock_unit: 'gal' }];
    rpc.mockResolvedValueOnce({ data: work({ passes: [pass({ duplicate: true })] }), error: null });
    show();
    expect(await screen.findByText(/450 gal: Weedout 10 gal; carried in from an earlier tank: 50 gal \(its products could not be read\)$/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^(Keep|Remove) pass/ })).not.toBeInTheDocument();
  });

  it('a capped tank input read does not hide End unsprayed (#3728)', async () => {
    tables.field_load_inputs = Array(1000).fill(tables.field_load_inputs[0]);
    const slice = vi.spyOn(tables.field_load_inputs, 'slice');
    rpc.mockResolvedValueOnce({ data: work({ applied_acres: 0, passes: [] }), error: null });
    show();
    expect(await screen.findByRole('button', { name: 'End unsprayed' })).toBeEnabled();
    expect(slice).not.toHaveBeenCalled();
  });

  it('a failed tank input read leaves the confirmed link available to End unsprayed', async () => {
    tables.field_load_inputs = [];
    const slice = vi.spyOn(tables.field_load_inputs, 'slice').mockImplementation(() => { throw new Error('read failed'); });
    rpc.mockResolvedValueOnce({ data: work({ applied_acres: 0, passes: [pass({ applied_acres: 0 })] }), error: null });
    show();
    expect(await screen.findByRole('button', { name: 'End unsprayed' })).toBeEnabled();
    expect(slice).toHaveBeenCalled();
    expect(screen.getByText(/Tank details could not load/)).toBeVisible();
  });

  it.each([100, 101])('handles a chain with %i earlier tanks at the filing limit', async (count) => {
    tables.field_loads = Array.from({ length: count + 1 }, (_, index) => ({
      id: 'L' + (index + 1), current_revision_id: 'V' + (index + 1),
      finished_gallons: 100, mixed_by_name: 'Pat', confirmed_at: '2026-12-01T14:00:00Z',
      carried_in_from_load_id: index < count ? 'L' + (index + 2) : null, carried_in_gallons: index < count ? 10 : 0,
    }));
    tables.job_applied_records.push({ id: 'R3', carrier_rate_gpa: 5 });
    const others = ['R2', 'R3'].map((record_id) => pass({ record_id, duplicate: true, segments: [{ ...pass().segments[0], load_id: 'L2' }] }));
    rpc.mockResolvedValueOnce({ data: work({ passes: [pass({ duplicate: true }), ...others] }), error: null });
    show();
    if (count === 100) {
      expect(await screen.findByText(/Matches pass 3/)).toBeVisible();
      expect(screen.getAllByRole('button', { name: /^(Keep|Remove) pass North/ })).toHaveLength(6);
    } else {
      expect(await screen.findByText(/more than 100 earlier tanks, this pass/)).toBeVisible();
      expect(screen.getAllByRole('button', { name: /^(Keep|Remove) pass North/ }).map((b) => b.getAttribute('aria-label'))).toEqual([expect.stringMatching(/^Remove pass North.*, pass 1$/)]);
      expect(screen.getAllByText(/^Pass 1 cannot be filed.*If pass 1 is the repeat, remove it, then keep this pass\. If pass 1 is real spraying, leave both and report it/)).toHaveLength(2);
      expect(screen.queryByText(/Matches pass/)).not.toBeInTheDocument();
    }
  });

  /** Tank L1 has 101 earlier tanks (past the limit); OK is an ordinary tank. */
  const overlongTank = () => {
    tables.field_loads = Array.from({ length: 102 }, (_, index) => ({
      id: 'L' + (index + 1), current_revision_id: 'V' + (index + 1),
      finished_gallons: 100, mixed_by_name: 'Pat', confirmed_at: '2026-12-01T14:00:00Z',
      carried_in_from_load_id: index < 101 ? 'L' + (index + 2) : null, carried_in_gallons: index < 101 ? 10 : 0,
    }));
    tables.field_loads.push({ id: 'OK', current_revision_id: 'VOK', finished_gallons: 100, mixed_by_name: 'Pat', confirmed_at: '2026-12-01T14:00:00Z' });
  };
  const from = (record_id: string, load_id: string, over: Partial<FieldWorkPass> = {}) =>
    pass({ record_id, duplicate: true, segments: [{ ...pass().segments[0], load_id }], ...over });
  const decisions = () => screen.queryAllByRole('button', { name: /^(Keep|Remove) pass/ }).map((b) => b.getAttribute('aria-label'));

  it('offers Remove, with a reason, on the only pass past the filing limit (#3858)', async () => {
    overlongTank();
    rpc.mockResolvedValueOnce({ data: work({ passes: [from('R1', 'L1'), from('R2', 'OK')] }), error: null })
      .mockResolvedValueOnce({ data: { success: true }, error: null })
      .mockResolvedValueOnce({ data: work({ passes: [from('R1', 'L1', { duplicate: false, review_decision: 'removed' }), from('R2', 'OK', { duplicate: false })] }), error: null });
    show();
    // A long chain is read in short requests: one long address fails at the gateway and loses every tank.
    await waitFor(() => expect(inputReads).toEqual([50, 50, 3]));
    expect(await screen.findByText(/^This pass cannot be filed.*Remove it only if it is the repeat.*If it is real spraying, do not remove it, even when another pass is the repeat: leave them and report it/)).toBeVisible();
    expect(screen.getByText('Differs from the other pass on this field and day in: gallons per acre, tanks.')).toBeVisible();
    expect(decisions()).toEqual([expect.stringMatching(/^Remove pass .*, pass 1$/)]);
    fireEvent.click(screen.getByRole('button', { name: /^Remove pass/ }));
    fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'Logged twice' } });
    fireEvent.click(screen.getByRole('button', { name: 'Remove pass' }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('review_field_work_pass', expect.objectContaining({ p_record_id: 'R1', p_decision: 'removed', p_reason: 'Logged twice', p_expected_version: 3 })));
    expect(await screen.findByRole('button', { name: /^Restore pass .*, pass 1$/ })).toBeVisible();
  });

  it('a closed job with many tanks reads them in short requests, and a pass past the filing limit can be edited or removed', async () => {
    overlongTank();
    tables.field_load_jobs = tables.field_loads.map((row) => ({ load_id: (row as { id: string }).id }));
    usageRpc.mockResolvedValueOnce({ data: usage({ status: 'completed', open_correction_id: 'C1' }), error: null });
    rpc.mockResolvedValueOnce({ data: work({ status: 'completed', passes: [from('R1', 'L1'), from('R2', 'OK')] }), error: null });
    loadReads = [];
    show({ isAdmin: true });
    expect(await screen.findByRole('button', { name: /^Edit pass .*, pass 1$/ })).toBeVisible();
    expect(screen.getByRole('button', { name: /^Remove pass .*, pass 1$/ })).toBeVisible();
    expect(loadReads).toEqual([50, 50, 3]);
  });

  it('a readable pass beside two over-long ones is told the same next step as they are', async () => {
    overlongTank();
    tables.job_applied_records.push({ id: 'R3', carrier_rate_gpa: 5 });
    rpc.mockResolvedValueOnce({ data: work({ passes: [from('R1', 'L1'), from('R2', 'OK'), from('R3', 'L1')] }), error: null });
    show();
    expect(await screen.findByText(/^Passes 1 and 3 cannot be filed.*Leave all these passes and report it/)).toBeVisible();
    expect(screen.getAllByText(/^This pass cannot be filed.*Leave them and report it/)).toHaveLength(2);
    expect(screen.queryByText(/Settle that first|remove it, then keep/)).not.toBeInTheDocument();
    expect(decisions()).toEqual([]);
  });

  it('someone who may not remove the over-long pass is told who can', async () => {
    overlongTank();
    rpc.mockResolvedValueOnce({ data: work({ passes: [from('R1', 'L1'), from('R2', 'OK')] }), error: null });
    show({ isAdmin: false });
    expect(await screen.findByText(/Only an admin, the job's creator or whoever entered this pass can remove it\.$/)).toBeVisible();
    expect(decisions()).toEqual([]);
  });

  it('two passes past the filing limit both wait, with a next step', async () => {
    overlongTank();
    rpc.mockResolvedValueOnce({ data: work({ passes: [from('R1', 'L1'), from('R2', 'L1')] }), error: null });
    show();
    expect(await screen.findByText(/^This pass cannot be filed.*Pass 2 has the same problem.*Leave them and report it/)).toBeVisible();
    expect(screen.getByText(/^This pass cannot be filed.*Pass 1 has the same problem/)).toBeVisible();
    expect(decisions()).toEqual([]);
  });

  it.each(['tank', 'rate'])('waits on every pass, over-long or not, while another pass has no readable %s', async (gap) => {
    overlongTank();
    if (gap === 'tank') tables.job_applied_records.push({ id: 'R3', carrier_rate_gpa: 5 });
    rpc.mockResolvedValueOnce({ data: work({ passes: [from('R1', 'L1'), from('R2', 'OK'), from('R3', gap === 'tank' ? 'missing' : 'OK')] }), error: null });
    show();
    expect(await screen.findAllByText(/could not load\. Refresh before keeping or removing this pass/)).toHaveLength(3);
    expect(decisions()).toEqual([]);
  });

  it('an over-long pass on a field that cannot be told apart still waits', async () => {
    overlongTank();
    tables.fields = [];
    const fields = ['F1', 'F2'].map((field_id) => ({ ...work().fields[0], field_id }));
    rpc.mockResolvedValueOnce({ data: work({ fields, passes: [from('R1', 'L1'), from('R2', 'OK')] }), error: null });
    show();
    expect(await screen.findAllByText(/same name as another\. Refresh to tell them apart before changing this pass/)).toHaveLength(2);
    expect(decisions()).toEqual([]);
  });

  // Safeguard only: get_field_job_work never flags a removed pass as a duplicate today, so staff do not see these lines.
  it('a removed pass, if the reader ever flags one, names each live match by number, once (#3858)', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    tables.job_applied_records = ['R1', 'R2', 'R3'].map((id) => ({ id, carrier_rate_gpa: 10 }));
    rpc.mockResolvedValueOnce({ data: work({ passes: [from('R1', 'L1', { review_decision: 'removed' }), from('R2', 'L1'), from('R3', 'L1')] }), error: null });
    show();
    const card = (await screen.findByText('Removed')).closest('li')!;
    expect(within(card).getAllByText(/^Matches/).map((line) => line.textContent))
      .toEqual(['Matches pass 2 in every detail shown.', 'Matches pass 3 in every detail shown.']);
    expect(errors.mock.calls.filter(([text]) => String(text).includes('same key'))).toEqual([]);
    errors.mockRestore();
  });

  it.each([['job_applied_records', 'readPassRates'], ['job_applied_record_crew', 'readPassCrew']])('reports a failed %s read, without its figures (#3858)', async (table, action) => {
    failing = { [table]: { message: 'read failed for 12345' } };
    rpc.mockResolvedValueOnce({ data: work({ passes: [pass({ duplicate: true })] }), error: null });
    show();
    expect(await screen.findByText(/could not load\. Refresh before keeping or removing this pass/)).toBeVisible();
    expect(captureException.mock.calls).toEqual([[new Error('read failed for #'), { tags: { source: 'fieldWorkDetails', action } }]]);
  });

  it('identifies the matching pair among three look-alikes (#3728)', async () => {
    tables.job_applied_records.push({ id: 'R3', carrier_rate_gpa: 10 });
    const passes = ['R1', 'R2', 'R3'].map((record_id) => pass({ record_id, duplicate: true }));
    rpc.mockResolvedValueOnce({ data: work({ passes }), error: null });
    show();
    const cards = (await screen.findAllByText('Possible duplicate')).map((badge) => badge.closest('li')!);
    expect(cards[0]).toHaveTextContent('Matches pass 3');
    expect(cards[0]).toHaveTextContent('Differs from pass 2 in gallons per acre');
    expect(cards[1]).toHaveTextContent('Differs from pass 3 in gallons per acre');
    expect(cards[2]).toHaveTextContent('Matches pass 1');
  });

  it('look-alikes compare the crew members filed, not their names (Sol r1)', async () => {
    tables.job_applied_records = [{ id: 'R1', carrier_rate_gpa: 10 }, { id: 'R2', carrier_rate_gpa: 10 }];
    tables.job_applied_record_crew = [{ application_record_id: 'R1', member_name_snapshot: 'Ann Crew' }, { application_record_id: 'R2', member_name_snapshot: 'Ann Crew' }];
    rpc.mockResolvedValueOnce({ data: work({ passes: [pass({ duplicate: true, crew_member_ids: ['M1'] }), pass({ record_id: 'R2', duplicate: true, crew_member_ids: ['M9'] })] }), error: null });
    show();
    expect(await screen.findAllByText('Differs from the other pass on this field and day in: crew.')).toHaveLength(2);
  });

  it('look-alikes compare the saved rate, not its rounded text (Sol r3)', async () => {
    tables.job_applied_records = [{ id: 'R1', carrier_rate_gpa: 8.0001 }, { id: 'R2', carrier_rate_gpa: 8.0004 }];
    rpc.mockResolvedValueOnce({ data: work({ passes: [pass({ duplicate: true }), pass({ record_id: 'R2', duplicate: true })] }), error: null });
    show();
    expect(await screen.findAllByText('Differs from the other pass on this field and day in: gallons per acre.')).toHaveLength(2);
  });

  it('a zero-acre note on the same field and day is not a look-alike (Sol r1)', async () => {
    tables.job_applied_records = [{ id: 'R1', carrier_rate_gpa: 10 }, { id: 'R2', carrier_rate_gpa: 10 }, { id: 'R3', carrier_rate_gpa: 10 }];
    rpc.mockResolvedValueOnce({ data: work({ passes: [pass({ duplicate: true }), pass({ record_id: 'R2', duplicate: true }), pass({ record_id: 'R3', applied_acres: 0, notes: 'missed the corner' })] }), error: null });
    show();
    expect(await screen.findAllByText('Matches the other pass on this field and day in every detail shown.')).toHaveLength(2);
  });

  it('look-alike passes show weather, crew and restricted-use answers, and say where they differ (#3446)', async () => {
    tables.job_applied_records = [{ id: 'R1', carrier_rate_gpa: 10 }, { id: 'R2', carrier_rate_gpa: 10 }];
    tables.job_applied_record_crew = [{ application_record_id: 'R1', member_name_snapshot: 'Ann Crew' }];
    const weather = { time: '09:00', temp_f: 70, wind_direction: 'NW', wind_mph: 5, humidity_pct: 40 };
    const answered = { ...pass().field, rup_values: [{ prompt_id: 'P1', label: 'Wind check', product_id: null, value: 'Done' }] };
    rpc.mockResolvedValueOnce({ data: work({ passes: [pass({ duplicate: true, start_weather: weather, crew_member_ids: ['M1'] }), pass({ record_id: 'R2', duplicate: true, field: answered })] }), error: null });
    show();
    expect(await screen.findByText('Weather: start 09:00: 70°F, wind NW 5 mph, 40% humidity')).toBeInTheDocument();
    expect(screen.getByText('Crew: Ann Crew')).toBeInTheDocument();
    expect(screen.getByText('Restricted-use answers: Wind check: Done')).toBeInTheDocument();
    expect(screen.getAllByText('Differs from the other pass on this field and day in: weather, crew, restricted-use answers.')).toHaveLength(2);
  });

  it('look-alike passes that match in every shown detail say so', async () => {
    tables.job_applied_records = [{ id: 'R1', carrier_rate_gpa: 10 }, { id: 'R2', carrier_rate_gpa: 10 }];
    rpc.mockResolvedValueOnce({ data: work({ passes: [pass({ duplicate: true }), pass({ record_id: 'R2', duplicate: true })] }), error: null });
    show();
    expect(await screen.findAllByText('Matches the other pass on this field and day in every detail shown.')).toHaveLength(2);
    expect(screen.getAllByText('Crew: none')).toHaveLength(2);
    expect(screen.getAllByText('Weather: none recorded')).toHaveLength(2);
  });

  it('the link picker keeps Link off when the farm and FSA numbers cannot load (Luna r1)', async () => {
    const noteOnly = pass({ field: { ...pass().field, field_id: null, field_name: null, extra_field: true, extra_field_note: 'corner' } } as Partial<FieldWorkPass>);
    rpc.mockResolvedValueOnce({ data: work({ passes: [noteOnly] }), error: null })
      .mockResolvedValueOnce({ data: [{ field_id: 'F7', field_name: 'Creek', acres: 20 }], error: null });
    show();
    fireEvent.click(await screen.findByRole('button', { name: /^Link pass .* to a field/ }));
    tableError = { message: 'permission denied' };
    expect(await screen.findByText(/The farm and FSA numbers could not load, so Link stays off/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Link' })).toBeDisabled();
  });

  it('the link picker tells same-named fields apart by acres, and holds back ones it cannot (#3430)', async () => {
    tables.fields = [['F7', 20], ['F8', 35], ['F9', 10], ['F10', 10]].map(([id, size]) => ({ id, total_acres: size }));
    const noteOnly = pass({ field: { ...pass().field, field_id: null, field_name: null, extra_field: true, extra_field_note: 'corner by the creek' } } as Partial<FieldWorkPass>);
    rpc.mockResolvedValueOnce({ data: work({ fields: [], passes: [noteOnly] }), error: null })
      .mockResolvedValueOnce({ data: [{ field_id: 'F7', field_name: 'Creek', acres: 20 }, { field_id: 'F8', field_name: 'Creek', acres: 35 },
        { field_id: 'F9', field_name: 'Pond', acres: 10 }, { field_id: 'F10', field_name: 'Pond', acres: 10 }], error: null });
    show();
    fireEvent.click(await screen.findByRole('button', { name: /^Link pass .* to a field/ }));
    expect(await screen.findByRole('option', { name: 'Creek · 20 ac field (extra, 20 ac)' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Creek · 35 ac field (extra, 35 ac)' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Pond/ })).not.toBeInTheDocument();
    expect(screen.getByText(/2 fields share a name and could not be told apart/)).toBeInTheDocument();
  });

  it('a planned and an extra field with the same name and field size are withheld, whatever the planned acres (Sol r1, r2)', async () => {
    tables.fields = [];
    const noteOnly = pass({ field: { ...pass().field, field_id: null, field_name: null, extra_field: true, extra_field_note: 'corner' } } as Partial<FieldWorkPass>);
    // Sol r2: a job planning 20 of a 35-acre field must not look different from another 35-acre field of that name.
    tables.fields = [{ id: 'F1', total_acres: 35 }, { id: 'F7', total_acres: 35 }];
    const planned = { ...work().fields[0], field_id: 'F1', field_name: 'Creek', planned_acres: 20 };
    rpc.mockResolvedValueOnce({ data: work({ fields: [planned], passes: [noteOnly] }), error: null })
      .mockResolvedValueOnce({ data: [{ field_id: 'F7', field_name: 'Creek', acres: 35 }], error: null });
    show();
    fireEvent.click(await screen.findByRole('button', { name: /^Link pass .* to a field/ }));
    expect(await screen.findByText(/2 fields share a name and could not be told apart/)).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Creek/ })).not.toBeInTheDocument();
  });

  it('a carried-in product with no stock-unit conversion is named, and the office can still decide (Luna r1, Sol r2)', async () => {
    tables.field_loads = [
      { id: 'L1', confirmed_at: '2026-12-01T14:00:00Z', finished_gallons: 300, mixed_by_name: 'Pat Mixer', current_revision_id: 'V1', carried_in_gallons: 100, carried_in_from_load_id: 'L0' },
      { id: 'L0', confirmed_at: '2026-11-30T14:00:00Z', finished_gallons: 200, mixed_by_name: 'Pat Mixer', current_revision_id: 'V0', carried_in_gallons: 0, carried_in_from_load_id: null }];
    tables.field_load_inputs = [{ load_id: 'L0', revision_id: 'V0', product_name: 'Oddunit', input_amount: 3, input_unit: 'bag', stock_amount: null, stock_unit: null }];
    rpc.mockResolvedValueOnce({ data: work({ passes: [pass({ duplicate: true }), pass({ record_id: 'R2', duplicate: true })] }), error: null });
    show();
    expect(await screen.findAllByText(/holding Oddunit \(amount unknown: no stock-unit conversion\)$/)).toHaveLength(2);
    expect(screen.queryByText(/could not load\. Refresh before keeping/)).not.toBeInTheDocument();
  });

  it('a restricted-use answer for a product names the product (Luna r1)', async () => {
    tables.products = [{ id: 'PX', product_name: 'Strongkill' }];
    const answered = { ...pass().field, rup_values: [{ prompt_id: 'P1', label: 'Buffer checked', product_id: 'PX', value: 'Yes' }] };
    rpc.mockResolvedValueOnce({ data: work({ passes: [pass({ field: answered })] }), error: null });
    show();
    expect(await screen.findByText('Restricted-use answers: Buffer checked (Strongkill): Yes')).toBeInTheDocument();
  });

  it('a crew read that may be cut off holds look-alike decisions (Luna r1)', async () => {
    tables.job_applied_record_crew = Array.from({ length: 1000 }, (_, i) => ({ application_record_id: 'R1', member_name_snapshot: `M${i}` }));
    rpc.mockResolvedValueOnce({ data: work({ passes: [pass({ duplicate: true })] }), error: null });
    show();
    expect(await screen.findByText('Tank details, gallons per acre or crew could not load. Refresh before keeping or removing this pass.')).toBeInTheDocument();
  });

  it('a tank corrected while the close confirmation is open withdraws it', async () => {
    const corrected = pass({ segments: [{ segment_id: 'S1', load_id: 'L1', applied_acres: 40, changed: true, current_revision_id: 'V2' }] });
    rpc.mockResolvedValueOnce({ data: work(), error: null })
      .mockResolvedValueOnce({ data: work(), error: null })
      .mockResolvedValueOnce({ data: work({ passes: [corrected] }), error: null });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Close job' }));
    await screen.findByText('Close this job?');
    fireEvent.click(screen.getAllByRole('button', { name: 'Close job' }).at(-1)!);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringContaining('changed while the confirmation was open')));
    expect(rpc.mock.calls.some((c) => c[0] === 'close_field_job')).toBe(false);
  });

  it('a refused Remove keeps its dialog and the typed reason', async () => {
    rpc.mockResolvedValueOnce({ data: work({ passes: [pass({ duplicate: true })] }), error: null })
      .mockResolvedValueOnce({ data: null, error: { message: 'FIELD_PASS_CHANGED: This pass changed. Reload it before reviewing.' } })
      .mockResolvedValueOnce({ data: work({ passes: [pass({ duplicate: true })] }), error: null });
    show();
    fireEvent.click(await screen.findByRole('button', { name: /^Remove pass North/ }));
    const reason = await screen.findByRole('textbox');
    fireEvent.change(reason, { target: { value: 'Typed twice' } });
    fireEvent.click(screen.getByRole('button', { name: /^Remove pass$/ }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', 'This pass changed. Reload it before reviewing.'));
    expect(screen.getByRole('textbox')).toHaveValue('Typed twice');
  });

  it('a pass changed by someone else withdraws its open Remove dialog', async () => {
    rpc.mockResolvedValueOnce({ data: work({ passes: [pass({ duplicate: true })] }), error: null })
      .mockResolvedValueOnce({ data: null, error: { message: 'FIELD_PASS_CHANGED: This pass changed. Reload it before reviewing.' } })
      .mockResolvedValueOnce({ data: work({ passes: [pass({ duplicate: true, entry_version: 4 })] }), error: null });
    show();
    fireEvent.click(await screen.findByRole('button', { name: /^Remove pass North/ }));
    fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'Typed twice' } });
    fireEvent.click(screen.getByRole('button', { name: /^Remove pass$/ }));
    await waitFor(() => expect(screen.queryByRole('textbox')).not.toBeInTheDocument());
    expect(rpc.mock.calls.filter((c) => c[0] === 'review_field_work_pass')).toHaveLength(1);
  });

  it('a removed pass on an off-plan field with the same name is told apart, or held', async () => {
    const offPlan = pass({ record_id: 'R2', review_decision: 'removed', review_reason: 'Wrong field',
      field: { ...pass().field, field_id: 'F2', field_name: 'North' } });
    tables.fields = [
      { id: 'F1', county: null, fsa_farm_number: '12', fsa_tract_number: null, fsa_field_number: null, customer: { farm_name: 'Hill Farm' } },
      { id: 'F2', county: null, fsa_farm_number: '99', fsa_tract_number: null, fsa_field_number: null, customer: { farm_name: 'Lake Farm' } },
    ];
    rpc.mockResolvedValueOnce({ data: work({ passes: [pass(), offPlan] }), error: null });
    const view = show();
    expect(await screen.findByText(/^North \(Lake Farm · FSA farm 99\) · Dec 1, 2026/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Restore pass North \(Lake Farm/ })).toBeInTheDocument();
    view.unmount();
    tables.fields = [];
    rpc.mockResolvedValueOnce({ data: work({ passes: [pass(), offPlan] }), error: null });
    show();
    expect(await screen.findAllByText('This field has the same name as another. Refresh to tell them apart before changing this pass.')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /^Restore pass/ })).not.toBeInTheDocument();
  });

  it('a customer changed by someone else withdraws the close and asks for a reload; nothing is filed', async () => {
    rpc.mockResolvedValueOnce({ data: work(), error: null })
      .mockResolvedValueOnce({ data: work(), error: null })
      .mockResolvedValueOnce({ data: work(), error: null });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Close job' }));
    await screen.findByText('Close this job?');
    creator.mockReturnValue({ data: { created_by: 'someone-else', customer_id: 'C2' }, error: null });
    fireEvent.click(screen.getAllByRole('button', { name: 'Close job' }).at(-1)!);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringMatching(/customer was changed by someone else\. Reload the page/)));
    expect(rpc.mock.calls.some((c) => c[0] === 'close_field_job')).toBe(false);
    expect(onWritten).not.toHaveBeenCalled();
  });

  it('End unsprayed is offered only once a tank is confirmed for the job', async () => {
    tables.field_load_jobs = [];
    rpc.mockResolvedValueOnce({ data: work({ applied_acres: 0, passes: [] }), error: null });
    show();
    expect(await screen.findByRole('button', { name: 'Close job' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'End unsprayed' })).not.toBeInTheDocument();
  });

  it('a job edit made while the close confirmation is open withdraws it', async () => {
    rpc.mockResolvedValueOnce({ data: work(), error: null }).mockResolvedValueOnce({ data: work(), error: null });
    const view = show();
    fireEvent.click(await screen.findByRole('button', { name: 'Close job' }));
    await screen.findByText('Close this job?');
    view.rerender(<MemoryRouter><FieldWorkReview jobId="J1" actorId="u1" applicators={[]} vehicles={[]} isAdmin hasUnsavedEdits chemicalsLoading={false} shownCustomerId="C1" onWritten={onWritten} onRead={onRead} /></MemoryRouter>);
    await waitFor(() => expect(screen.queryByText('Close this job?')).not.toBeInTheDocument());
    // Saving the edit must not bring the old confirmation back.
    view.rerender(<MemoryRouter><FieldWorkReview jobId="J1" actorId="u1" applicators={[]} vehicles={[]} isAdmin hasUnsavedEdits={false} chemicalsLoading={false} shownCustomerId="C1" onWritten={onWritten} onRead={onRead} /></MemoryRouter>);
    await screen.findByRole('button', { name: 'Close job' });
    expect(screen.queryByText('Close this job?')).not.toBeInTheDocument();
    expect(rpc.mock.calls.some((c) => c[0] === 'close_field_job')).toBe(false);
  });

  it('products still loading into the job hold Close and End unsprayed, and say so', async () => {
    rpc.mockResolvedValueOnce({ data: work({ applied_acres: 0, passes: [] }), error: null });
    show({ chemicalsLoading: true });
    expect(await screen.findByRole('button', { name: 'Close job' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'End unsprayed' })).toBeDisabled();
    expect(screen.getByText(/Products are still loading into this job/)).toBeInTheDocument();
    expect(screen.queryByText(/Save or discard your job edits/)).not.toBeInTheDocument();
  });

  const view = (chemicalsLoading: boolean, hasUnsavedEdits = false) => (
    <MemoryRouter><FieldWorkReview jobId="J1" actorId="u1" applicators={[]} vehicles={[]} isAdmin hasUnsavedEdits={hasUnsavedEdits}
      chemicalsLoading={chemicalsLoading} shownCustomerId="C1" onWritten={onWritten} onRead={onRead} /></MemoryRouter>
  );

  it('products that start loading while Close re-reads the work keep the confirmation from opening', async () => {
    let answer: (value: unknown) => void = () => {};
    rpc.mockResolvedValueOnce({ data: work(), error: null }).mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const page = render(view(false));
    fireEvent.click(await screen.findByRole('button', { name: 'Close job' }));
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(2));
    page.rerender(view(true));
    await act(async () => { answer({ data: work(), error: null }); });
    // The load ends without changing the job: the old press must not open a confirmation by itself.
    page.rerender(view(false));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close job' })).toBeEnabled());
    expect(screen.queryByText('Close this job?')).not.toBeInTheDocument();
  });

  it('a load that starts and is cancelled while Close re-reads the work also ends that Close', async () => {
    let answer: (value: unknown) => void = () => {};
    rpc.mockResolvedValueOnce({ data: work(), error: null }).mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const page = render(view(false));
    fireEvent.click(await screen.findByRole('button', { name: 'Close job' }));
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(2));
    page.rerender(view(true));
    page.rerender(view(false));
    await act(async () => { answer({ data: work(), error: null }); });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close job' })).toBeEnabled());
    expect(toast).toHaveBeenCalledWith('info', expect.stringMatching(/Save or discard any changes, then press Close job again/));
    expect(screen.queryByText('Close this job?')).not.toBeInTheDocument();
  });

  it('a Close pressed just as the products land ends once the page counts them as unsaved', async () => {
    let answer: (value: unknown) => void = () => {};
    rpc.mockResolvedValueOnce({ data: work(), error: null }).mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const page = render(view(true));
    expect(await screen.findByRole('button', { name: 'Close job' })).toBeDisabled();
    page.rerender(view(false));
    fireEvent.click(screen.getByRole('button', { name: 'Close job' }));
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(2));
    page.rerender(view(false, true));
    await act(async () => { answer({ data: work(), error: null }); });
    await waitFor(() => expect(toast).toHaveBeenCalledWith('info', expect.stringMatching(/Save or discard any changes, then press Close job again/)));
    expect(screen.queryByText('Close this job?')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close job' })).toBeDisabled();
  });

  it('products that start loading withdraw an open End unsprayed for good', async () => {
    rpc.mockResolvedValueOnce({ data: work({ applied_acres: 0, passes: [] }), error: null });
    const page = render(view(false));
    fireEvent.click(await screen.findByRole('button', { name: 'End unsprayed' }));
    await screen.findByText('End this job unsprayed?');
    page.rerender(view(true));
    await waitFor(() => expect(screen.queryByText('End this job unsprayed?')).not.toBeInTheDocument());
    page.rerender(view(false));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close job' })).toBeEnabled());
    expect(screen.queryByText('End this job unsprayed?')).not.toBeInTheDocument();
  });

  it('products that start loading while a confirmed Close re-checks stop the close', async () => {
    let answer: (value: unknown) => void = () => {};
    rpc.mockResolvedValueOnce({ data: work(), error: null }).mockResolvedValueOnce({ data: work(), error: null })
      .mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const page = render(view(false));
    fireEvent.click(await screen.findByRole('button', { name: 'Close job' }));
    await screen.findByText('Close this job?');
    fireEvent.click(screen.getAllByRole('button', { name: 'Close job' }).at(-1)!);
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(3));
    page.rerender(view(true));
    await act(async () => { answer({ data: work(), error: null }); });
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringMatching(/The job was not closed/)));
    expect(rpc.mock.calls.some((c) => c[0] === 'close_field_job')).toBe(false);
  });

  it('unsaved job edits hold Close and End unsprayed', async () => {
    rpc.mockResolvedValueOnce({ data: work({ applied_acres: 0, passes: [] }), error: null });
    show({ hasUnsavedEdits: true });
    expect(await screen.findByRole('button', { name: 'Close job' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'End unsprayed' })).toBeDisabled();
    expect(screen.getByText(/Save or discard your job edits/)).toBeInTheDocument();
  });

  it('unsaved job edits hold Link: the link takes its payer from the saved customer', async () => {
    const noteOnly = pass({ field: { ...pass().field, field_id: null, field_name: null, extra_field: true, extra_field_note: 'corner by the creek' } } as Partial<FieldWorkPass>);
    rpc.mockResolvedValueOnce({ data: work({ passes: [noteOnly] }), error: null })
      .mockResolvedValueOnce({ data: [], error: null });
    show({ hasUnsavedEdits: true });
    fireEvent.click(await screen.findByRole('button', { name: /^Link pass .* to a field/ }));
    fireEvent.change(await screen.findByLabelText('Field'), { target: { value: 'F1' } });
    expect(screen.getByText(/Save or discard your job edits before linking/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Link' })).toBeDisabled());
    expect(rpc.mock.calls.some((c) => c[0] === 'link_field_work_pass_field')).toBe(false);
  });

  it('Keep sends the pass version it saw; Remove asks for a reason', async () => {
    rpc.mockResolvedValueOnce({ data: work({ passes: [pass({ duplicate: true })] }), error: null })
      .mockResolvedValueOnce({ data: { success: true }, error: null })
      .mockResolvedValueOnce({ data: work({ passes: [pass({ review_decision: 'kept', entry_version: 4 })] }), error: null });
    show();
    fireEvent.click(await screen.findByRole('button', { name: /^Keep pass North/ }));
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(3));
    expect(rpc.mock.calls[1]).toEqual(['review_field_work_pass', expect.objectContaining({
      p_record_id: 'R1', p_decision: 'kept', p_reason: null, p_expected_version: 3 })]);
    expect(await screen.findByText('Kept')).toBeInTheDocument();
  });

  it('the job creator may remove any pass', async () => {
    creator.mockReturnValueOnce({ data: { created_by: 'u1', customer_id: 'C1' }, error: null });
    rpc.mockResolvedValueOnce({ data: work(), error: null });
    show({ isAdmin: false });
    expect(await screen.findByRole('button', { name: /^Remove pass North/ })).toBeInTheDocument();
  });

  it('Remove is offered only to an admin or the job creator, or on a pass the viewer entered', async () => {
    rpc.mockResolvedValueOnce({ data: work({ passes: [pass(), pass({ record_id: 'R2', created_by: 'u1', field: { ...pass().field, field_id: 'F2', field_name: 'South' } })] }), error: null });
    show({ isAdmin: false });
    expect(await screen.findByRole('button', { name: /^Remove pass South/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Remove pass North/ })).not.toBeInTheDocument();
  });

  it('closing acres sends the total and reason; a refusal is shown in plain words', async () => {
    const field = { field_id: 'F1', field_name: 'North', planned_acres: 100, sprayed_acres: 60, closed_acres: 0, acres_left: 40, reported_acres_left: 10 };
    rpc.mockResolvedValueOnce({ data: work({ fields: [field] }), error: null })
      .mockResolvedValueOnce({ data: null, error: { message: "FIELD_WORK_CLOSURE_TOO_LARGE: Closed acres cannot exceed the field's planned or reported remaining acres." } })
      .mockResolvedValueOnce({ data: work({ fields: [field] }), error: null });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Close remaining acres on North' }));
    expect(screen.getByLabelText('Acres to close')).toHaveValue(10);
    fireEvent.change(screen.getByLabelText('Acres to close'), { target: { value: '500' } });
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Too wet' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(3));
    expect(rpc.mock.calls[1]).toEqual(['close_field_remaining_acres', expect.objectContaining({
      p_job_id: 'J1', p_field_id: 'F1', p_acres: 500, p_reason: 'Too wet' })]);
    expect(toast).toHaveBeenCalledWith('error', "Closed acres cannot exceed the field's planned or reported remaining acres.");
    // A refused save keeps the dialog and what was typed, so it can be corrected.
    expect(screen.getByLabelText('Acres to close')).toHaveValue(500);
    expect(screen.getByLabelText('Reason')).toHaveValue('Too wet');
  });

  it('a closed job shows no actions', async () => {
    rpc.mockResolvedValueOnce({ data: work({ status: 'completed', passes: [pass({ duplicate: true })] }), error: null });
    show();
    expect(await screen.findByText('Closed', { selector: 'span' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^(Keep|Remove) pass/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Close job' })).not.toBeInTheDocument();
  });

  it('a job ended unsprayed or cancelled is not labelled as closed with spraying', async () => {
    rpc.mockResolvedValueOnce({ data: work({ status: 'completed', applied_acres: 0, passes: [] }), error: null });
    const view = show();
    expect(await screen.findByText('Closed · nothing sprayed', { selector: 'span' })).toBeInTheDocument();
    view.unmount();
    rpc.mockResolvedValueOnce({ data: work({ status: 'cancelled', passes: [] }), error: null });
    show();
    expect(await screen.findByText('Cancelled', { selector: 'span' })).toBeInTheDocument();
  });

  it('names a tank that holds only water before Close, unless a carried mix put product in it', async () => {
    tables.field_load_inputs = [{ load_id: 'L1', revision_id: 'V1', product_name: 'Weedout', input_amount: 0, input_unit: 'gal' }];
    rpc.mockResolvedValue({ data: work(), error: null });
    const first = show();
    expect(await screen.findByText(/Tank L1, mixed .* holds only water/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close job' })).toBeDisabled();
    first.unmount();
    // The same water on top of an earlier tank that held product: the mix carries it, so Close is offered.
    tables.field_loads = [
      { id: 'L1', confirmed_at: '2026-12-01T14:00:00Z', finished_gallons: 300, mixed_by_name: 'Pat Mixer', current_revision_id: 'V1', carried_in_gallons: 100, carried_in_from_load_id: 'L0' },
      { id: 'L0', confirmed_at: '2026-11-30T14:00:00Z', finished_gallons: 200, mixed_by_name: 'Pat Mixer', current_revision_id: 'V0', carried_in_gallons: 0, carried_in_from_load_id: null }];
    tables.field_load_inputs = [...tables.field_load_inputs,
      { load_id: 'L0', revision_id: 'V0', product_name: 'Weedout', input_amount: 10, input_unit: 'gal', stock_amount: 10, stock_unit: 'gal' }];
    show();
    expect(await screen.findByRole('button', { name: 'Close job' })).toBeEnabled();
    expect(screen.queryByText(/holds only water/)).not.toBeInTheDocument();
  });

  it('a failed usage read says so and leaves the pass review working', async () => {
    usageRpc.mockResolvedValue({ data: null, error: { message: 'FIELD_WORK_OFFICE_ONLY: Only the office can see planned and actual product.' } });
    rpc.mockResolvedValue({ data: work(), error: null });
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('Only the office can see planned and actual product.');
    expect(screen.getByRole('button', { name: 'Close job' })).toBeEnabled();
  });

  it('an open correction makes passes editable again, but never Close or End unsprayed', async () => {
    const correction = { id: 'C1', reason: 'Wrong field', had_invoice: false, opened_by_name: 'Olive Office', opened_at: '2026-12-02T15:00:00Z', closed_at: null,
      billable_before: [], billable_after: null, usage_changed: false };
    usageRpc.mockResolvedValue({ data: usage({ status: 'completed', corrections: [correction], open_correction_id: 'C1' }), error: null });
    rpc.mockResolvedValue({ data: work({ status: 'completed' }), error: null });
    show();
    expect(await screen.findByText('Being corrected')).toBeInTheDocument();
    expect(screen.getByText('Reason: Wrong field')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Remove pass/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Close job' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /unsprayed/i })).not.toBeInTheDocument();
  });

  it('on a closed job hides Restore from someone the database refuses; the creator still sees it', async () => {
    const open = { status: 'completed' as const, open_correction_id: 'C1', corrections: [{ id: 'C1', reason: 'x', had_invoice: false, opened_by_name: null,
      opened_at: '2026-12-02T15:00:00Z', closed_at: null, billable_before: [], billable_after: null, usage_changed: false }] };
    usageRpc.mockResolvedValue({ data: usage(open), error: null });
    rpc.mockResolvedValue({ data: work({ status: 'completed', passes: [pass({ review_decision: 'removed', review_reason: 'dup', duplicate: true })] }), error: null });
    const first = show({ isAdmin: false });
    await screen.findByText('Being corrected');
    expect(screen.queryByRole('button', { name: /^(Restore|Keep) pass/ })).not.toBeInTheDocument();
    first.unmount();
    creator.mockImplementation(() => ({ data: { created_by: 'u1', customer_id: 'C1' }, error: null }));
    show({ isAdmin: false });
    expect(await screen.findByRole('button', { name: /^Restore pass/ })).toBeInTheDocument();
  });

  it('Finish correction re-reads and refuses when the passes moved behind the confirmation', async () => {
    const open = { status: 'completed' as const, open_correction_id: 'C1', corrections: [{ id: 'C1', reason: 'x', had_invoice: false, opened_by_name: null,
      opened_at: '2026-12-02T15:00:00Z', closed_at: null, billable_before: [], billable_after: null, usage_changed: false }] };
    usageRpc.mockResolvedValue({ data: usage(open), error: null });
    const done = work({ status: 'completed' });
    rpc.mockResolvedValueOnce({ data: done, error: null }).mockResolvedValueOnce({ data: done, error: null })
      .mockResolvedValue({ data: { ...done, passes: [pass({ entry_version: 9 })] }, error: null });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Finish correction' }));
    await screen.findByText('Finish this correction?');
    fireEvent.click(screen.getAllByRole('button', { name: 'Finish correction' }).at(-1)!);
    await waitFor(() => expect(screen.queryByText('Finish this correction?')).not.toBeInTheDocument());
    expect(rpc.mock.calls.some((c) => c[0] === 'finish_field_job_correction')).toBe(false);
    expect(toast).toHaveBeenCalledWith('error', expect.stringMatching(/^The correction is not finished\./));
  });

  it('keeps asking for cleared lots until every product on the spray record has one', async () => {
    usageRpc.mockResolvedValue({ data: usage({ status: 'completed', corrections: [{ id: 'C1', reason: 'x', had_invoice: false, opened_by_name: null,
      opened_at: '2026-12-02T15:00:00Z', closed_at: '2026-12-02T16:00:00Z', billable_before: [], billable_after: [], usage_changed: false }] }), error: null });
    rpc.mockResolvedValue({ data: work({ status: 'completed' }), error: null });
    tables.field_job_corrections = [{ lots_to_review: [{ application_record_id: 'A1' }] }, { lots_to_review: null }];
    tables.application_records = [{ id: 'A1', record_number: 'APP-7', product_data: [
      { product_id: 'P1', product_name: 'Weedout' }, { product_id: 'P2', product_name: 'Wetter' }, { product_id: null, product_name: 'Typed by hand' }] }];
    const first = show();
    expect(await screen.findByText('APP-7: no lot for Weedout, Wetter')).toBeInTheDocument();
    first.unmount();
    tables.application_record_lots = [{ application_record_id: 'A1', product_id: 'P1' }];
    const second = show();
    expect(await screen.findByText('APP-7: no lot for Wetter')).toBeInTheDocument();
    second.unmount();
    Object.assign(tables.application_records[0] as object, { being_corrected: true });
    const again = show();
    expect(await screen.findByText('APP-7 (being corrected): no lot for Wetter')).toBeInTheDocument();
    again.unmount();
    tables.application_record_lots.push({ application_record_id: 'A1', product_id: 'P2' });
    show();
    expect(await screen.findByText('Corrections (1)')).toBeInTheDocument();
    expect(screen.queryByText(/cleared the lots/)).not.toBeInTheDocument();
  });

  it('names every record and lot of a correction past one read (Sol)', async () => {
    usageRpc.mockResolvedValue({ data: usage({ status: 'completed', corrections: [{ id: 'C1', reason: 'x', had_invoice: false, opened_by_name: null,
      opened_at: '2026-12-02T15:00:00Z', closed_at: '2026-12-02T16:00:00Z', billable_before: [], billable_after: [], usage_changed: false }] }), error: null });
    rpc.mockResolvedValue({ data: work({ status: 'completed' }), error: null });
    const ids = Array.from({ length: 1001 }, (_, i) => `A${i}`);
    tables.field_job_corrections = [{ id: 'C1', lots_to_review: ids.map((application_record_id) => ({ application_record_id })) }];
    tables.application_records = ids.map((id) => ({ id, record_number: `APP-${id}`, product_data: [{ product_id: 'P1', product_name: 'Weedout' }] }));
    // The first record has over 1,000 lots of its own, and every other record but the last has its lot.
    tables.application_record_lots = [...Array.from({ length: 1001 }, (_, i) => ({ id: `x${i}`, application_record_id: 'A0', product_id: 'P1' })),
      ...ids.slice(1, -1).map((id) => ({ id: `L${id}`, application_record_id: id, product_id: 'P1' }))];
    show();
    expect(await screen.findByText('APP-A1000: no lot for Weedout')).toBeInTheDocument();
    expect(screen.getAllByText(/: no lot for Weedout$/)).toHaveLength(1);
    // A list of corrections cut short is said, not shown as the whole list.
    tables.field_job_corrections = Array.from({ length: 1001 }, () => ({ lots_to_review: null }));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('Could not check which spray records need their lots entered again. Refresh to try again.')).toBeInTheDocument();
  });

  const openC1 = { status: 'completed' as const, open_correction_id: 'C1', corrections: [{ id: 'C1', reason: 'x', had_invoice: false, opened_by_name: null,
    opened_at: '2026-12-02T15:00:00Z', closed_at: null, billable_before: [], billable_after: null, usage_changed: false }] };
  const north = { field_id: 'F1', field_name: 'North', planned_acres: 40, sprayed_acres: 40, closed_acres: 0, acres_left: 0, reported_acres_left: 0 };
  const south = { ...north, field_id: 'F2', field_name: 'South', sprayed_acres: 0, closed_acres: 30, acres_left: 10 };
  it.each([
    ['a planned field with no sprayed acres that is not closed in full', { fields: [north, south] },
      'South has no sprayed acres. Add its pass, or close all 40 ac of it as not sprayed.'],
    ['acres its last pass reported left', { fields: [{ ...north, closed_acres: 4, reported_acres_left: 5 }] },
      'The last pass on North reports 5 ac left. Close them as not sprayed, or correct that pass.'],
    ['a possible duplicate nobody decided', { passes: [pass(), pass({ record_id: 'R2', duplicate: true })] },
      'A pass may duplicate another on the same field and day. Keep or remove it first.'],
  ])('Finish correction waits, and says why, for %s (Sol)', async (_, over, reason) => {
    usageRpc.mockResolvedValue({ data: usage(openC1), error: null });
    rpc.mockResolvedValue({ data: work({ status: 'completed', ...over }), error: null });
    show();
    expect(await screen.findByText(reason)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Finish correction' })).toBeDisabled();
  });

  it.each([
    ['the field is closed in full', { fields: [north, { ...south, closed_acres: 40, acres_left: 0 }] }],
    ['the acres reported left are closed', { fields: [{ ...north, closed_acres: 5, reported_acres_left: 5 }] }],
    ['an unplanned field has no acres', { fields: [north, { ...south, planned_acres: 0, closed_acres: 0 }] }],
    // Then the job ends as unsprayed, and the database checks none of these.
    ['nothing on the job was sprayed', { applied_acres: 0, passes: [], fields: [{ ...north, sprayed_acres: 0 }, south] }],
  ])('Finish correction does not wait when %s', async (_, over) => {
    usageRpc.mockResolvedValue({ data: usage(openC1), error: null });
    rpc.mockResolvedValue({ data: work({ status: 'completed', ...over }), error: null });
    show();
    expect(await screen.findByRole('button', { name: 'Finish correction' })).toBeEnabled();
    expect(screen.queryByText('Before the correction can finish:')).not.toBeInTheDocument();
  });

  it.each([true, false])('Finish correction sends the open correction once the passes are the same, and tells the page if nothing was sprayed (%s)', async (unsprayed) => {
    const open = { status: 'completed' as const, open_correction_id: 'C1', corrections: [{ id: 'C1', reason: 'x', had_invoice: false, opened_by_name: null,
      opened_at: '2026-12-02T15:00:00Z', closed_at: null, billable_before: [], billable_after: null, usage_changed: false }] };
    usageRpc.mockResolvedValue({ data: usage(open), error: null });
    rpc.mockImplementation(async (name: string) => ({ data: name === 'finish_field_job_correction' ? { success: true, ended_unsprayed: unsprayed } : work({ status: 'completed' }), error: null }));
    show({ isAdmin: false });
    expect(await screen.findByText(/Only an admin can correct a tank/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Finish correction' }));
    await screen.findByText('Finish this correction?');
    rpc.mockImplementation(async (name: string) => { if (name === 'finish_field_job_correction') onPassesRead.mockClear(); return { data: name === 'finish_field_job_correction' ? { success: true, ended_unsprayed: unsprayed } : work({ status: 'completed' }), error: null }; });
    fireEvent.click(screen.getAllByRole('button', { name: 'Finish correction' }).at(-1)!);
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('finish_field_job_correction', { p_job_id: 'J1', p_correction_id: 'C1', p_idempotency_key: expect.any(String) }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('success', 'Correction finished.'));
    await waitFor(() => expect(onPassesRead).toHaveBeenCalled()); // so the page's harvest warning reads the corrected days
    expect(onWritten).toHaveBeenLastCalledWith('J1', 'completed', unsprayed);
  });

  it('a success anywhere in the panel clears what Billing was refused before', async () => {
    rpc.mockResolvedValue({ data: work(), error: null });
    const { result } = renderHook(() => useFieldWork('J1', 'u1'));
    await waitFor(() => expect(result.current.work).not.toBeNull());
    act(() => result.current.setRefusal({ action: 'invoice_field_job', text: 'Not ready yet.', typed: null, of: 's1' }));
    const attempt = (answers: () => Promise<{ success: boolean }>) => act(async () => { await result.current.send('decide_field_job_product', answers, ['decide_field_job_product', 'J1'], 'Saved.'); });
    await attempt(async () => { throw new Error('Failed to fetch'); });
    expect(result.current.refusal).not.toBeNull();
    await attempt(async () => ({ success: true }));
    expect(result.current.refusal).toBeNull();
  });

  it("another action's success leaves a label note's retry key alone, and drops the rest (Luna r2)", async () => {
    rpc.mockResolvedValue({ data: work(), error: null });
    const { result } = renderHook(() => useFieldWork('J1', 'u1'));
    await waitFor(() => expect(result.current.work).not.toBeNull());
    const used: string[] = [];
    const attempt = (scope: string[], lost = false) => act(async () => {
      await result.current.send(scope[0], async (key) => { used.push(key); if (lost) throw new Error('Failed to fetch'); return { success: true }; }, scope, 'Saved.');
    });
    const [note, decision, other] = [['save_field_job_label_note', 'J1', 'P1', 'L1', 'Agreed'], ['decide_field_job_product', 'J1', 'P1'], ['close_field_job', 'J1']];
    await attempt(note, true); await attempt(decision, true); await attempt(other); await attempt(note); await attempt(decision); await attempt(note);
    expect(used[3]).toBe(used[0]);
    expect(used[4]).not.toBe(used[1]);
    // Once the note itself was saved, the same words again are a new note.
    expect(used[5]).not.toBe(used[0]);
  });

  it('a note or no-charge confirmation with a lost reply keeps its retry key after leaving the job (Sol)', async () => {
    rpc.mockResolvedValue({ data: work(), error: null });
    const used: string[] = [];
    const visit = async (scope: string[], lost: boolean) => {
      const { result, unmount } = renderHook(() => useFieldWork('J1', 'u1'));
      await waitFor(() => expect(result.current.work).not.toBeNull());
      await act(async () => {
        await result.current.send(scope[0], async (key) => { used.push(key); if (lost) throw new Error('Failed to fetch'); return { success: true }; }, scope, 'Saved.');
      });
      unmount();
    };
    const [free, note] = [['confirm_field_job_zero_price', 'J1', 'P1', 'S1', 'Sample'], ['save_field_job_label_note', 'J1', 'P1', 'L1', 'Left']];
    await visit(free, true); await visit(note, true); await visit(free, false); await visit(note, false);
    expect(used[2]).toBe(used[0]);
    expect(used[3]).toBe(used[1]);
  });

  it('a note with a lost reply keeps its retry key through a page reload, for 10 minutes (Sol)', async () => {
    rpc.mockResolvedValue({ data: work(), error: null });
    const used: string[] = [];
    // A reload starts the page's code again: nothing in memory is left, only the tab's storage.
    const visit = async (lost: boolean, at: number) => {
      vi.resetModules();
      vi.spyOn(Date, 'now').mockReturnValue(at);
      const page = await import('./useFieldWork');
      const { result, unmount } = renderHook(() => page.useFieldWork('J1', 'u1'));
      await waitFor(() => expect(result.current.work).not.toBeNull());
      await act(async () => {
        await result.current.send('save_field_job_label_note', async (key) => { used.push(key); if (lost) throw new Error('Failed to fetch'); return { success: true }; },
          ['save_field_job_label_note', 'J1', 'P1', 'S1', 'Agreed'], 'Saved.');
      });
      unmount();
    };
    const start = 1_800_000_000_000;
    try {
      await visit(true, start); await visit(false, start + 60_000); await visit(true, start + 120_000); await visit(false, start + 120_000 + 11 * 60_000);
    } finally { vi.restoreAllMocks(); }
    expect(used[1]).toBe(used[0]);
    // Saved, so the same words are a new note; and so is a try long after the lost reply.
    expect(used[2]).not.toBe(used[0]);
    expect(used[3]).not.toBe(used[2]);
  });

  it('Finish correction stops when an earlier tank changed what this job used (Sol)', async () => {
    const open = { status: 'completed' as const, open_correction_id: 'C1', corrections: [{ id: 'C1', reason: 'x', had_invoice: false, opened_by_name: null,
      opened_at: '2026-12-02T15:00:00Z', closed_at: null, billable_before: [], billable_after: null, usage_changed: false }] };
    const tank = (used: number) => ({ load_id: 'L1', confirmed_at: '2026-12-01T14:00:00Z', vehicle_id: null, mixed_by_name: null, finished_gallons: 400, carried_in_gallons: 50,
      leftover_gallons: null, leftover_disposition: null, contents: [{ product_id: 'P1', customer_supplied: false, used }], acres_by_job: [] });
    usageRpc.mockResolvedValue({ data: usage({ ...open, tanks: [tank(10)] }), error: null });
    rpc.mockImplementation(async () => ({ data: work({ status: 'completed' }), error: null }));
    show({ isAdmin: true });
    fireEvent.click(await screen.findByRole('button', { name: 'Finish correction' }));
    await screen.findByText('Finish this correction?');
    usageRpc.mockResolvedValue({ data: usage({ ...open, tanks: [tank(12)] }), error: null });
    fireEvent.click(screen.getAllByRole('button', { name: 'Finish correction' }).at(-1)!);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.stringMatching(/correction is not finished/)));
    expect(rpc).not.toHaveBeenCalledWith('finish_field_job_correction', expect.anything());
  });
});
