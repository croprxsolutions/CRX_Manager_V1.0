import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import NotificationsPanel from './NotificationsPanel';

const notification = {
  id: 'notification-1',
  title: 'Your delivery was assigned',
  message: 'A delivery is ready to review.',
  created_at: '2026-12-01T12:00:00Z',
  is_read: false,
};

const mocks = vi.hoisted(() => ({
  profile: { id: 'user-1', role: 'admin' },
  update: vi.fn(),
  delete: vi.fn(),
  matchMutation: vi.fn(),
}));

vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ profile: mocks.profile }) }));
vi.mock('../../hooks/useRealtimeSubscription', () => ({ useRealtimeNotifications: vi.fn() }));
vi.mock('../../lib/activityLogger', () => ({ withSenderNames: vi.fn(async rows => rows) }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('../../lib/db', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../lib/db')>(),
  supabase: {
    from: () => ({
      select: (_columns: string, options?: { head: boolean }) => {
        if (options?.head) {
          return { eq: () => ({ eq: async () => ({ count: 1, error: null }) }) };
        }
        const query = {
          eq: () => query,
          order: () => query,
          limit: async () => ({ data: [notification], error: null }),
        };
        return query;
      },
      update: mocks.update,
      delete: mocks.delete,
    }),
  },
}));

async function openBell(role: string) {
  mocks.profile.role = role;
  render(<MemoryRouter><NotificationsPanel /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: /Notifications,/ }));
  await screen.findByText(notification.title);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.matchMutation.mockReturnValue({ select: async () => ({ data: [notification], error: null }) });
  mocks.update.mockReturnValue({ eq: mocks.matchMutation });
  mocks.delete.mockReturnValue({ eq: mocks.matchMutation });
});

describe('NotificationsPanel permissions', () => {
  it.each(['sales_rep', 'driver', 'applicator', 'office', 'entity_recipient'])('lets %s mark a notification as read and hides Delete', async (role) => {
    await openBell(role);

    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Mark as read' }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith({ is_read: true }));
    expect(mocks.matchMutation).toHaveBeenCalledWith('id', notification.id);
  });

  it('lets an admin delete a notification and shows Mark as read', async () => {
    await openBell('admin');

    expect(screen.getByRole('button', { name: 'Mark as read' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(mocks.delete).toHaveBeenCalledOnce());
    expect(mocks.matchMutation).toHaveBeenCalledWith('id', notification.id);
  });
});
