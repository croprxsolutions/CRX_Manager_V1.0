import { useCallback, useEffect, useRef, useState } from 'react';
import { readTankWorkOpen } from '../lib/tankJobs';
import type { UserRole } from '../types';

const READ_AGAIN_AFTER_MS = 60_000;

/**
 * Whether the menu shows the tank pages. Read for each role, and again when the person moves to another page or comes back to the
 * window, at most once a minute. Hidden until the first answer; a failed read keeps the last one.
 */
export function useTankWorkOpen(role: UserRole | undefined, page: string, mayMix: boolean): boolean {
  const [openFor, setOpenFor] = useState<UserRole | null>(null);
  const lastRead = useRef<{ role: UserRole; at: number } | null>(null);

  const readIfDue = useCallback(() => {
    if (!role) {
      lastRead.current = null;
      return;
    }
    const last = lastRead.current;
    if (last?.role === role && Date.now() - last.at < READ_AGAIN_AFTER_MS) return;
    const read = { role, at: Date.now() };
    lastRead.current = read;
    // Only the newest read may answer.
    readTankWorkOpen(role, mayMix).then((open) => { if (lastRead.current === read) setOpenFor(open ? role : null); }, () => undefined);
  }, [role, mayMix]);

  useEffect(() => { readIfDue(); }, [readIfDue, page]);

  useEffect(() => {
    const onReturn = () => { if (document.visibilityState === 'visible') readIfDue(); };
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [readIfDue]);

  return !!role && openFor === role;
}
