import { useEffect, useState } from 'react';
import { isTerminalJobStatus, type FieldViewJobCard } from '../lib/dispatchDisplay';
import { readOpenTankJobIds } from '../lib/tankJobs';

/** Which of these jobs are tank-stock jobs. Read again with every fresh list; a failed read keeps the last answer. */
export function useOpenTankJobs(cards: FieldViewJobCard[]): ReadonlySet<string> {
  const [tankJobIds, setTankJobIds] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if (!cards.some((card) => !isTerminalJobStatus(card.job_status))) return;
    let cancelled = false;
    // Without an answer the cards keep their usual buttons; the database still refuses, and then says why.
    readOpenTankJobIds().then((ids) => { if (!cancelled) setTankJobIds(ids); }, () => undefined);
    return () => { cancelled = true; };
  }, [cards]);
  return tankJobIds;
}
