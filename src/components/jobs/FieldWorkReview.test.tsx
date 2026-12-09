import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';

const rpc = vi.fn();
const toast = vi.fn();
const creator = vi.fn(() => ({ data: { created_by: 'someone-else' }, error: null }));
vi.mock('../../lib/db', () => ({
  supabaseUntyped: {
    rpc: (...args: unknown[]) => rpc(...args),
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => creator() }) }) }),
  },
  assertRpcResult: (data: unknown) => data,
  sanitizeError: () => 'Something went wrong.',
}));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast }) }));

import FieldWorkReview from './FieldWorkReview';
import { fieldWorkErrorMessage, suggestedClosureAcres, type FieldJobWork, type FieldWorkPass } from './fieldWorkReviewModel';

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
const onJobClosed = vi.fn();
const show = (props: Partial<{ isAdmin: boolean; hasUnsavedEdits: boolean }> = {}) => render(
  <FieldWorkReview jobId="J1" actorId="u1" applicators={[{ id: 'a1', full_name: 'Sam Spray' }]}
    vehicles={[{ id: 'v1', vehicle_name: 'Rig 3' }]} isAdmin={props.isAdmin ?? true}
    hasUnsavedEdits={props.hasUnsavedEdits ?? false} onJobClosed={onJobClosed} />,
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
  });
});

describe('FieldWorkReview', () => {
  beforeEach(() => { rpc.mockReset(); toast.mockReset(); onJobClosed.mockReset(); });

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
      .mockResolvedValueOnce({ data: { success: true, status: 'completed' }, error: null })
      .mockResolvedValueOnce({ data: work({ status: 'completed' }), error: null });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Close job' }));
    expect(await screen.findByText(/1 passes, 40 ac sprayed.*The crew has not marked this job done/)).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Close job' }).at(-1)!);
    await waitFor(() => expect(onJobClosed).toHaveBeenCalled());
    expect(rpc.mock.calls[2][0]).toBe('close_field_job');
    expect(rpc.mock.calls[2][1]).toEqual({ p_job_id: 'J1', p_idempotency_key: expect.any(String) });
    expect(await screen.findByText('Closed', { selector: 'span' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Close job' })).not.toBeInTheDocument();
  });

  it('a lost reply on Close keeps the same retry key for the next try', async () => {
    rpc.mockResolvedValueOnce({ data: work(), error: null })
      .mockResolvedValueOnce({ data: work(), error: null })
      .mockResolvedValueOnce({ data: null, error: { message: 'Failed to fetch' } })
      .mockResolvedValueOnce({ data: work(), error: null })
      .mockResolvedValueOnce({ data: work(), error: null })
      .mockResolvedValueOnce({ data: { success: true }, error: null })
      .mockResolvedValueOnce({ data: work({ status: 'completed' }), error: null });
    show();
    for (let round = 0; round < 2; round += 1) {
      fireEvent.click(await screen.findByRole('button', { name: 'Close job' }));
      await screen.findByText('Close this job?');
      fireEvent.click(screen.getAllByRole('button', { name: 'Close job' }).at(-1)!);
      await waitFor(() => expect(rpc).toHaveBeenCalledTimes(round === 0 ? 4 : 7));
    }
    const closes = rpc.mock.calls.filter((c) => c[0] === 'close_field_job');
    expect(closes[0][1].p_idempotency_key).toBe(closes[1][1].p_idempotency_key);
    expect(onJobClosed).toHaveBeenCalledTimes(1);
  });

  it('a job edit made while the close confirmation is open withdraws it', async () => {
    rpc.mockResolvedValueOnce({ data: work(), error: null }).mockResolvedValueOnce({ data: work(), error: null });
    const view = show();
    fireEvent.click(await screen.findByRole('button', { name: 'Close job' }));
    await screen.findByText('Close this job?');
    view.rerender(<FieldWorkReview jobId="J1" actorId="u1" applicators={[]} vehicles={[]} isAdmin hasUnsavedEdits onJobClosed={onJobClosed} />);
    await waitFor(() => expect(screen.queryByText('Close this job?')).not.toBeInTheDocument());
    // Saving the edit must not bring the old confirmation back.
    view.rerender(<FieldWorkReview jobId="J1" actorId="u1" applicators={[]} vehicles={[]} isAdmin hasUnsavedEdits={false} onJobClosed={onJobClosed} />);
    await screen.findByRole('button', { name: 'Close job' });
    expect(screen.queryByText('Close this job?')).not.toBeInTheDocument();
    expect(rpc.mock.calls.some((c) => c[0] === 'close_field_job')).toBe(false);
  });

  it('unsaved job edits hold Close and End unsprayed', async () => {
    rpc.mockResolvedValueOnce({ data: work({ applied_acres: 0, passes: [] }), error: null });
    show({ hasUnsavedEdits: true });
    expect(await screen.findByRole('button', { name: 'Close job' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'End unsprayed' })).toBeDisabled();
    expect(screen.getByText(/Save or discard your job edits/)).toBeInTheDocument();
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
    creator.mockReturnValueOnce({ data: { created_by: 'u1' }, error: null });
    rpc.mockResolvedValueOnce({ data: work(), error: null });
    show({ isAdmin: false });
    expect(await screen.findByRole('button', { name: /^Remove pass North/ })).toBeInTheDocument();
  });

  it('Remove is offered only to an admin or the job creator, or on a pass the viewer entered', async () => {
    rpc.mockResolvedValueOnce({ data: work({ passes: [pass(), pass({ record_id: 'R2', created_by: 'u1', field: { ...pass().field, field_name: 'South' } })] }), error: null });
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
});
