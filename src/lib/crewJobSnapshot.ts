import { supabase } from './db';

const MAX_TRIES = 3;

async function readStamps(jobIds: string[]): Promise<string> {
  const { data, error } = await supabase.from('jobs_crew').select('id, updated_at').in('id', jobIds);
  if (error) throw error;
  return (data ?? []).map((row) => `${row.id}:${row.updated_at}`).sort().join('|');
}

/**
 * Crew read path: a job comes from `jobs_crew` and its chemicals from `job_chemicals_crew`, two requests that cannot
 * share one snapshot. `read` runs the two requests. Every office save writes the job row (its updated_at moves),
 * so if any job's updated_at differs before and after, an office save landed mid-read and the pair may mix old
 * acres with new chemicals: read again. After three tries it throws, so a sheet is never built from a mixed read.
 * shortcut: a writer that changes only chemicals without touching the job row would go unseen; none exists today (save_job is the writer).
 */
export async function readCrewJobsUnchanged<T>(jobIds: string[], read: () => Promise<T>): Promise<T> {
  if (jobIds.length === 0) return read();
  for (let tries = 1; ; tries++) {
    const before = await readStamps(jobIds);
    const result = await read();
    if (before === await readStamps(jobIds)) return result;
    if (tries >= MAX_TRIES) throw new Error('This job changed while it was loading. Try again.');
  }
}
