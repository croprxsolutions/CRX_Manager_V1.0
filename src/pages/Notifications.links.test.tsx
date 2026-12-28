import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Notifications from './Notifications';
import { notificationRoute } from '../lib/notificationRoutes';
import { useRealtimeSubscription } from '../hooks/useRealtimeSubscription';

const rows = vi.hoisted(() => ({ list: [] as Array<Record<string, unknown>> }));
const toast = vi.hoisted(() => vi.fn());

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'user-1' } }) }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('../hooks/useRealtimeSubscription', () => ({ useRealtimeSubscription: vi.fn() }));
vi.mock('../lib/activityLogger', () => ({ withSenderNames: async (list: unknown[]) => list }));
vi.mock('../lib/pagedRead', () => ({
  PAGE_SIZE: 1000,
  fetchAllRows: vi.fn(async () => ({ data: rows.list, error: null })),
}));
vi.mock('../lib/db', () => {
  const query: Record<string, unknown> = {};
  query.update = () => query;
  query.eq = () => query;
  query.select = () => Promise.resolve({ data: [{}], error: null });
  return {
    supabase: { from: () => query },
    checkMutationResult: vi.fn(),
    sanitizeError: (err: unknown) => String(err),
  };
});

function Landed() {
  const location = useLocation();
  return <p>Landed on {location.pathname}{location.search}</p>;
}

function renderInbox() {
  const router = createMemoryRouter([
    { path: '/notifications', element: <Notifications /> },
    { path: '*', element: <Landed /> },
  ], { initialEntries: ['/notifications'] });
  render(<RouterProvider router={router} />);
}

const notice = (type: string, title: string) => ({
  id: `n-${type}`, user_id: 'user-1', title, message: 'Body', is_read: true, created_at: '2026-12-01T12:00:00Z',
  notification_type: 'info', related_entity_type: type, related_entity_id: 'rec-1',
});

describe('Notifications page links (#2735)', () => {
  beforeEach(() => { rows.list = []; });

  it.each([
    ['payment', 'Payment recorded', '/payments'],
    ['return', 'Return received', '/returns'],
    ['commission', 'Commission paid', '/commission-payments'],
  ])('opens the %s list page, which has no detail address', async (type, title, path) => {
    rows.list = [notice(type, title)];
    renderInbox();
    fireEvent.click(await screen.findByText(title));
    // Used to go to e.g. /payments/rec-1, an address the app does not serve.
    expect(await screen.findByText(`Landed on ${path}`)).toBeInTheDocument();
  });

  it('still opens the record for a type that has a detail page', async () => {
    rows.list = [notice('invoice', 'Invoice sent')];
    renderInbox();
    fireEvent.click(await screen.findByText('Invoice sent'));
    await waitFor(() => expect(screen.getByText('Landed on /invoices/rec-1')).toBeInTheDocument());
  });

  it('only reformats the notification changed by a realtime update', async () => {
    rows.list = [1, 2, 3].map((id) => ({ ...notice('invoice', `Synthetic ${id}`), id: `n-${id}`, is_read: false }));
    const formatDate = vi.spyOn(Date.prototype, 'toLocaleString');
    try {
      renderInbox();
      await screen.findByText('Synthetic 3');
      await waitFor(() => expect(formatDate).toHaveBeenCalledTimes(3));

      const subscription = vi.mocked(useRealtimeSubscription).mock.calls.at(-1)?.[0];
      expect(subscription?.onUpdate).toBeDefined();
      subscription?.onUpdate?.({
        eventType: 'UPDATE',
        new: { id: 'n-1', user_id: 'user-1', is_read: true },
        old: {},
        schema: 'public',
        table: 'notifications',
        commit_timestamp: '2026-12-26T12:00:00Z',
        errors: [],
      });
      expect(await screen.findByText('2 unread · 3 total')).toBeInTheDocument();
      await waitFor(() => expect(formatDate).toHaveBeenCalledTimes(4));

      fireEvent.keyDown(screen.getByText('Synthetic 2').closest('[role="button"]')!, { key: 'Enter' });
      expect(await screen.findByText('Landed on /invoices/rec-1')).toBeInTheDocument();
    } finally {
      formatDate.mockRestore();
    }
  });
});

describe('notificationRoute', () => {
  it('opens team notes on the board and ignores unknown types or missing ids', () => {
    expect(notificationRoute('team_note', 'note-1')).toBe('/team-board?note=note-1');
    expect(notificationRoute('mystery', 'rec-1')).toBeNull();
    expect(notificationRoute('toString', 'rec-1')).toBeNull();
    expect(notificationRoute('invoice', null)).toBeNull();
    expect(notificationRoute(null, 'rec-1')).toBeNull();
  });
});
