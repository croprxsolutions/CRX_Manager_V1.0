import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { JobTag } from '../../types';
import JobTagsBulkModal from './JobTagsBulkModal';

const { mockFrom, mockToast } = vi.hoisted(() => ({ mockFrom: vi.fn(), mockToast: vi.fn() }));

vi.mock('../../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../../lib/db')>('../../lib/db');
  return { ...actual, supabase: { from: mockFrom } };
});
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));

const fungicide: JobTag = {
  id: 'fungicide', name: 'Fungicide', color: '#3b82f6',
  created_by: null, created_at: '2026-12-01', updated_at: '2026-12-01',
};
const herbicide: JobTag = { ...fungicide, id: 'herbicide', name: 'Herbicide' };
const scouting: JobTag = { ...fungicide, id: 'scouting', name: 'Scouting' };

describe('JobTagsBulkModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('adds only missing links on selected jobs and removes only links for the selected jobs and tag', async () => {
    const upsert = vi.fn().mockReturnValue({
      select: vi.fn().mockResolvedValue({ data: [{ job_id: 'job-2', tag_id: fungicide.id }], error: null }),
    });
    const inJobs = vi.fn().mockReturnValue({
      select: vi.fn().mockResolvedValue({ data: [{ job_id: 'job-1', tag_id: herbicide.id }], error: null }),
    });
    const eq = vi.fn().mockReturnValue({ in: inJobs });
    const deleteAssignments = vi.fn().mockReturnValue({ eq });
    mockFrom.mockReturnValue({ upsert, delete: deleteAssignments });

    const onApplied = vi.fn();
    render(
      <JobTagsBulkModal
        open
        onClose={vi.fn()}
        selectedJobIds={['job-1', 'job-2']}
        tags={[fungicide, herbicide, scouting]}
        assignmentsByJob={new Map([
          ['job-1', new Set([fungicide.id, herbicide.id, scouting.id])],
          ['job-2', new Set([scouting.id])],
          ['unselected-job', new Set([herbicide.id, scouting.id])],
        ])}
        onManageTags={vi.fn()}
        onApplied={onApplied}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /^Fungicide/ }));
    const herbicideButton = screen.getByRole('button', { name: /^Herbicide/ });
    fireEvent.click(herbicideButton);
    fireEvent.click(herbicideButton);
    fireEvent.click(screen.getByRole('button', { name: 'Apply (2)' }));

    await waitFor(() => expect(onApplied).toHaveBeenCalledOnce());
    expect(mockFrom.mock.calls).toEqual([['job_tag_assignments'], ['job_tag_assignments']]);
    expect(upsert).toHaveBeenCalledExactlyOnceWith(
      [{ job_id: 'job-2', tag_id: fungicide.id }],
      { onConflict: 'job_id,tag_id', ignoreDuplicates: true },
    );
    expect(deleteAssignments).toHaveBeenCalledOnce();
    expect(eq).toHaveBeenCalledExactlyOnceWith('tag_id', herbicide.id);
    expect(inJobs).toHaveBeenCalledExactlyOnceWith('job_id', ['job-1', 'job-2']);
    expect(mockToast).toHaveBeenCalledExactlyOnceWith('success', 'Updated tags on 2 job(s)');
  });

  it('still deletes a tag none of the selected jobs shows, and treats an empty delete as success', async () => {
    const inJobs = vi.fn().mockReturnValue({ select: vi.fn().mockResolvedValue({ data: [], error: null }) });
    const deleteAssignments = vi.fn().mockReturnValue({ eq: vi.fn().mockReturnValue({ in: inJobs }) });
    mockFrom.mockReturnValue({ delete: deleteAssignments });
    const onApplied = vi.fn();
    render(
      <JobTagsBulkModal
        open
        onClose={vi.fn()}
        selectedJobIds={['job-2']}
        tags={[herbicide]}
        assignmentsByJob={new Map([['job-2', new Set<string>()], ['unselected-job', new Set([herbicide.id])]])}
        onManageTags={vi.fn()}
        onApplied={onApplied}
      />,
    );

    const herbicideButton = screen.getByRole('button', { name: /^Herbicide/ });
    fireEvent.click(herbicideButton);
    fireEvent.click(herbicideButton);
    fireEvent.click(screen.getByRole('button', { name: 'Apply (1)' }));

    await waitFor(() => expect(onApplied).toHaveBeenCalledOnce());
    expect(inJobs).toHaveBeenCalledExactlyOnceWith('job_id', ['job-2']);
    expect(mockToast).toHaveBeenCalledExactlyOnceWith('success', 'Updated tags on 1 job(s)');
  });

  it('says why when Job Schedule was switched off meanwhile, and does not say the tags changed', async () => {
    mockFrom.mockReturnValue({ upsert: vi.fn().mockReturnValue({ select: vi.fn().mockResolvedValue({ data: null, error: { code: '42501', message: 'PAGE_ACCESS_DENIED: jobs' } }) }) });
    const onApplied = vi.fn();
    render(
      <JobTagsBulkModal
        open
        onClose={vi.fn()}
        selectedJobIds={['job-2']}
        tags={[fungicide]}
        assignmentsByJob={new Map([['job-2', new Set<string>()]])}
        onManageTags={vi.fn()}
        onApplied={onApplied}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /^Fungicide/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply (1)' }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledExactlyOnceWith('error', 'You do not have access to this page. Ask an administrator if you need access'));
    expect(onApplied).not.toHaveBeenCalled();
  });
});
