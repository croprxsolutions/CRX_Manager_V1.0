import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

const state = vi.hoisted(() => ({
  location: { key: 'first' },
  toast: vi.fn(),
  sessionUser: 'user-1' as string | null,
  sessionError: false,
}));

vi.mock('react-router-dom', () => ({ useLocation: () => state.location }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: state.toast }) }));
vi.mock('../lib/db', () => ({
  supabase: { auth: { getSession: async () => {
    if (state.sessionError) throw new Error('temporary session lookup failure');
    return { data: { session: state.sessionUser ? { user: { id: state.sessionUser } } : null } };
  } } },
}));

import { usePurchaseOrderFeedback } from './usePurchaseOrderFeedback';

beforeEach(() => {
  state.location = { key: 'first' };
  state.sessionUser = 'user-1';
  state.sessionError = false;
  state.toast.mockReset();
});

describe('usePurchaseOrderFeedback', () => {
  it('shows feedback while the form is still current and the same user is signed in', async () => {
    const { result } = renderHook(() => usePurchaseOrderFeedback('user-1'));
    act(() => { result.current.notify('success', 'Purchase order saved'); });
    await waitFor(() => expect(state.toast).toHaveBeenCalledWith('success', 'Purchase order saved'));
  });

  it('does not show a late reply after a different account signs in', async () => {
    const { result, rerender } = renderHook(({ userId }) => usePurchaseOrderFeedback(userId), {
      initialProps: { userId: 'user-1' },
    });
    const lateNotify = result.current.notify;
    act(() => { state.location = { key: 'second' }; });
    rerender({ userId: 'user-1' });
    state.sessionUser = 'user-2';

    await act(async () => { lateNotify('error', 'Earlier purchase order failed'); });
    await waitFor(() => expect(state.toast).not.toHaveBeenCalled());
  });

  it('shows a late reply when its original account is still signed in', async () => {
    const { result, rerender } = renderHook(({ userId }) => usePurchaseOrderFeedback(userId), {
      initialProps: { userId: 'user-1' },
    });
    const lateNotify = result.current.notify;
    act(() => { state.location = { key: 'second' }; });
    rerender({ userId: 'user-1' });

    await act(async () => { lateNotify('error', 'Earlier purchase order failed'); });
    await waitFor(() => expect(state.toast).toHaveBeenCalledWith('error', 'Earlier purchase order failed'));
  });

  it('does not show a late reply after the original account signs out', async () => {
    const { result, rerender } = renderHook(({ userId }) => usePurchaseOrderFeedback(userId), {
      initialProps: { userId: 'user-1' },
    });
    const lateNotify = result.current.notify;
    act(() => { state.location = { key: 'second' }; });
    rerender({ userId: 'user-1' });
    state.sessionUser = null;

    await act(async () => { lateNotify('error', 'Earlier purchase order failed'); });
    await waitFor(() => expect(state.toast).not.toHaveBeenCalled());
  });

  it('shows a generic recovery message if a late reply session check fails', async () => {
    state.sessionError = true;
    const { result } = renderHook(() => usePurchaseOrderFeedback('user-1'));
    act(() => { result.current.notify('success', 'Private PO details'); });
    await waitFor(() => expect(state.toast).toHaveBeenCalledWith(
      'warning', 'A purchase order update may have completed. Check the order list before retrying.',
    ));
    expect(state.toast).not.toHaveBeenCalledWith('success', 'Private PO details');
  });
});
