// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockRead } = vi.hoisted(() => ({
  mockRead: vi.fn<(userId: string | null) => Promise<Set<string>>>(),
}));

vi.mock('../lib/offlineQueue', () => ({ getQueuedJobCompletionIds: mockRead }));

import { useQueuedJobCompletions } from './useQueuedJobCompletions';

const user = { id: 'applicator-1' };

async function advanceQueueTimer(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  mockRead.mockReset().mockImplementation(async () => new Set());
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useQueuedJobCompletions', () => {
  it('reads on mount and every five seconds after that', async () => {
    mockRead
      .mockResolvedValueOnce(new Set(['job-1']))
      .mockResolvedValueOnce(new Set(['job-2']));
    const { result } = renderHook(() => useQueuedJobCompletions(user));

    expect(mockRead).toHaveBeenCalledTimes(1);
    await advanceQueueTimer(4_999);
    expect(result.current.queuedJobIds).toEqual(new Set(['job-1']));
    expect(mockRead).toHaveBeenCalledTimes(1);

    await advanceQueueTimer(1);
    expect(result.current.queuedJobIds).toEqual(new Set(['job-2']));
    expect(mockRead).toHaveBeenCalledTimes(2);

    await advanceQueueTimer(5_000);
    expect(result.current.queuedJobIds).toEqual(new Set());
    expect(mockRead).toHaveBeenCalledTimes(3);
  });

  it('scopes each read to the signed-in user and refreshes immediately when the ID changes', async () => {
    mockRead
      .mockResolvedValueOnce(new Set(['job-1']))
      .mockResolvedValueOnce(new Set(['job-2']));
    const initialProps: { signedInUser: typeof user | null } = { signedInUser: user };
    const { result, rerender } = renderHook(
      ({ signedInUser }) => useQueuedJobCompletions(signedInUser),
      { initialProps },
    );

    await advanceQueueTimer(0);
    expect(result.current.queuedJobIds).toEqual(new Set(['job-1']));

    rerender({ signedInUser: { id: 'applicator-2' } });
    await advanceQueueTimer(0);
    expect(result.current.queuedJobIds).toEqual(new Set(['job-2']));

    rerender({ signedInUser: null });
    await advanceQueueTimer(0);
    expect(result.current.queuedJobIds).toEqual(new Set());
    expect(mockRead.mock.calls).toEqual([['applicator-1'], ['applicator-2'], [null]]);
  });

  it('clears the previous user’s jobs while the next user’s read is pending', async () => {
    mockRead
      .mockResolvedValueOnce(new Set(['previous-user-job']))
      .mockReturnValueOnce(new Promise(() => {}));
    const { result, rerender } = renderHook(
      ({ signedInUser }) => useQueuedJobCompletions(signedInUser),
      { initialProps: { signedInUser: user } },
    );
    await advanceQueueTimer(0);
    expect(result.current.queuedJobIds).toEqual(new Set(['previous-user-job']));

    rerender({ signedInUser: { id: 'applicator-2' } });

    expect(result.current.queuedJobIds).toEqual(new Set());
  });

  it('ignores a late mark from the previous user after the next user’s read finishes', async () => {
    mockRead
      .mockResolvedValueOnce(new Set(['previous-user-job']))
      .mockResolvedValueOnce(new Set(['current-user-job']));
    const { result, rerender } = renderHook(
      ({ signedInUser }) => useQueuedJobCompletions(signedInUser),
      { initialProps: { signedInUser: user } },
    );
    await advanceQueueTimer(0);
    const markPreviousUserJob = result.current.markQueued;

    rerender({ signedInUser: { id: 'applicator-2' } });
    await advanceQueueTimer(0);
    await act(async () => { markPreviousUserJob('late-previous-user-job'); });

    expect(result.current.queuedJobIds).toEqual(new Set(['current-user-job']));
    expect(mockRead.mock.calls).toEqual([['applicator-1'], ['applicator-2']]);
  });

  it('keeps a job marked queued when a read started before the mark finishes late', async () => {
    let finishOldRead!: (ids: Set<string>) => void;
    let finishNewRead!: (ids: Set<string>) => void;
    mockRead
      .mockResolvedValueOnce(new Set(['existing-job']))
      .mockReturnValueOnce(new Promise((resolve) => { finishOldRead = resolve; }))
      .mockReturnValueOnce(new Promise((resolve) => { finishNewRead = resolve; }));
    const { result } = renderHook(() => useQueuedJobCompletions(user));
    await advanceQueueTimer(5_000);
    expect(mockRead).toHaveBeenCalledTimes(2);

    act(() => result.current.markQueued('just-saved-job'));
    const expected = new Set(['existing-job', 'just-saved-job']);
    expect(result.current.queuedJobIds).toEqual(expected);
    expect(mockRead).toHaveBeenCalledTimes(3);

    await act(async () => finishOldRead(new Set(['existing-job'])));
    expect(result.current.queuedJobIds).toEqual(expected);

    await act(async () => finishNewRead(expected));
    expect(result.current.queuedJobIds).toEqual(expected);
  });

  it('preserves set identity when a read returns the same IDs in a different order', async () => {
    mockRead
      .mockResolvedValueOnce(new Set(['job-1', 'job-2']))
      .mockResolvedValueOnce(new Set(['job-2', 'job-1']));
    const { result } = renderHook(() => useQueuedJobCompletions(user));
    await advanceQueueTimer(0);
    const shown = result.current.queuedJobIds;
    expect(shown).toEqual(new Set(['job-1', 'job-2']));

    await advanceQueueTimer(5_000);

    expect(mockRead).toHaveBeenCalledTimes(2);
    expect(result.current.queuedJobIds).toBe(shown);
  });

  it('keeps the shown set when storage rejects a read', async () => {
    mockRead
      .mockResolvedValueOnce(new Set(['job-1']))
      .mockRejectedValueOnce(new Error('Storage unavailable'));
    const { result } = renderHook(() => useQueuedJobCompletions(user));
    await advanceQueueTimer(0);
    const shown = result.current.queuedJobIds;
    expect(shown).toEqual(new Set(['job-1']));

    await advanceQueueTimer(5_000);

    expect(mockRead).toHaveBeenCalledTimes(2);
    expect(result.current.queuedJobIds).toBe(shown);
  });

  it('clears the polling interval on unmount', async () => {
    const { unmount } = renderHook(() => useQueuedJobCompletions(user));
    await advanceQueueTimer(5_000);
    expect(mockRead).toHaveBeenCalledTimes(2);

    unmount();
    await advanceQueueTimer(10_000);

    expect(mockRead).toHaveBeenCalledTimes(2);
  });
});
