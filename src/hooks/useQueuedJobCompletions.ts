/**
 * Which jobs have a completion saved on this phone that is still waiting to send.
 * Reads the offline queue now and every 5 seconds (the same check the offline banner
 * runs), so a completion that sends, needs attention or is discarded drops out on its own.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { getQueuedJobCompletionIds } from '../lib/offlineQueue';
import { useLatestRef } from './useLatestRef';

const QUEUE_CHECK_MS = 5000;
const EMPTY_JOB_IDS: ReadonlySet<string> = new Set();

function sameIds(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((id) => b.has(id));
}

/** `user` is the signed-in person; only their own saved completions count. */
export function useQueuedJobCompletions(user: { id: string } | null | undefined) {
  const currentUserId = user?.id ?? null;
  const latestUserId = useLatestRef(currentUserId);
  const [queue, setQueue] = useState<{ userId: string | null; ids: ReadonlySet<string> }>({ userId: null, ids: EMPTY_JOB_IDS });
  // Only the newest read may set state: a read that started before a completion was
  // saved must not take its job back off the list.
  const readSeq = useRef(0);

  const refresh = useCallback(async () => {
    const seq = ++readSeq.current;
    try {
      const ids = await getQueuedJobCompletionIds(currentUserId);
      // Same jobs as shown: keep the same set, so the screen does not redraw every check.
      if (seq === readSeq.current && currentUserId === latestUserId.current) {
        setQueue((prev) => (prev.userId === currentUserId && sameIds(prev.ids, ids) ? prev : { userId: currentUserId, ids }));
      }
    } catch {
      // Offline storage unavailable: keep what is shown; the offline banner reports storage errors.
    }
  }, [currentUserId, latestUserId]);

  useEffect(() => {
    void refresh();
    const interval = setInterval(() => void refresh(), QUEUE_CHECK_MS);
    return () => {
      clearInterval(interval);
      readSeq.current += 1;
    };
  }, [refresh]);

  /** Show a just-saved completion at once, before the next queue read confirms it. */
  const markQueued = useCallback((jobId: string) => {
    if (!currentUserId || currentUserId !== latestUserId.current) return;
    readSeq.current += 1;
    setQueue((prev) => ({
      userId: currentUserId,
      ids: new Set(prev.userId === currentUserId ? prev.ids : EMPTY_JOB_IDS).add(jobId),
    }));
    void refresh();
  }, [currentUserId, latestUserId, refresh]);

  const queuedJobIds = queue.userId === currentUserId ? queue.ids : EMPTY_JOB_IDS;
  return { queuedJobIds, markQueued };
}
