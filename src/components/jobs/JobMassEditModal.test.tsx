import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import JobMassEditModal, { type MassEditJob } from './JobMassEditModal';

const { mockRpc, mockToast } = vi.hoisted(() => ({ mockRpc: vi.fn(), mockToast: vi.fn() }));

vi.mock('../../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../../lib/db')>('../../lib/db');
  return { ...actual, supabase: { rpc: mockRpc } };
});
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../../lib/activityLogger', () => ({ logActivity: vi.fn() }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'user-1' } }) }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));

const scheduled: MassEditJob = { id: 'job-1', job_number: 'J-101', status: 'scheduled' };
const completed: MassEditJob = { id: 'job-2', job_number: 'J-102', status: 'completed' };
const invoiced: MassEditJob = { id: 'job-3', job_number: 'J-103', status: 'invoiced' };

function renderMassEdit(selectedJobs: MassEditJob[] = [scheduled]) {
  const onApplied = vi.fn();
  render(
    <JobMassEditModal
      open
      onClose={vi.fn()}
      selectedJobs={selectedJobs}
      applicators={[]}
      batches={[{ id: 'batch-1', name: 'North route' }]}
      onApplied={onApplied}
    />,
  );
  return onApplied;
}

function chooseCancellation() {
  fireEvent.click(screen.getByRole('checkbox', { name: /^Status/ }));
  fireEvent.change(screen.getByRole('combobox', { name: 'New status' }), { target: { value: 'cancelled' } });
}

describe('JobMassEditModal', () => {
  beforeEach(() => {
    mockToast.mockClear();
    mockRpc.mockReset().mockResolvedValue({
      data: { updated: [scheduled.id], cancelled: [], deleted: [], skipped: [] },
      error: null,
    });
  });

  it('sends only the opted-in change, even after another field was filled and turned off', async () => {
    const onApplied = renderMassEdit();
    const apply = screen.getByRole('button', { name: 'Apply to 1 job' });
    expect(apply).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /^Batch/ }));
    fireEvent.change(screen.getByRole('combobox', { name: 'New batch' }), { target: { value: 'batch-1' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /^Batch/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /^Schedule Date/ }));
    fireEvent.change(screen.getByLabelText('New schedule date'), { target: { value: '2026-12-08' } });
    fireEvent.click(apply);

    await waitFor(() => expect(onApplied).toHaveBeenCalledOnce());
    expect(mockRpc).toHaveBeenCalledExactlyOnceWith('edit_jobs', {
      p_job_ids: [scheduled.id],
      p_changes: { job_date: '2026-12-08' },
      p_action: undefined,
      p_performed_by: 'user-1',
      p_idempotency_key: expect.any(String),
    });
  });

  it('omits a blank Schedule Date (job_date), sends a cleared planning date as null, and clears enabled optional fields', async () => {
    const onApplied = renderMassEdit();
    const apply = screen.getByRole('button', { name: 'Apply to 1 job' });
    fireEvent.click(screen.getByRole('checkbox', { name: /^Schedule Date/ }));
    expect(screen.getByText('Pick a date to apply.')).toBeInTheDocument();
    expect(apply).toBeDisabled();

    fireEvent.click(screen.getByRole('checkbox', { name: /^Also set the planning date/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /^Applicator/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /^Batch/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /^Loader Worksheet/ }));
    fireEvent.click(apply);

    await waitFor(() => expect(onApplied).toHaveBeenCalledOnce());
    expect(mockRpc).toHaveBeenCalledExactlyOnceWith('edit_jobs', expect.objectContaining({
      p_changes: {
        schedule_date: null,
        applicator_id: null,
        batch_ref: null,
        carrier_rate_gpa: null,
        loader_tank_capacity: null,
        loader_comment: null,
      },
    }));
  });

  it('flags completed and invoiced jobs before a mixed cancellation and reports the partial result', async () => {
    mockRpc.mockResolvedValueOnce({
      data: {
        updated: [],
        cancelled: [scheduled.id],
        deleted: [],
        skipped: [
          { id: completed.id, reason: 'status', status: 'completed' },
          { id: invoiced.id, reason: 'status', status: 'invoiced' },
        ],
      },
      error: null,
    });
    const onApplied = renderMassEdit([invoiced, scheduled, completed]);
    chooseCancellation();

    expect(screen.getByText(/1 will change/)).toBeInTheDocument();
    expect(screen.getByText(/2 skipped .*invoiced\/completed job/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Apply to 3 jobs' }));

    await waitFor(() => expect(onApplied).toHaveBeenCalledOnce());
    expect(mockRpc).toHaveBeenCalledExactlyOnceWith('edit_jobs', expect.objectContaining({
      p_job_ids: [scheduled.id, completed.id, invoiced.id],
      p_changes: undefined,
      p_action: 'cancel',
    }));
    expect(mockToast).toHaveBeenCalledExactlyOnceWith(
      'info',
      '1 job cancelled. 1 job skipped (completed). 1 job skipped (invoiced).',
    );
  });

  it('disables cancellation when the selected jobs are all completed or invoiced', () => {
    renderMassEdit([completed, invoiced]);
    chooseCancellation();

    expect(screen.getByText(/0 will change/)).toBeInTheDocument();
    const apply = screen.getByRole('button', { name: 'Apply to 2 jobs' });
    expect(apply).toBeDisabled();
    fireEvent.click(apply);
    expect(mockRpc).not.toHaveBeenCalled();
  });
});
