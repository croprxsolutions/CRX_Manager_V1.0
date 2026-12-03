import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CallbackAssignmentModal, { type AssignmentTask } from './CallbackAssignmentModal';

const { from, toast } = vi.hoisted(() => ({ from: vi.fn(), toast: vi.fn() }));
vi.mock('../../lib/db', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../lib/db')>(), supabase: { from },
}));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));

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
  const latest = { assigned_to: 'rep', due_date: null, updated_at: '2026-11-28T09:30:00Z' };

  it.each([
    { scenario: 'lost response after commit', mutationData: null, mutationError: new Error('Lost response'), current: latest, outcome: 'success' },
    { scenario: 'another manager assigned it first', mutationData: [], mutationError: null, current: { ...latest, assigned_to: 'other' }, outcome: 'warning' },
    { scenario: 'the task was removed', mutationData: [], mutationError: null, current: null, outcome: 'warning' },
    { scenario: 'the write was refused with no change', mutationData: [], mutationError: null,
      current: { assigned_to: null, due_date: null, updated_at: task.updated_at }, outcome: 'retry' },
  ])('reconciles $scenario without issuing another write', async ({ mutationData, mutationError, current, outcome }) => {
    const directory = resultQuery([rep]);
    const checkStaff = resultQuery(rep);
    const update = resultQuery(mutationData, mutationError);
    const receipt = resultQuery(current);
    from.mockReturnValueOnce(directory).mockReturnValueOnce(checkStaff).mockReturnValueOnce(update).mockReturnValueOnce(receipt);
    const close = vi.fn();
    render(<CallbackAssignmentModal task={task} onClose={close} />);
    await screen.findByRole('option', { name: 'Alder Rep' });
    fireEvent.change(screen.getByLabelText('Assignee'), { target: { value: 'rep' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save assignment' }));
    if (outcome === 'retry') {
      expect(await screen.findByRole('alert')).toHaveTextContent('Could not confirm the assignment. Try again.');
      expect(close).not.toHaveBeenCalled();
    } else {
      await waitFor(() => expect(close).toHaveBeenCalledOnce());
    }

    expect(checkStaff.eq).toHaveBeenCalledWith('is_active', true);
    expect(update.update).toHaveBeenCalledExactlyOnceWith({ assigned_to: 'rep', updated_at: expect.any(String) });
    expect(update.eq).toHaveBeenCalledWith('updated_at', task.updated_at);
    expect(update.is).toHaveBeenCalledWith('assigned_to', null);
    expect(update.is).toHaveBeenCalledWith('due_date', null);
    expect(update.is).toHaveBeenCalledWith('deleted_at', null);
    expect(receipt.is).toHaveBeenCalledWith('deleted_at', null);
    if (outcome === 'warning') expect(toast).toHaveBeenCalledWith('warning', 'This callback changed. The queue has been refreshed.');
    if (outcome === 'success') expect(toast).toHaveBeenCalledWith('success', 'Callback assignment saved.');
  });

  it('filters out ineligible assignees and refuses to save a staff member who lost access', async () => {
    const current = { ...rep, id: 'current', full_name: 'Current Assignee' };
    const deniedToday = { ...rep, id: 'today-denied', full_name: 'Denied Today', denied_pages: ['office-cockpit'] };
    const deniedCustomer = { ...rep, id: 'customer-denied', full_name: 'Denied Customers', denied_pages: ['customers'] };
    const directory = resultQuery([rep, current, deniedToday, deniedCustomer]);
    const newAccess = resultQuery({ ...rep, denied_pages: ['customers'] });
    from.mockReturnValueOnce(directory).mockReturnValueOnce(newAccess).mockReturnValue(resultQuery([current]));
    const close = vi.fn();
    render(<CallbackAssignmentModal task={{ ...task, assigned_to: current.id }} onClose={close} />);
    await screen.findByRole('option', { name: 'Alder Rep' });
    for (const name of ['Current Assignee', 'Denied Today', 'Denied Customers']) {
      expect(screen.queryByRole('option', { name })).not.toBeInTheDocument();
    }
    fireEvent.change(screen.getByLabelText('Assignee'), { target: { value: 'rep' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save assignment' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That person can no longer receive this callback.');
    expect(from).not.toHaveBeenCalledWith('team_notes');
    expect(close).not.toHaveBeenCalled();
  });
});
