/**
 * chemicalSummaryReportFetch — fetch the per-job data for the cross-job Chemical
 * Summary Report (field-app parity #12) and split the selected jobs into INCLUDED
 * (successfully fetched) vs EXCLUDED (could not be fetched/resolved).
 *
 * The summary's whole value is a correct grand total, so this NEVER silently drops a
 * selected job. Each job is fetched through the SAME shared gatherer the per-job
 * Chemical Application Report (#11) uses — `fetchChemicalApplicationReportData` —
 * so a single selected job's figures match that job's own report exactly. A job that
 * throws (e.g. a billed customer or product label could not be resolved — the #11
 * compliance ABORT) or returns null (deleted) is recorded as EXCLUDED with a plain
 * reason, so the caller can list it on the report and in a toast. The grand total is
 * therefore never quietly wrong. For a finished batch, a payer verification gap is
 * shown beside the job and does not remove its filed quantities from the total.
 *
 * Only finished jobs (completed or invoiced) are summed: a job's application is filed when it
 * completes. Until then its saved quantities are the full plan, even when some acres are
 * already sprayed, so it is EXCLUDED with a reason and never reaches "Total Applied" or the
 * Printed stamp (#3501). Planned quantities have their own Projected Use Report (#13).
 *
 * Job numbers and statuses are read up front, in chunks and page by page so a large
 * selection is read in full. An excluded job then still shows a readable label, and if any
 * part of the statuses cannot be read nothing is summed. Statuses are read again after the
 * jobs, because a job reopened while a large selection loads is a plan again.
 *
 * N+1 is acceptable here (one fetch per user-selected job — a bounded set); we do NOT
 * over-engineer a batch query. We just never undercount.
 */
import { supabase } from './db';
import { fetchChemicalApplicationReportData } from './chemicalApplicationReportFetch';
import { sanitizeError } from './errorSanitizer';
import { fetchAllRowsForIds, pageWithList } from './pagedRead';
import type { ChemicalSummaryJobInput, ChemicalSummaryExcludedJob } from './chemicalSummaryReportData';

/** The fetch result: the jobs to sum + the jobs that must be shown as excluded. */
export interface ChemicalSummaryFetchResult {
  jobs: ChemicalSummaryJobInput[];
  excluded: ChemicalSummaryExcludedJob[];
}

/** Statuses whose quantities are a filed application rather than a plan. */
const APPLIED_STATUSES = new Set(['completed', 'invoiced']);
const isApplied = (scope: ScopeRow | undefined) => !!scope?.status && APPLIED_STATUSES.has(scope.status);

interface ScopeRow {
  id: string;
  job_number: string | null;
  status: string | null;
  applied_acres: number | string | null;
}

function notFiledReason({ status, applied_acres }: ScopeRow): string {
  if (status === 'cancelled') return 'Cancelled job, not counted as applied';
  // Acres sprayed so far reach applied_acres before the job is filed, so a started job is not "planned".
  if (status !== 'scheduled' || Number(applied_acres) > 0) {
    return 'Not finished, no filed application yet. Complete the job to count it here';
  }
  return 'Scheduled, not applied yet. Use the Projected Use Report for planned quantities';
}

/** Every selected job's number and status, by job id. Throws rather than return a partial list. */
async function readScopes(jobIds: string[]): Promise<Map<string, ScopeRow>> {
  const { data, error } = await fetchAllRowsForIds(jobIds, (idChunk, from, to) => pageWithList<ScopeRow>(supabase
    .from('jobs')
    .select('id, job_number, status, applied_acres', { count: 'exact' })
    .in('id', idChunk)
    .order('id')
    .range(from, to)));
  if (error) throw error;
  return new Map((data ?? []).map((row) => [row.id, row]));
}

/**
 * Fetch every selected job for the chemical summary. Returns the successfully-fetched
 * jobs AND the excluded jobs (with reasons). Order of `jobs` follows `jobIds`.
 *
 * A job is EXCLUDED (not silently dropped) when:
 *   • it is not completed or invoiced (no filed application yet), or
 *   • its fetch throws (RLS/compliance abort, network, label/customer unresolved), or
 *   • it returns null (job no longer exists), or
 *   • it has no chemicals to total (nothing to contribute — surfaced so the count is honest).
 */
export async function fetchChemicalSummaryData(jobIds: string[]): Promise<ChemicalSummaryFetchResult> {
  const uniqueIds = [...new Set(jobIds)];
  if (uniqueIds.length === 0) return { jobs: [], excluded: [] };

  let scopeById: Map<string, ScopeRow>;
  try {
    scopeById = await readScopes(uniqueIds);
  } catch (err) {
    const reason = sanitizeError(err);
    return { jobs: [], excluded: uniqueIds.map((id) => ({ job_id: id, job_number: null, reason })) };
  }

  const jobs: ChemicalSummaryJobInput[] = [];
  const excluded: ChemicalSummaryExcludedJob[] = [];

  for (const jobId of uniqueIds) {
    const scope = scopeById.get(jobId);
    if (!scope) {
      excluded.push({ job_id: jobId, job_number: null, reason: 'Job no longer exists' });
      continue;
    }
    const jobNumber = scope.job_number;
    if (!isApplied(scope)) {
      excluded.push({ job_id: jobId, job_number: jobNumber, reason: notFiledReason(scope) });
      continue;
    }
    try {
      const data = await fetchChemicalApplicationReportData(jobId, { keptEpa: 'filed-only', allowUnverifiedBatchPayers: true });
      if (!data) {
        excluded.push({ job_id: jobId, job_number: jobNumber, reason: 'Job no longer exists' });
        continue;
      }
      // A job with no chemicals contributes nothing to the totals — list it as excluded so
      // the included-jobs count honestly reflects what was summed (rather than padding the
      // count with a job that added zero product lines).
      if (data.products.length === 0) {
        excluded.push({ job_id: jobId, job_number: data.job_number ?? jobNumber, reason: 'No chemicals on this job' });
        continue;
      }
      jobs.push({ job_id: jobId, data });
    } catch (err) {
      excluded.push({ job_id: jobId, job_number: jobNumber, reason: sanitizeError(err) });
    }
  }

  const exclude = (job: ChemicalSummaryJobInput, reason: string) =>
    excluded.push({ job_id: job.job_id, job_number: scopeById.get(job.job_id)?.job_number ?? null, reason });
  try {
    const latest = await readScopes(jobs.map((job) => job.job_id));
    const stillApplied = jobs.filter((job) => isApplied(latest.get(job.job_id)));
    jobs.filter((job) => !isApplied(latest.get(job.job_id)))
      .forEach((job) => exclude(job, 'Status changed while the report was loading. Run the report again'));
    return { jobs: stillApplied, excluded };
  } catch (err) {
    const reason = sanitizeError(err);
    jobs.forEach((job) => exclude(job, reason));
    return { jobs: [], excluded };
  }
}
