/** Field work review on a closed job: "This is Rep A's job" is asked before the first change (Mason, 2026-12-25). */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { rpc, read, toast, auth } = vi.hoisted(() => ({
  rpc: vi.fn(), read: vi.fn(), toast: vi.fn(), auth: { profile: { id: 'rep-b', role: 'sales_rep' } },
}));
vi.mock('../../lib/db', () => ({
  supabaseUntyped: {
    rpc,
    from: (table: string) => {
      const rows = Promise.resolve({ data: [], error: null });
      const one = async () => ({ data: table === 'jobs' ? { created_by: 'rep-a', customer_id: 'C1' } : null, error: null });
      return { select: () => ({ eq: () => Object.assign(rows, { maybeSingle: one }), in: () => rows }) };
    },
  },
  assertRpcResult: (data: unknown) => data,
  sanitizeError: () => 'Something went wrong.',
}));
vi.mock('../../lib/jobOwners', () => ({ readOtherRepJobs: read }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
// Its own tests: FieldJobBilling.test.tsx.
vi.mock('./FieldJobBilling', () => ({ default: () => null }));

import { OtherRepWarningContext, useOtherRepWarning } from '../../hooks/useOtherRepWarning';
import type { FieldJobUsage, UsageProduct } from './fieldJobUsageModel';
import type { FieldJobWork } from './fieldWorkReviewModel';
import FieldWorkReview from './FieldWorkReview';
import OtherRepNotice from './OtherRepNotice';

const product = (over: Partial<UsageProduct>): UsageProduct => ({
  product_id: 'P1', product_name: 'Weedout', customer_supplied: false, unit: 'gal', planned: 10, actual: 12, difference_percent: 20, flagged: true,
  flag_reason: 'off_plan', decision: null, billable: null, has_price: true, zero_price_confirmed: false, state: 's1', ...over,
});
const correction = { id: 'C1', reason: 'Wrong acres', had_invoice: false, opened_by_name: null, opened_at: '2026-12-02T15:00:00Z', closed_at: null,
  billable_before: [], billable_after: null, usage_changed: false };
let work: FieldJobWork;
let usage: FieldJobUsage;
let failNext = false;
const onWritten = vi.fn();
const pageSave = vi.fn();

function JobPage({ loading = false }: { loading?: boolean }) {
  const warning = useOtherRepWarning(['J1']);
  return (
    <OtherRepWarningContext value={warning}>
      <OtherRepNotice warning={warning} />
      <button onClick={() => warning.ask(pageSave)}>Save Changes</button>
      <FieldWorkReview jobId="J1" actorId="rep-b" applicators={[]} vehicles={[]} isAdmin={false} hasUnsavedEdits={false} chemicalsLoading={loading} shownCustomerId="C1" onWritten={onWritten} onRead={vi.fn()} />
    </OtherRepWarningContext>
  );
}
async function openJob(strip = true) {
  const page = render(<MemoryRouter><JobPage /></MemoryRouter>);
  await screen.findByText('Planned and actual product');
  if (strip) await screen.findByText("This is Rep A's job.");
  return page;
}
const READS = ['get_field_job_work', 'get_field_job_usage'];
const sent = () => rpc.mock.calls.filter(([name]) => !READS.includes(name as string)) as [string, Record<string, unknown>][];
const reads = () => rpc.mock.calls.filter(([name]) => name === 'get_field_job_work').length;
const question = () => screen.queryByText(/Go ahead anyway\?/);
const press = (name: string | RegExp) => act(async () => { fireEvent.click(screen.getAllByRole('button', { name }).at(-1)!); });
const type = (text: string) => fireEvent.change(screen.getByRole('textbox'), { target: { value: text } });
const correcting = () => { usage = { ...usage, open_correction_id: 'C1', corrections: [correction] }; };

beforeEach(() => {
  vi.clearAllMocks();
  failNext = false;
  auth.profile = { id: 'rep-b', role: 'sales_rep' };
  read.mockResolvedValue({ jobIds: ['J1'], names: ['Rep A'] });
  work = { job_id: 'J1', status: 'completed', ready_for_review: true, planned_acres: 40, applied_acres: 40, close_blockers: [],
    fields: [{ field_id: 'F1', field_name: 'North', planned_acres: 40, sprayed_acres: 40, closed_acres: 0, acres_left: 0, reported_acres_left: 0 }],
    passes: [{ record_id: 'R1', applicator_id: 'a1', vehicle_id: 'v1', spray_date: '2026-12-01', start_at: '2026-12-01T15:00:00Z', end_at: '2026-12-01T16:00:00Z',
      entry_source: 'phone', entry_version: 3, review_decision: null, review_reason: null, notes: null, applied_acres: 40, duplicate: false, created_by: 'rep-b',
      field: { field_id: 'F1', field_name: 'North', extra_field: false, extra_field_note: null, acres_left: 0, resume_note: null },
      segments: [{ segment_id: 'S1', load_id: 'L1', applied_acres: 40, changed: false }] }] };
  usage = { job_id: 'J1', status: 'completed', invoiced: false, products: [product({}), product({ product_id: 'P2', product_name: 'Wetter', state: 's2', flagged: false,
    flag_reason: null, billable: 2, has_price: false })],
    fields: [{ field_id: 'F1', field_name: 'North', product_id: 'P1', customer_supplied: false, planned: 10, actual: 12, acres: 40 } as unknown as FieldJobUsage['fields'][number]],
    tanks: [], flags: [], label_notes: [], label_over: [], label_unchecked: [], corrections: [], open_correction_id: null, ready_reasons: [] };
  rpc.mockImplementation(async (name: string) => {
    if (name === 'get_field_job_work') return { data: work, error: null };
    if (name === 'get_field_job_usage') return { data: usage, error: null };
    if (failNext) { failNext = false; return { data: null, error: { message: 'Failed to fetch' } }; }
    return { data: { success: true }, error: null };
  });
});

describe("another rep's closed job", () => {
  it.each(['Go back', 'Escape'])('Correct job: %s sends nothing and keeps the reason; Go ahead sends it, and nothing asks again', async (way) => {
    await openJob();
    await press('Correct job');
    type('Wrong acres');
    await press('Start correction');
    expect(question()).toHaveTextContent("This is Rep A's job. Go ahead anyway?");
    if (way === 'Escape') await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }); }); else await press('Go back');
    expect(question()).toBeNull();
    expect(sent()).toHaveLength(0);
    expect(screen.getByRole('textbox')).toHaveValue('Wrong acres');
    expect(screen.getByRole('textbox')).toBeEnabled();

    await press('Start correction');
    correcting();
    await press('Go ahead');
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toEqual(['start_field_job_correction', { p_job_id: 'J1', p_reason: 'Wrong acres', p_idempotency_key: expect.any(String) }]);

    await press('Finish correction');
    expect(question()).toBeNull();
    await screen.findByText('Finish this correction?');
    await press('Finish correction');
    await waitFor(() => expect(sent().map(([name]) => name)).toEqual(['start_field_job_correction', 'finish_field_job_correction']));
    await press('Save Changes');
    expect(pageSave).toHaveBeenCalledOnce();
    expect(question()).toBeNull();
  });

  it('Finish correction asks before it reads the job for its own question', async () => {
    correcting();
    await openJob();
    const before = reads();
    await press('Finish correction');
    expect(question()).not.toBeNull();
    await press('Go back');
    expect(reads()).toBe(before);
    expect(screen.queryByText('Finish this correction?')).toBeNull();
    expect(screen.getByRole('button', { name: 'Finish correction' })).toBeEnabled();
    await press('Finish correction');
    await press('Go ahead');
    expect(await screen.findByText('Finish this correction?')).toBeVisible();
    expect(sent()).toHaveLength(0);
  });

  it('Choose an amount and Confirm no charge ask, and Go back keeps the dialog', async () => {
    await openJob();
    await press('Confirm no charge: Wetter');
    type('Sample');
    await press('Confirm no charge');
    expect(question()).not.toBeNull();
    await press('Go back');
    expect(screen.getByRole('textbox')).toHaveValue('Sample');
    // The question is gone, so this is the dialog's own way out.
    await press('Go back');
    await press('Choose the amount to bill for Weedout');
    const box = screen.getByRole('dialog');
    await act(async () => { fireEvent.click(within(box).getByRole('button', { name: /Bill/ })); });
    await act(async () => { fireEvent.click(screen.getByRole('option', { name: /^Planned/ })); });
    await press('Save');
    expect(question()).not.toBeNull();
    expect(sent()).toHaveLength(0);
    await press('Go ahead');
    await waitFor(() => expect(sent()).toEqual([['decide_field_job_product', expect.objectContaining({ p_choice: 'planned', p_product_id: 'P1' })]]));
  });

  it('an answer on the job page counts here too', async () => {
    correcting();
    await openJob();
    await press('Save Changes');
    await press('Go ahead');
    await press('Finish correction');
    expect(question()).toBeNull();
    expect(await screen.findByText('Finish this correction?')).toBeVisible();
  });

  it('a slow owner read holds nothing up, and never stops a retry of that change', async () => {
    let answer = (_: unknown) => {};
    read.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    await openJob(false);
    await press('Correct job');
    type('Wrong acres');
    failNext = true;
    await press('Start correction');
    await waitFor(() => expect(sent()).toHaveLength(1));
    await act(async () => answer({ jobIds: ['J1'], names: ['Rep A'] }));
    await screen.findByText("This is Rep A's job.");
    await press('Start correction');
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(question()).toBeNull();
    expect(sent()[1]).toEqual(sent()[0]);
  });
});

it('Close job asks before its first reading, and not between its last check and the close', async () => {
  work = { ...work, status: 'in_progress' };
  usage = { ...usage, status: 'in_progress' };
  await openJob();
  const before = reads();
  await press('Close job');
  expect(question()).not.toBeNull();
  await press('Go back');
  expect(reads()).toBe(before);
  expect(screen.getByRole('button', { name: 'Close job' })).toBeEnabled();
  await press('Close job');
  await press('Go ahead');
  await screen.findByText('Close this job?');
  await press('Close job');
  await waitFor(() => expect(sent().map(([name]) => name)).toEqual(['close_field_job']));
  expect(question()).toBeNull();
});

it('products that load while the question is up end that Close, also after Go ahead (#4717)', async () => {
  work = { ...work, status: 'in_progress' };
  usage = { ...usage, status: 'in_progress' };
  const page = await openJob();
  await press('Close job');
  expect(question()).not.toBeNull();
  page.rerender(<MemoryRouter><JobPage loading /></MemoryRouter>);
  page.rerender(<MemoryRouter><JobPage /></MemoryRouter>);
  await press('Go ahead');
  await waitFor(() => expect(toast).toHaveBeenCalledWith('info', expect.stringMatching(/then press Close job again/)));
  expect(screen.queryByText('Close this job?')).toBeNull();
  expect(screen.getByRole('button', { name: 'Close job' })).toBeEnabled();
  expect(sent()).toHaveLength(0);
});

it('Close job let through before the owner is known asks the next time it is opened', async () => {
  work = { ...work, status: 'in_progress' };
  usage = { ...usage, status: 'in_progress' };
  let answer = (_: unknown) => {};
  read.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  await openJob(false);
  await press('Close job');
  await screen.findByText('Close this job?');
  await press('Cancel');
  await act(async () => answer({ jobIds: ['J1'], names: ['Rep A'] }));
  await screen.findByText("This is Rep A's job.");
  await press('Close job');
  expect(question()).not.toBeNull();
  expect(sent()).toHaveLength(0);
});

it.each([
  ["the rep's own job", async () => ({ jobIds: [], names: [] })],
  ['a job whose owner could not be read', async () => { throw new Error('timeout'); }],
])('sends at once on %s', async (_what, answer) => {
  read.mockImplementation(answer);
  await openJob(false);
  await press('Correct job');
  type('Wrong acres');
  await press('Start correction');
  await waitFor(() => expect(sent()).toHaveLength(1));
  expect(question()).toBeNull();
});
