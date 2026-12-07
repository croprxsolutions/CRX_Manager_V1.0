import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TeamNote } from '../../types';
import CallbackOutcomeModal from './CallbackOutcomeModal';

const { rpc, toast, logActivity, rows } = vi.hoisted(() => ({
  rpc: vi.fn(), toast: vi.fn(), logActivity: vi.fn(),
  rows: {} as Record<string, unknown>,
}));
// Every read resolves to rows[table], whatever filters the form chains on.
const from = (table: string) => {
  const result = Promise.resolve({ data: rows[table], error: null });
  const chain: Record<string, unknown> = { then: result.then.bind(result), maybeSingle: () => result };
  for (const name of ['select', 'eq', 'is', 'limit']) chain[name] = () => chain;
  return chain;
};

vi.mock('../../lib/db', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../lib/db')>(), supabase: { rpc, from: (table: string) => from(table) },
}));
vi.mock('../../lib/activityLogger', () => ({ logActivity }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast }) }));

const task: TeamNote = {
  id: 'task', title: 'Call farm', content: null, note_type: 'todo', priority: 'high',
  is_pinned: false, is_completed: false, assigned_to: 'rep', due_date: null,
  completed_by: null, completed_at: null, deleted_at: null, deleted_by: null, last_escalated_at: null,
  created_by: 'admin', linked_entity_type: 'customer', linked_entity_id: 'farm',
  created_at: '2026-11-27T00:00:00Z', updated_at: '2026-11-27T00:00:00Z',
};

describe('Callback outcome form', () => {
  beforeEach(() => {
    rpc.mockReset();
    toast.mockReset();
    rows.customers = { farm_name: 'Invented Farm' };
    rows.customer_interactions = [];
  });

  it('shows the customer the call is filed under, and blocks a task that already has an outcome', async () => {
    const { unmount } = render(<CallbackOutcomeModal task={task} userId="rep" onClose={vi.fn()} />);
    expect(await screen.findByText('Invented Farm')).toBeTruthy();
    unmount();
    rows.customer_interactions = [{ id: 'earlier' }];
    render(<CallbackOutcomeModal task={task} userId="rep" onClose={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('An outcome is already in customer history');
    expect(screen.getByRole('button', { name: 'Save outcome' })).toBeDisabled();
  });

  it('blocks a quote-linked task: quote callbacks keep the checkbox for now', async () => {
    render(<CallbackOutcomeModal task={{ ...task, linked_entity_type: 'quote', linked_entity_id: 'quote' }} userId="rep" onClose={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent("This task's customer is no longer available.");
    expect(screen.getByRole('button', { name: 'Save outcome' })).toBeDisabled();
  });

  it('retries the same task and payload after losing the response', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: new Error('Interrupted') })
      .mockResolvedValueOnce({ data: { success: true, interaction_id: 'interaction', customer_id: 'farm', follow_up_note_id: 'next' }, error: null });
    const onClose = vi.fn();
    render(<CallbackOutcomeModal task={task} userId="rep" onClose={onClose} />);
    await screen.findByText('Invented Farm');
    fireEvent.change(screen.getByLabelText('Outcome'), { target: { value: 'no_answer' } });
    fireEvent.change(screen.getByLabelText(/Call notes/), { target: { value: '  Try after lunch  ' } });
    fireEvent.change(screen.getByLabelText(/Next follow-up date/), { target: { value: '2099-12-01' } });
    const save = screen.getByRole('button', { name: 'Save outcome' });
    fireEvent.click(save);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', expect.any(String)));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(save);
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());

    expect(rpc).toHaveBeenNthCalledWith(1, 'record_team_callback_outcome', {
      p_note_id: task.id, p_outcome: 'no_answer', p_call_notes: 'Try after lunch',
      p_next_follow_up: '2099-12-01', p_idempotency_key: expect.any(String),
      p_expected_task: { title: task.title, content: null, priority: task.priority, due_date: null,
        assigned_to: 'rep', linked_entity_type: 'customer', linked_entity_id: 'farm', customer_id: 'farm' },
    });
    expect(rpc.mock.calls[1]).toEqual(rpc.mock.calls[0]);
    expect(logActivity).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ entityId: 'interaction', customerId: 'farm' }));
  });

  it('keeps the form and notes open when the task changed, and for a past date', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'CALLBACK_DATE_IN_PAST' } })
      .mockResolvedValueOnce({ data: null, error: { message: 'CALLBACK_TASK_CHANGED' } });
    const onClose = vi.fn();
    render(<CallbackOutcomeModal task={task} userId="rep" onClose={onClose} />);
    await screen.findByText('Invented Farm');
    fireEvent.change(screen.getByLabelText('Outcome'), { target: { value: 'connected' } });
    fireEvent.change(screen.getByLabelText(/Call notes/), { target: { value: 'Draft to keep' } });
    const save = screen.getByRole('button', { name: 'Save outcome' });
    fireEvent.click(save);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('error', 'Choose today or a future follow-up date.'));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(save);
    expect(await screen.findByRole('alert')).toHaveTextContent('This task changed');
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/Call notes/)).toHaveValue('Draft to keep');
    expect(save).toBeDisabled();
  });
});
