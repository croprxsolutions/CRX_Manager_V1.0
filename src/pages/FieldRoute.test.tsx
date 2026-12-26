/**
 * FieldRoute.test.tsx — F1 regression guard (Codex cross-review, 2026-06-14).
 *
 * The /my-route list called `statusToBadgeVariant(stop.status)`, but
 * statusToBadgeVariant is a Record (indexed like `statusToBadgeVariant[status]`),
 * not a function — so rendering ANY stop card threw a runtime TypeError. The
 * pre-commit gate that ran for these commits did `npm run build` (esbuild
 * transpile, no type-check) and missed it. This render test fails if a stop
 * card can't render; combined with `npm run typecheck` in the gate it closes
 * the regression.
 */
import { beforeEach, describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import FieldRoute from './FieldRoute';

const getQueueSummaryMock = vi.hoisted(() => vi.fn());
const stopQueryMock = vi.hoisted(() => vi.fn());
const captureExceptionMock = vi.hoisted(() => vi.fn());

const stopRow = {
  id: 'd1', delivery_number: 'DEL-001', status: 'in_progress',
  scheduled_date: '2026-06-14', scheduled_time: null, priority: 'normal',
  assigned_driver: 'u1', delivery_notes: null, customer: { farm_name: 'Wells Farm' },
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return { ...(actual as object), useNavigate: () => vi.fn() };
});
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: 'u1', full_name: 'Admin', role: 'admin' } }),
}));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: captureExceptionMock } }));
vi.mock('../hooks/useOnlineStatus', () => ({ useOnlineStatus: () => true }));
vi.mock('../lib/offlineQueue', () => ({ getQueueSummary: getQueueSummaryMock }));

vi.mock('../lib/db', () => {
  // Chain: from().select().is().in().order().order() → { data, error }
  const order2 = vi.fn(() => stopQueryMock());
  const order1 = vi.fn(() => ({ order: order2 }));
  const inFn = vi.fn(() => ({ order: order1 }));
  const isFn = vi.fn(() => ({ in: inFn }));
  const selectFn = vi.fn(() => ({ is: isFn }));
  return { supabase: { from: vi.fn(() => ({ select: selectFn })) } };
});

describe('FieldRoute — stops list renders (F1 regression guard)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    stopQueryMock.mockReset().mockResolvedValue({ data: [stopRow], error: null });
    captureExceptionMock.mockReset();
    getQueueSummaryMock.mockResolvedValue({
      ownedTotal: 0,
      ownedAutoSyncable: 0,
      ownedNeedsAttention: 0,
      ownedOfficeResolved: 0,
      otherUserTotal: 0,
      ownerUnknownTotal: 0,
      nextAutoSyncAt: null,
    });
  });

  it('renders a stop card with its status badge without crashing', async () => {
    render(<MemoryRouter><FieldRoute /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('Wells Farm')).toBeInTheDocument());
    // The in_progress badge ("In progress") is rendered via
    // statusToBadgeVariant[stop.status] — the exact line that threw when it was
    // called as a function. Its presence proves the card rendered.
    expect(screen.getByText('In progress')).toBeInTheDocument();
    expect(screen.queryByText('No open stops right now')).not.toBeInTheDocument();
  });

  it('does not claim another user\'s saved work is waiting for the current user to sync', async () => {
    getQueueSummaryMock.mockResolvedValue({
      ownedTotal: 0,
      ownedAutoSyncable: 0,
      ownedNeedsAttention: 0,
      ownedOfficeResolved: 0,
      otherUserTotal: 1,
      ownerUnknownTotal: 0,
      nextAutoSyncAt: null,
    });

    render(<MemoryRouter><FieldRoute /></MemoryRouter>);

    expect(await screen.findByText('Another user has saved offline work')).toBeInTheDocument();
    expect(screen.queryByText('1 waiting to sync')).not.toBeInTheDocument();
  });

  it('updates the queue message without formatting unchanged stop dates again', async () => {
    vi.useFakeTimers();
    const dateFormat = vi.spyOn(Date.prototype, 'toLocaleDateString');
    try {
      render(<MemoryRouter><FieldRoute /></MemoryRouter>);
      await act(async () => { await Promise.resolve(); });
      const formatsBeforePoll = dateFormat.mock.calls.length;
      expect(formatsBeforePoll).toBeGreaterThan(0);
      const callsBeforeInterval = getQueueSummaryMock.mock.calls.length;
      expect(callsBeforeInterval).toBeGreaterThan(0);

      getQueueSummaryMock.mockResolvedValue({
        ownedTotal: 1,
        ownedAutoSyncable: 1,
        ownedNeedsAttention: 0,
        ownedOfficeResolved: 0,
        otherUserTotal: 0,
        ownerUnknownTotal: 0,
        nextAutoSyncAt: null,
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });

      expect(getQueueSummaryMock.mock.calls.length).toBeGreaterThan(callsBeforeInterval);
      expect(screen.getByText('1 waiting to sync')).toBeInTheDocument();
      expect(dateFormat).toHaveBeenCalledTimes(formatsBeforePoll);
    } finally {
      dateFormat.mockRestore();
      vi.useRealTimers();
    }
  });

  it('keeps the newest stop response when an older request finishes last', async () => {
    const olderRequest = deferred<{ data: typeof stopRow[]; error: null }>();
    const newerRequest = deferred<{ data: typeof stopRow[]; error: null }>();
    stopQueryMock
      .mockReset()
      .mockReturnValueOnce(olderRequest.promise)
      .mockReturnValueOnce(newerRequest.promise);

    render(<MemoryRouter><FieldRoute /></MemoryRouter>);
    await waitFor(() => expect(stopQueryMock).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: 'Refresh stops' }));
    await waitFor(() => expect(stopQueryMock).toHaveBeenCalledTimes(2));

    newerRequest.resolve({
      data: [{ ...stopRow, id: 'new', customer: { farm_name: 'Newest Farm' } }],
      error: null,
    });
    expect(await screen.findByText('Newest Farm')).toBeInTheDocument();

    olderRequest.resolve({
      data: [{ ...stopRow, id: 'old', customer: { farm_name: 'Stale Farm' } }],
      error: null,
    });
    await waitFor(() => expect(screen.queryByText('Stale Farm')).not.toBeInTheDocument());
    expect(screen.getByText('Newest Farm')).toBeInTheDocument();
  });

  it('invalidates a pending stop request when the route unmounts', async () => {
    const pendingRequest = deferred<{ data: null; error: Error }>();
    stopQueryMock.mockReset().mockReturnValueOnce(pendingRequest.promise);

    const { unmount } = render(<MemoryRouter><FieldRoute /></MemoryRouter>);
    await waitFor(() => expect(stopQueryMock).toHaveBeenCalledTimes(1));
    unmount();

    await act(async () => {
      pendingRequest.resolve({ data: null, error: new Error('late route failure') });
      await pendingRequest.promise;
    });

    expect(captureExceptionMock).not.toHaveBeenCalled();
  });

  it('shows today\'s saved route, read-only, when a later load fails in a dead spot', async () => {
    const first = render(<MemoryRouter><FieldRoute /></MemoryRouter>);
    expect(await screen.findByText('Wells Farm')).toBeInTheDocument();
    first.unmount();

    stopQueryMock.mockReset().mockResolvedValue({ data: null, error: new Error('Failed to fetch') });
    render(<MemoryRouter><FieldRoute /></MemoryRouter>);
    expect(await screen.findByText(/^No signal — showing your route as of /)).toBeInTheDocument();
    expect(screen.getByText("You can't complete stops until signal returns.")).toBeInTheDocument();
    expect(screen.getByText('Wells Farm')).toBeInTheDocument();
    expect(screen.queryByText("Couldn't load your stops")).not.toBeInTheDocument();

    // Signal back: Try again loads the live route and the banner goes.
    stopQueryMock.mockReset().mockResolvedValue({ data: [{ ...stopRow, customer: { farm_name: 'Live Farm' } }], error: null });
    fireEvent.click(screen.getByRole('button', { name: /Try again/ }));
    expect(await screen.findByText('Live Farm')).toBeInTheDocument();
    expect(screen.queryByText(/^No signal — showing your route/)).not.toBeInTheDocument();
  });

  it('keeps only what the list shows on the phone', async () => {
    render(<MemoryRouter><FieldRoute /></MemoryRouter>);
    expect(await screen.findByText('Wells Farm')).toBeInTheDocument();
    const saved = Object.keys(window.localStorage).filter((key) => key.startsWith('crx:today-snapshot:'));
    expect(saved).toHaveLength(1);
    const [stop] = JSON.parse(window.localStorage.getItem(saved[0])!).data;
    expect(stop).not.toHaveProperty('priority');
    expect(stop).not.toHaveProperty('customer_id');
    expect(stop.customer).toEqual({ farm_name: 'Wells Farm' });
  });

  it("removes the saved route when the server refuses access, instead of showing it as no signal", async () => {
    const first = render(<MemoryRouter><FieldRoute /></MemoryRouter>);
    expect(await screen.findByText('Wells Farm')).toBeInTheDocument();
    first.unmount();

    stopQueryMock.mockReset().mockResolvedValue({ data: null, error: { code: '42501', message: 'permission denied for table deliveries' } });
    render(<MemoryRouter><FieldRoute /></MemoryRouter>);
    expect(await screen.findByText("Couldn't load your stops")).toBeInTheDocument();
    expect(screen.queryByText('Wells Farm')).not.toBeInTheDocument();
    expect(Object.keys(window.localStorage).filter((key) => key.startsWith('crx:today-snapshot:'))).toHaveLength(0);
  });

  it("drops a stop's saved copy once a refresh shows it left the route", async () => {
    const stopKey = 'crx:today-snapshot:v1:u1:';
    const first = render(<MemoryRouter><FieldRoute /></MemoryRouter>);
    expect(await screen.findByText('Wells Farm')).toBeInTheDocument();
    first.unmount();
    // FieldStop saved d1 and d9; only d1 was on the route, and now d1 has left it.
    const routeKey = Object.keys(window.localStorage).find((key) => key.startsWith(stopKey))!;
    const day = routeKey.slice(stopKey.length).split(':')[0];
    window.localStorage.setItem(`${stopKey}${day}:stop:d1`, JSON.stringify({ savedAt: new Date().toISOString(), data: { id: 'd1' } }));
    window.localStorage.setItem(`${stopKey}${day}:stop:d9`, JSON.stringify({ savedAt: new Date().toISOString(), data: { id: 'd9' } }));

    stopQueryMock.mockReset().mockResolvedValue({ data: [{ ...stopRow, id: 'd2', customer: { farm_name: 'Live Farm' } }], error: null });
    render(<MemoryRouter><FieldRoute /></MemoryRouter>);
    expect(await screen.findByText('Live Farm')).toBeInTheDocument();
    expect(window.localStorage.getItem(`${stopKey}${day}:stop:d1`)).toBeNull();
    // A stop the route never listed is not this refresh's to judge.
    expect(window.localStorage.getItem(`${stopKey}${day}:stop:d9`)).not.toBeNull();
  });

  it('still says it could not load when there is no saved route for today', async () => {
    stopQueryMock.mockReset().mockResolvedValue({ data: null, error: new Error('Failed to fetch') });
    render(<MemoryRouter><FieldRoute /></MemoryRouter>);
    expect(await screen.findByText("Couldn't load your stops")).toBeInTheDocument();
  });
});
