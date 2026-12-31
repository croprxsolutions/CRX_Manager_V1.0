import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../../lib/db';

interface LoggedPass {
  application_date: string | null;
  spray_date: string | null;
  applied_acres: number | string | null;
  review_decision: string | null;
  job_applied_record_fields: Array<{ applied_acres: number | string | null }> | null;
}

/** The last day a kept pass sprayed any acres. An entry that holds only weather, or a pass taken out, does not count. */
function lastPassDay(passes: LoggedPass[]): string | null {
  const sprayed = (p: LoggedPass) => (p.job_applied_record_fields?.length ? p.job_applied_record_fields : [p]).some((l) => Number(l.applied_acres) > 0);
  return passes.filter((p) => p.review_decision !== 'removed' && sprayed(p))
    .flatMap((p) => p.spray_date ?? p.application_date ?? []).sort().slice(-1)[0] ?? null;
}

/**
 * The last day logged for a job, read again when its status changes and each time its passes are read (`onPassesRead`), so a
 * corrected pass counts at once. A new read that fails keeps the last answer. Null until read.
 */
export function useLastPassDay(jobId: string | undefined, status: string) {
  const [reads, setReads] = useState(0);
  const onPassesRead = useCallback(() => setReads((n) => n + 1), []);
  const [found, setFound] = useState<{ jobId: string; day: string | null } | null>(null);
  useEffect(() => {
    if (!jobId) return;
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase
        .from('job_applied_records')
        .select('application_date, spray_date, applied_acres, review_decision, job_applied_record_fields(applied_acres)')
        .eq('job_id', jobId)
        .order('application_date', { ascending: false });
      if (error) return;
      if (!cancelled) setFound({ jobId, day: lastPassDay((data ?? []) as unknown as LoggedPass[]) });
    })();
    return () => { cancelled = true; };
  }, [jobId, status, reads]);
  return { lastPassLogged: found && found.jobId === jobId ? found.day : null, onPassesRead };
}
