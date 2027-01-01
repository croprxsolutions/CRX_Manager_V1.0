// Tank-stock jobs (jobs.stock_path 'batch'): stock leaves when a tank is mixed, spraying is recorded as work entries on
// /applicator-phone, and the office closes the job on its page. Complete Job and Split Billing refuse them.
import { assertRpcResult, supabase, supabaseUntyped } from './db';
import { TANK_JOB_COMPLETION_TEXT } from './errorSanitizer';
import { loadCrewJobStockPath, loadNewJobStockPath } from './jobSourcedFrom';
import { fetchAllRowsForIds } from './pagedRead';
import type { UserRole } from '../types';

/** The Mixer's list: every open tank-stock job, with its tanks. Only for an applicator who may open the Mixer. */
async function readMixerJobIds(): Promise<Set<string>> {
  const { data, error } = await supabaseUntyped.rpc('get_mixable_jobs');
  if (error) throw error;
  return new Set(assertRpcResult<{ job_id: string }[]>(data, 'get_mixable_jobs').map((job) => job.job_id));
}

/**
 * Which of these open jobs are tank-stock jobs. The Mixer's list is never read for this, as it holds every job's tanks: the office reads the
 * jobs' own setting, and an applicator, who may not, is asked about job by job.
 */
export async function readOpenTankJobIds(role: UserRole | null, jobIds: string[]): Promise<Set<string>> {
  const ids = [...new Set(jobIds)];
  if (role !== 'applicator') {
    const { data, error } = await fetchAllRowsForIds(ids, (idChunk, from, to) => supabase.from('jobs')
      .select('id', { count: 'exact' }).in('id', idChunk).eq('stock_path', 'batch').order('id').range(from, to));
    if (error) throw error;
    return new Set((data ?? []).map((job) => job.id));
  }
  const answers = await Promise.all(ids.map((id) => loadCrewJobStockPath(id)));
  if (answers.some((answer) => !answer.available)) throw new Error('Whether these jobs take stock from a tank could not be read');
  return new Set(ids.filter((_, n) => answers[n].path === 'batch'));
}

/** The open jobs an applicator was given or sent to. */
async function readOwnOpenJobIds(): Promise<string[]> {
  const { data, error } = await supabaseUntyped.from('jobs_crew').select('id').in('status', ['scheduled', 'in_progress']).order('id').limit(200);
  if (error) throw error;
  return (data as { id: string }[]).map((job) => job.id);
}

/**
 * Is there tank work: field stock is on for new jobs, or a tank-stock job is open. Crew cannot read the switch, only the jobs: every
 * open one when they may open the Mixer, as any of them may mix for it, else their own.
 */
export async function readTankWorkOpen(role: UserRole, mayMix: boolean): Promise<boolean> {
  if (role === 'applicator') return (mayMix ? await readMixerJobIds() : await readOpenTankJobIds(role, await readOwnOpenJobIds())).size > 0;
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
