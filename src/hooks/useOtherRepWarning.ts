import { createContext, useLayoutEffect, useRef, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { readOtherRepJobs } from '../lib/jobOwners';
import type { OtherRepJobs } from '../lib/myRecords';
import { useLoad } from './useLoad';

/**
 * Which of these jobs belong to other sales reps. Null when there is nothing to say: the reader is not a sales rep,
 * none do, or it is not known (still loading, or the read failed).
 */
export function useOtherRepJobs(jobIds: string[]): OtherRepJobs | null {
  const { profile } = useAuth();
  const userId = profile?.role === 'sales_rep' ? profile.id : null;
  const ids = [...new Set(jobIds)].sort();
  const read = useLoad(
    userId && ids.length > 0 ? `${userId}:${ids.join()}` : null,
    () => readOtherRepJobs(ids, userId ?? ''),
    { report: { tags: { source: 'fetch', action: 'load_job_owners' } } },
  );
  return read.status === 'loaded' && read.data.jobIds.length > 0 ? read.data : null;
}

/**
 * "This is Rep A's job": asked before a rep changes another rep's job, once per job while the page is open
 * (Mason, 2026-12-25). It only warns: `ask` runs the action at once when there is nothing to ask or whose job it is
 * is not known, and otherwise after "Go ahead". "Go back" runs nothing, so what was typed stays.
 */
export function useOtherRepWarning(jobIds: string[]) {
  const others = useOtherRepJobs(jobIds);
  const goneAhead = useRef(new Set<string>());
  const [pending, setPending] = useState<{ action: () => void; attempt?: string; declined?: () => void } | null>(null);

  // A question about jobs no longer on screen goes away unanswered.
  const shown = jobIds.join();
  useLayoutEffect(() => () => setPending(null), [shown]);

  // Nor can it stay once nothing says whose job it is any more: it could not be shown or answered. Counts as "Go back".
  useLayoutEffect(() => {
    if (others || !pending) return;
    setPending(null);
    pending.declined?.();
  }, [others, pending]);

  /** `attempt` names a save that may be sent again: once let through, a retry of it is never stopped to ask. */
  function ask(action: () => void, attempt?: string, declined?: () => void) {
    const passed = attempt !== undefined && goneAhead.current.has(attempt);
    if (!passed && others?.jobIds.some((id) => !goneAhead.current.has(id))) {
      setPending({ action, attempt, declined });
      return;
    }
    if (attempt !== undefined) goneAhead.current.add(attempt);
    action();
  }

  function goAhead() {
    if (!pending) return;
    others?.jobIds.forEach((id) => goneAhead.current.add(id));
    if (pending.attempt !== undefined) goneAhead.current.add(pending.attempt);
    setPending(null);
    pending.action();
  }

  function goBack() {
    setPending(null);
    pending?.declined?.();
  }

  return { others, asking: pending !== null && others !== null, ask, goAhead, goBack };
}

/** The job page's warning, for a panel inside it, so both ask once between them. Null outside a page that has one. */
export const OtherRepWarningContext = createContext<ReturnType<typeof useOtherRepWarning> | null>(null);
