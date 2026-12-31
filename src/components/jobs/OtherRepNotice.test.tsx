import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OtherRepJobs } from '../../lib/myRecords';

const { read, auth, capture } = vi.hoisted(() => ({
  read: vi.fn(), capture: vi.fn(), auth: { profile: { id: 'rep-b', role: 'sales_rep' } as { id: string; role: string } | null },
}));
vi.mock('../../lib/jobOwners', () => ({ readOtherRepJobs: read }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: capture } }));

import { useOtherRepWarning } from '../../hooks/useOtherRepWarning';
import BulkDeleteConfirmModal from '../ui/BulkDeleteConfirmModal';
import OtherRepNotice, { OtherRepJobsLine } from './OtherRepNotice';

const save = vi.fn();
function Page({ jobs, tank, attempt, typed = '40' }: { jobs: string[]; tank?: boolean; attempt?: string; typed?: string }) {
  const warning = useOtherRepWarning(jobs);
  return (
    <>
      <OtherRepNotice warning={warning} tank={tank} more="You can still change it." />
      <button onClick={() => warning.ask(() => save(typed), attempt)}>Save</button>
    </>
  );
}
const theirs = (jobIds: string[], ...names: string[]): OtherRepJobs => ({ jobIds, names });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const dialog = () => screen.queryByRole('dialog') ?? screen.queryByRole('alertdialog');

beforeEach(() => {
  save.mockReset();
  capture.mockReset();
  read.mockReset().mockResolvedValue(theirs(['j-1'], 'Rep A'));
  auth.profile = { id: 'rep-b', role: 'sales_rep' };
});

describe('"This is Rep A\'s job"', () => {
  it('shows whose job it is, asks once, and Go ahead runs the save', async () => {
    render(<Page jobs={['j-1']} />);
    expect(await screen.findByRole('status')).toHaveTextContent("This is Rep A's job. You can still change it.");
    press('Save');
    expect(dialog()).toHaveTextContent("This is Rep A's job. Go ahead anyway?");
    expect(save).not.toHaveBeenCalled();
    press('Go ahead');
    expect(save).toHaveBeenCalledExactlyOnceWith('40');
    expect(dialog()).toBeNull();
    press('Save');
    expect(save).toHaveBeenCalledTimes(2);
    expect(dialog()).toBeNull();
  });

  it.each(['Go back', 'Escape'])('%s runs nothing, and the next save asks again', async (way) => {
    render(<Page jobs={['j-1']} />);
    await screen.findByRole('status');
    press('Save');
    if (way === 'Escape') fireEvent.keyDown(document, { key: 'Escape' }); else press('Go back');
    expect(dialog()).toBeNull();
    expect(save).not.toHaveBeenCalled();
    press('Save');
    expect(dialog()).not.toBeNull();
  });

  it.each(['admin', 'office', 'applicator'])('never reads or asks for %s', async (role) => {
    auth.profile = { id: 'x', role };
    render(<Page jobs={['j-1']} />);
    await act(async () => {});
    press('Save');
    expect(save).toHaveBeenCalledOnce();
    expect(read).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('Tab from the question itself goes to its first button, Shift+Tab to its last', async () => {
    render(<Page jobs={['j-1']} />);
    await screen.findByRole('status');
    press('Save');
    // What a tap on the text focuses.
    const panel = dialog()!.querySelector<HTMLElement>('[data-modal-panel]')!;
    const buttons = [...panel.querySelectorAll('button')];
    await waitFor(() => expect(buttons[0]).toHaveFocus());
    panel.focus();
    fireEvent.keyDown(panel, { key: 'Tab', shiftKey: true });
    expect(buttons.at(-1)).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
    expect(buttons[0]).toHaveFocus();
    panel.focus();
    fireEvent.keyDown(panel, { key: 'Tab' });
    expect(buttons[0]).toHaveFocus();
  });

  it("says nothing on the rep's own job", async () => {
    read.mockResolvedValue(theirs([]));
    render(<Page jobs={['j-1']} />);
    await act(async () => {});
    press('Save');
    expect(save).toHaveBeenCalledOnce();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('a failed read never stops a save', async () => {
    read.mockRejectedValue({ message: 'timeout' });
    render(<Page jobs={['j-1']} />);
    await waitFor(() => expect(capture).toHaveBeenCalled());
    press('Save');
    expect(save).toHaveBeenCalledOnce();
    expect(dialog()).toBeNull();
  });

  it('a slow read never delays a save, and never stops a retry of that save', async () => {
    let answer = (_: OtherRepJobs) => {};
    read.mockReturnValue(new Promise<OtherRepJobs>((resolve) => { answer = resolve; }));
    render(<Page jobs={['j-1']} attempt="confirm:t1" />);
    press('Save');
    expect(save).toHaveBeenCalledOnce();
    await act(async () => answer(theirs(['j-1'], 'Rep A')));
    expect(screen.getByRole('status')).toBeVisible();
    press('Save');
    expect(save).toHaveBeenCalledTimes(2);
    expect(dialog()).toBeNull();
  });

  it('one message names every other rep on a tank, and asks again only when another job joins', async () => {
    read.mockImplementation(async (ids: string[]) => theirs(ids, ...(ids.length > 2 ? ['Rep A', 'Rep C', 'Rep D'] : ['Rep A', 'Rep C'])));
    const { rerender } = render(<Page jobs={['j-1', 'j-2']} tank />);
    await screen.findByRole('status');
    press('Save');
    expect(dialog()).toHaveTextContent('This tank has jobs that belong to Rep A and Rep C. Go ahead anyway?');
    press('Go ahead');
    rerender(<Page jobs={['j-1']} tank />);
    await screen.findByRole('status');
    press('Save');
    expect(dialog()).toBeNull();
    rerender(<Page jobs={['j-1', 'j-2', 'j-3']} tank />);
    await screen.findByRole('status');
    press('Save');
    expect(dialog()).toHaveTextContent('Rep A, Rep C and Rep D');
  });

  it('an unanswered question goes away with its job', async () => {
    const { rerender } = render(<Page jobs={['j-1']} />);
    await screen.findByRole('status');
    press('Save');
    rerender(<Page jobs={[]} />);
    rerender(<Page jobs={['j-1']} />);
    await screen.findByRole('status');
    expect(dialog()).toBeNull();
    expect(save).not.toHaveBeenCalled();
  });
});

describe('the line in a bulk action', () => {
  it.each([
    [['1', '2', '3', '4', '5', '6', '7'], theirs(['1', '2', '5'], 'Rep A', 'Rep C'), '3 of these 7 jobs belong to other reps (Rep A, Rep C).'],
    [['1', '2'], theirs(['2'], 'Rep A'), '1 of these 2 jobs belongs to another rep (Rep A).'],
    [['1'], theirs(['1'], 'Rep A'), 'This job belongs to another rep (Rep A).'],
  ])('counts the jobs of %j', async (jobIds, answer, says) => {
    read.mockResolvedValue(answer);
    render(<BulkDeleteConfirmModal open onClose={vi.fn()} count={jobIds.length} entityName="job" onConfirm={save}><OtherRepJobsLine jobIds={jobIds} /></BulkDeleteConfirmModal>);
    expect(await screen.findByText(says)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /^Delete/ }));
    expect(save).toHaveBeenCalledOnce();
  });

  it('reads nothing until the dialog opens, and is silent for an admin', async () => {
    render(<BulkDeleteConfirmModal open={false} onClose={vi.fn()} count={1} entityName="job" onConfirm={save}><OtherRepJobsLine jobIds={['1']} /></BulkDeleteConfirmModal>);
    auth.profile = { id: 'x', role: 'admin' };
    render(<OtherRepJobsLine jobIds={['1']} />);
    await act(async () => {});
    expect(read).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).toBeNull();
  });
});
