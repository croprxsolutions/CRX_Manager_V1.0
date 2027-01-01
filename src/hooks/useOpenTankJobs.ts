import { useEffect, useState } from 'react';
import { isTerminalJobStatus, type FieldViewJobCard } from '../lib/dispatchDisplay';
import { readOpenTankJobIds } from '../lib/tankJobs';
import type { UserRole } from '../types';

/** Which of these jobs are tank-stock jobs. Read again with every fresh list; a failed read keeps the last answer. */
export function useOpenTankJobs(cards: FieldViewJobCard[], role: UserRole | null): ReadonlySet<string> {
  const [tankJobIds, setTankJobIds] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const open = cards.filter((card) => !isTerminalJobStatus(card.job_status)).map((card) => card.job_id);
    if (!role || open.length === 0) return;
    let cancelled = false;
    // Without an answer the cards keep their usual buttons; the database still refuses, and then says why.
    readOpenTankJobIds(role, open).then((ids) => { if (!cancelled) setTankJobIds(ids); }, () => undefined);
    return () => { cancelled = true; };
  }, [cards, role]);
  return tankJobIds;
}
