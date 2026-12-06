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
