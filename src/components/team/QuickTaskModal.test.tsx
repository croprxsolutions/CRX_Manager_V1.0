import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import QuickTaskModal from './QuickTaskModal';

const save = vi.hoisted(() => ({ finish: (_matches: boolean) => {} }));

vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'user-1' } }) }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('../../lib/db', () => {
  const query: Record<string, unknown> = {};
  query.select = () => query;
  query.eq = () => query;
  query.neq = () => query;
  query.order = () => Promise.resolve({ data: [{ id: 'user-1', full_name: 'Pat Rep' }], error: null });
  return { supabase: { from: () => query } };
});
vi.mock('./saveTeamNote', () => ({
  TEAM_NOTES_CHANGED_EVENT: 'team-notes-changed',
  createTeamNote: () => new Promise<boolean>((resolve) => { save.finish = resolve; }),
}));

describe('QuickTaskModal close during a slow save', () => {
  it('shows Close as disabled while the task saves, then closes once saved', async () => {
    const onClose = vi.fn();
    render(<QuickTaskModal open onClose={onClose} entityType="quote" entityId="quote-1" prefillTitle="Call back" />);
    await screen.findByRole('option', { name: 'Pat Rep' });
    const close = screen.getByRole('button', { name: 'Close' });
    expect(close).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: 'Create Task' }));
    // Close used to look enabled here, though pressing it did nothing.
    await waitFor(() => expect(close).toBeDisabled());
    fireEvent.click(close);
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => save.finish(true));
    expect(onClose).toHaveBeenCalledWith(true);
  });
});

describe('QuickTaskModal asks before dropping typed text (#2715)', () => {
  it('closes straight away when nothing was changed', async () => {
    const onClose = vi.fn();
    render(<QuickTaskModal open onClose={onClose} entityType="order" entityId="order-1" prefillTitle="Call back" />);
    await screen.findByRole('option', { name: 'Pat Rep' });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Discard this task?')).toBeNull();
  });

  it('asks first when text was typed, keeps it on Keep editing, and closes on Discard', async () => {
    const onClose = vi.fn();
    render(<QuickTaskModal open onClose={onClose} entityType="order" entityId="order-1" />);
    await screen.findByRole('option', { name: 'Pat Rep' });
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Ship the rest Friday' } });

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText('Discard this task?')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => expect(screen.queryByText('Discard this task?')).toBeNull());
    expect(screen.getByLabelText('Title')).toHaveValue('Ship the rest Friday');
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Discard' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
