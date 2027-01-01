// Tank-stock jobs (jobs.stock_path 'batch'): stock leaves when a tank is mixed, spraying is recorded as work entries on
// /applicator-phone, and the office closes the job on its page. Complete Job and Split Billing refuse them.
import { assertRpcResult, supabase, supabaseUntyped } from './db';
import { TANK_JOB_COMPLETION_TEXT } from './errorSanitizer';
import { loadCrewJobStockPath, loadNewJobStockPath } from './jobSourcedFrom';
import type { UserRole } from '../types';

/** Every open tank-stock job. get_mixable_jobs answers admins, reps with the Jobs page and any active applicator. */
export async function readOpenTankJobIds(): Promise<Set<string>> {
  const { data, error } = await supabaseUntyped.rpc('get_mixable_jobs');
  if (error) throw error;
  return new Set(assertRpcResult<{ job_id: string }[]>(data, 'get_mixable_jobs').map((job) => job.job_id));
}

/** Is there tank work: field stock is on for new jobs, or a tank-stock job is open. Crew cannot read the switch, only the jobs. */
export async function readTankWorkOpen(role: UserRole): Promise<boolean> {
  if (role === 'applicator') return (await readOpenTankJobIds()).size > 0;
  if (role !== 'admin' && role !== 'sales_rep') return false;
  const newJobs = await loadNewJobStockPath();
  if (newJobs.path === 'batch') return true;
  const { data, error } = await supabase.from('jobs').select('id')
    .eq('stock_path', 'batch').in('status', ['scheduled', 'in_progress']).is('deleted_at', null).limit(1);
  if (error) throw error;
  if (data.length > 0) return true;
  // "No" needs both answers: the caller keeps the last one when a read failed.
  if (!newJobs.available) throw new Error('The stock setting for new jobs could not be read');
  return false;
}

const SPLIT_JOB_COMPLETION_TEXT = 'This job is split with another applicator or crew — the office will complete and close it.';
const UNKNOWN_COMPLETION_TEXT = 'You cannot complete this job here. It is split with another crew, or its spraying is recorded in My Field Work. The office will close it.';

/**
 * Why Complete Job was refused, from the sanitizeError text. The database gives crew the same "Not authorized" for a tank-stock job as for a job split
 * with another crew (it does not say which), so the job's stock path is read to name the true one.
 */
export async function completionRefusal(text: string, jobId: string): Promise<{ text: string; tankJob: boolean }> {
  if (text.startsWith(TANK_JOB_COMPLETION_TEXT)) return { text, tankJob: true };
  if (!text.includes('Not authorized to complete this job')) return { text, tankJob: false };
  const { path } = await loadCrewJobStockPath(jobId);
  if (path === 'batch') return { text: TANK_JOB_COMPLETION_TEXT, tankJob: true };
  return { text: path === 'at_completion' ? SPLIT_JOB_COMPLETION_TEXT : UNKNOWN_COMPLETION_TEXT, tankJob: false };
}
