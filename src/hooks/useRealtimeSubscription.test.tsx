/**
 * useRealtimeSubscription.test.tsx — Tests for Supabase realtime subscription hook
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';

// ── Mock Supabase (vi.hoisted to avoid hoisting issues) ──────────────────

const { mockSubscribe, mockRemoveChannel, mockChannel, getCapturedCallback } = vi.hoisted(() => {
  const mockSubscribe = vi.fn();
  const mockRemoveChannel = vi.fn();
  let capturedCallback: ((payload: Record<string, unknown>) => void) | undefined;

  const mockChannel = {
    on: vi.fn((_type: string, _opts: Record<string, unknown>, cb: (p: Record<string, unknown>) => void) => {
      capturedCallback = cb;
      return mockChannel;
    }),
    subscribe: mockSubscribe,
  };

  return {
    mockSubscribe,
    mockRemoveChannel,
    mockChannel,
    getCapturedCallback: () => capturedCallback,
  };
});

vi.mock('../lib/db', () => ({
  supabase: {
    channel: vi.fn(() => mockChannel),
    removeChannel: mockRemoveChannel,
  },
}));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));

import {
  useRealtimeSubscription,
  useRealtimeNotes,
  useRealtimeComments,
  useRealtimeNotifications,
  useRealtimeActivity,
} from './useRealtimeSubscription';
import { supabase } from '../lib/db';
import { Sentry } from '../lib/sentry';

// ── Tests ────────────────────────────────────────────────────────────────

describe('useRealtimeSubscription', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => vi.useRealTimers());

  it('creates a channel on mount', () => {
    renderHook(() => useRealtimeSubscription({ table: 'orders' }));
    expect(supabase.channel).toHaveBeenCalledTimes(1);
  });

  it('subscribes to the channel', () => {
    renderHook(() => useRealtimeSubscription({ table: 'orders' }));
    expect(mockSubscribe).toHaveBeenCalledTimes(1);
  });

  it.each(['CHANNEL_ERROR', 'TIMED_OUT'])('reports recovery once after %s, including on the first join', (downStatus) => {
    const onReconnect = vi.fn();
    renderHook(() => useRealtimeSubscription({ table: 'orders', onReconnect }));
    const status = mockSubscribe.mock.calls[0][0];

    status(downStatus);
    expect(onReconnect).not.toHaveBeenCalled();
    status('SUBSCRIBED');
    expect(onReconnect).toHaveBeenCalledTimes(1);
    onReconnect.mockClear();

    status(downStatus);
    status(downStatus);
    expect(onReconnect).not.toHaveBeenCalled();
    status('SUBSCRIBED');
    status('SUBSCRIBED');
    expect(onReconnect).toHaveBeenCalledTimes(1);
    expect(mockSubscribe).toHaveBeenCalledTimes(1);
  });

  it('replaces an unexpectedly closed channel and reports recovery after the replacement joins', () => {
    vi.useFakeTimers();
    const onReconnect = vi.fn();
    renderHook(() => useRealtimeSubscription({ table: 'orders', onReconnect }));
    const status = mockSubscribe.mock.calls[0][0];
    status('SUBSCRIBED');
    status('CLOSED');

    act(() => vi.advanceTimersByTime(1000));
    const [original, replacement] = vi.mocked(supabase.channel).mock.calls;
    expect(replacement[0]).not.toBe(original[0]);
    expect(mockSubscribe).toHaveBeenCalledTimes(2);
    expect(onReconnect).not.toHaveBeenCalled();

    const replacementStatus = mockSubscribe.mock.calls[1][0];
    replacementStatus('SUBSCRIBED');
    replacementStatus('SUBSCRIBED');
    expect(onReconnect).toHaveBeenCalledTimes(1);

    act(() => vi.advanceTimersByTime(30_000));
    replacementStatus('CLOSED');
    act(() => vi.advanceTimersByTime(1000));
    expect(mockSubscribe).toHaveBeenCalledTimes(3);
  });

  it.each([false, true])('backs off and stops reopening a channel (joins before closing: %s)', (joinsBeforeClosing) => {
    vi.useFakeTimers();
    renderHook(() => useRealtimeSubscription({ table: 'orders', onReconnect: vi.fn() }));
    const delays = [1000, 2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000];

    for (const [index, delay] of delays.entries()) {
      const status = mockSubscribe.mock.calls[index][0];
      if (joinsBeforeClosing) status('SUBSCRIBED');
      status('CLOSED');
      act(() => vi.advanceTimersByTime(delay - 1));
      expect(mockSubscribe).toHaveBeenCalledTimes(index + 1);
      act(() => vi.advanceTimersByTime(1));
      expect(mockSubscribe).toHaveBeenCalledTimes(index + 2);
    }

    expect(Sentry.captureException).not.toHaveBeenCalled();
    const finalStatus = mockSubscribe.mock.calls[delays.length][0];
    if (joinsBeforeClosing) finalStatus('SUBSCRIBED');
    finalStatus('CLOSED');
    finalStatus('CLOSED');
    act(() => vi.advanceTimersByTime(60_000));
    expect(mockSubscribe).toHaveBeenCalledTimes(delays.length + 1);
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    expect(Sentry.captureException).toHaveBeenCalledWith(expect.any(Error), {
      tags: { action: 'realtime_reconnect', table: 'orders' },
    });
  });

  it('cancels a pending replacement on unmount', () => {
    vi.useFakeTimers();
    const onReconnect = vi.fn();
    const { unmount } = renderHook(() => useRealtimeSubscription({ table: 'orders', onReconnect }));
    mockSubscribe.mock.calls[0][0]('CLOSED');

    unmount();
    act(() => vi.advanceTimersByTime(1000));
    expect(mockSubscribe).toHaveBeenCalledTimes(1);
    expect(onReconnect).not.toHaveBeenCalled();
  });

  it('ignores recovery from a channel replaced when the filter changes', () => {
    vi.useFakeTimers();
    const onReconnect = vi.fn();
    const { rerender } = renderHook(
      ({ filter }) => useRealtimeSubscription({ table: 'orders', filter, onReconnect }),
      { initialProps: { filter: 'user_id=eq.first' } },
    );
    const oldStatus = mockSubscribe.mock.calls[0][0];
    oldStatus('SUBSCRIBED');
    oldStatus('CHANNEL_ERROR');
    mockRemoveChannel.mockImplementationOnce(() => oldStatus('CLOSED'));

    rerender({ filter: 'user_id=eq.second' });
    const newStatus = mockSubscribe.mock.calls[1][0];
    oldStatus('SUBSCRIBED');
    newStatus('SUBSCRIBED');
    act(() => vi.advanceTimersByTime(1000));
    expect(mockSubscribe).toHaveBeenCalledTimes(2);
    expect(onReconnect).not.toHaveBeenCalled();
  });

  it('gives simultaneous subscriptions to the same table distinct channels', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-02T12:00:00Z'));
    renderHook(() => {
      useRealtimeSubscription({ table: 'notifications' });
      useRealtimeSubscription({ table: 'notifications', event: 'UPDATE' });
    });
    const [bell, inbox] = vi.mocked(supabase.channel).mock.calls;
    expect(bell[0]).not.toBe(inbox[0]);
  });

  it('listens on the specified table', () => {
    renderHook(() => useRealtimeSubscription({ table: 'products' }));
    expect(mockChannel.on).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ table: 'products', schema: 'public' }),
      expect.any(Function),
    );
  });

  it('defaults to wildcard event (*)', () => {
    renderHook(() => useRealtimeSubscription({ table: 'products' }));
    expect(mockChannel.on).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ event: '*' }),
      expect.any(Function),
    );
  });

  it('uses specified event type', () => {
    renderHook(() => useRealtimeSubscription({ table: 'products', event: 'INSERT' }));
    expect(mockChannel.on).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ event: 'INSERT' }),
      expect.any(Function),
    );
  });

  it('binds multiple filtered events before subscribing to one channel', () => {
    renderHook(() => useRealtimeSubscription({
      table: 'notifications',
      event: ['INSERT', 'UPDATE'],
      filter: 'user_id=eq.abc',
    }));

    expect(supabase.channel).toHaveBeenCalledTimes(1);
    expect(mockChannel.on.mock.calls.map(([, binding]) => binding)).toEqual([
      { event: 'INSERT', schema: 'public', table: 'notifications', filter: 'user_id=eq.abc' },
      { event: 'UPDATE', schema: 'public', table: 'notifications', filter: 'user_id=eq.abc' },
    ]);
    expect(mockSubscribe).toHaveBeenCalledTimes(1);
    expect(mockSubscribe.mock.invocationCallOrder[0]).toBeGreaterThan(mockChannel.on.mock.invocationCallOrder[1]);
  });

  it('passes filter to subscription config', () => {
    renderHook(() => useRealtimeSubscription({ table: 'notes', filter: 'user_id=eq.abc' }));
    expect(mockChannel.on).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ filter: 'user_id=eq.abc' }),
      expect.any(Function),
    );
  });

  it('removes channel on unmount', () => {
    const { unmount } = renderHook(() => useRealtimeSubscription({ table: 'orders' }));
    unmount();
    expect(mockRemoveChannel).toHaveBeenCalledWith(mockChannel);
  });

  it('calls onChange callback on any event', () => {
    const onChange = vi.fn();
    renderHook(() => useRealtimeSubscription({ table: 'orders', onChange }));
    getCapturedCallback()?.({ eventType: 'INSERT', new: {}, old: {} });
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('calls onInsert callback for INSERT events', () => {
    const onInsert = vi.fn();
    renderHook(() => useRealtimeSubscription({ table: 'orders', onInsert }));
    getCapturedCallback()?.({ eventType: 'INSERT', new: { id: 1 }, old: {} });
    expect(onInsert).toHaveBeenCalledTimes(1);
  });

  it('calls onUpdate callback for UPDATE events', () => {
    const onUpdate = vi.fn();
    renderHook(() => useRealtimeSubscription({ table: 'orders', onUpdate }));
    getCapturedCallback()?.({ eventType: 'UPDATE', new: { id: 1 }, old: { id: 1 } });
    expect(onUpdate).toHaveBeenCalledTimes(1);
  });

  it('calls onDelete callback for DELETE events', () => {
    const onDelete = vi.fn();
    renderHook(() => useRealtimeSubscription({ table: 'orders', onDelete }));
    getCapturedCallback()?.({ eventType: 'DELETE', new: {}, old: { id: 1 } });
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it('does not call onInsert for UPDATE events', () => {
    const onInsert = vi.fn();
    renderHook(() => useRealtimeSubscription({ table: 'orders', onInsert }));
    getCapturedCallback()?.({ eventType: 'UPDATE', new: {}, old: {} });
    expect(onInsert).not.toHaveBeenCalled();
  });
});

// ── Convenience Hooks ────────────────────────────────────────────────────

describe('useRealtimeNotes', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('subscribes to team_notes table', () => {
    renderHook(() => useRealtimeNotes(vi.fn()));
    expect(mockChannel.on).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ table: 'team_notes' }),
      expect.any(Function),
    );
  });
});

describe('useRealtimeComments', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('subscribes to team_note_comments with filter', () => {
    renderHook(() => useRealtimeComments('note-123', vi.fn()));
    expect(mockChannel.on).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ table: 'team_note_comments', filter: 'note_id=eq.note-123' }),
      expect.any(Function),
    );
  });

  it('does not subscribe when noteId is null (disabled)', () => {
    renderHook(() => useRealtimeComments(null, vi.fn()));
    expect(supabase.channel).not.toHaveBeenCalled();
    expect(mockChannel.on).not.toHaveBeenCalled();
  });
});

describe('useRealtimeNotifications', () => {
  beforeEach(() => { vi.clearAllMocks(); });
  afterEach(() => vi.useRealTimers());

  it('subscribes to notifications with user filter', () => {
    renderHook(() => useRealtimeNotifications('user-abc', vi.fn()));
    expect(mockChannel.on).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ table: 'notifications', filter: 'user_id=eq.user-abc' }),
      expect.any(Function),
    );
  });

  it('re-reads the bell after a lost connection and resubscribes after CLOSED', () => {
    vi.useFakeTimers();
    const onChange = vi.fn();
    renderHook(() => useRealtimeNotifications('user-abc', onChange));
    const status = mockSubscribe.mock.calls[0][0];
    status('SUBSCRIBED');
    expect(onChange).not.toHaveBeenCalled();

    getCapturedCallback()?.({ eventType: 'INSERT', new: {}, old: {} });
    expect(onChange).toHaveBeenCalledTimes(1);
    status('CLOSED');
    act(() => vi.advanceTimersByTime(1000));
    expect(mockSubscribe).toHaveBeenCalledTimes(2);
    mockSubscribe.mock.calls[1][0]('SUBSCRIBED');
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});

describe('useRealtimeActivity', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('subscribes to note_activity_log with filter', () => {
    renderHook(() => useRealtimeActivity('note-456', vi.fn()));
    expect(mockChannel.on).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ table: 'note_activity_log', filter: 'note_id=eq.note-456' }),
      expect.any(Function),
    );
  });

  it('does not subscribe when noteId is null (disabled)', () => {
    renderHook(() => useRealtimeActivity(null, vi.fn()));
    expect(supabase.channel).not.toHaveBeenCalled();
    expect(mockChannel.on).not.toHaveBeenCalled();
  });
});
