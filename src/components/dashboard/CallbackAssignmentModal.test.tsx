import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CallbackAssignmentModal, { type AssignmentTask } from './CallbackAssignmentModal';

const { from, toast } = vi.hoisted(() => ({ from: vi.fn(), toast: vi.fn() }));
vi.mock('../../lib/db', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../lib/db')>(), supabase: { from },
}));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast }) }));

const task: AssignmentTask = {
  id: 'task', title: 'Alder callback', assigned_to: null, due_date: null, updated_at: '2026-11-28T09:00:00Z',
  linked_entity_id: 'farm', linked_entity_type: 'customer',
};
const rep = { id: 'rep', role: 'sales_rep', full_name: 'Alder Rep', denied_pages: [] };

function resultQuery(data: unknown, error: unknown = null) {
  const result = Promise.resolve({ data, error, count: Array.isArray(data) ? data.length : null });
  const query = {
    select: vi.fn(), update: vi.fn(), eq: vi.fn(), is: vi.fn(), in: vi.fn(), order: vi.fn(), range: vi.fn(),
    maybeSingle: vi.fn().mockReturnValue(result), then: result.then.bind(result),
  };
  for (const method of ['select', 'update', 'eq', 'is', 'in', 'order', 'range'] as const) query[method].mockReturnValue(query);
  return query;
}

beforeEach(() => vi.resetAllMocks());

describe('Assigning callbacks on Today', () => {
  it.each([false, true])('looks for the saved assignment after a lost response (deleted: %s)', async (deleted) => {
    const directory = resultQuery([rep]);
    const checkStaff = resultQuery(rep);
    const update = resultQuery(null, new Error('Lost response'));
    const receipt = resultQuery(deleted ? null : { assigned_to: 'rep', due_date: null, updated_at: '2026-11-28T09:30:00Z' });
    from.mockReturnValueOnce(directory).mockReturnValueOnce(checkStaff).mockReturnValueOnce(update).mockReturnValueOnce(receipt);
    const close = vi.fn();
    render(<CallbackAssignmentModal task={task} onClose={close} />);
    await screen.findByRole('option', { name: 'Alder Rep' });
    fireEvent.change(screen.getByLabelText('Assignee'), { target: { value: 'rep' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save assignment' }));
    await waitFor(() => expect(close).toHaveBeenCalledOnce());

    expect(checkStaff.eq).toHaveBeenCalledWith('is_active', true);
    expect(update.update).toHaveBeenCalledExactlyOnceWith({ assigned_to: 'rep', updated_at: expect.any(String) });
    expect(update.eq).toHaveBeenCalledWith('updated_at', task.updated_at);
    expect(update.is).toHaveBeenCalledWith('assigned_to', null);
    expect(update.is).toHaveBeenCalledWith('due_date', null);
    expect(update.is).toHaveBeenCalledWith('deleted_at', null);
    expect(receipt.is).toHaveBeenCalledWith('deleted_at', null);
    if (deleted) expect(toast).toHaveBeenCalledWith('warning', 'This callback changed. The queue has been refreshed.');
    else expect(toast).toHaveBeenCalledWith('success', 'Callback assignment saved.');
  });
});
