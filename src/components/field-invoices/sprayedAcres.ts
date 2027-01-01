// The acres each finished job sprayed, for the unbilled list. Shown only: nothing here goes into a bill.
import { supabase } from '../../lib/db';
import { fetchAllRowsForIds, PAGE_SIZE, pageWithList } from '../../lib/pagedRead';
import { Sentry } from '../../lib/sentry';
import { toSentryError } from '../../lib/sentryError';

interface SprayRecord {
  id: string;
  source_id: string;
  job_applied_record_id: string | null;
  sprayed_revision: number | null;
  being_corrected: boolean;
  application_record_fields: Array<{ acres: number | string }> | null;
}

/** Null when the record holds no acres by field, or so many fields that some may be missing from the answer. */
function recordAcres({ application_record_fields: fields }: SprayRecord): number | null {
  if (!fields || fields.length === 0 || fields.length >= PAGE_SIZE) return null;
  return fields.reduce((sum, field) => sum + Number(field.acres), 0);
}

/**
 * Acres by job id. A tank-stock job files one record per pass, so its passes are added up. Any other job has one: the first that kept
 * its sprayed acres, which is the one its invoice bills from (_job_sprayed_record_20270418). A job is left out when its records do not
 * say, or while they are being corrected. A failed read leaves every job out and is reported; the list works without it.
 */
export async function readSprayedAcres(jobs: Array<{ id: string; tankStock: boolean }>): Promise<Map<string, number> | 'failed'> {
  const acres = new Map<string, number>();
  if (jobs.length === 0) return acres;
  try {
    const { data, error } = await fetchAllRowsForIds(jobs.map((job) => job.id), (ids, from, to) => pageWithList(supabase
      .from('application_records')
      .select('id, source_id, job_applied_record_id, sprayed_revision, being_corrected, application_record_fields(acres)', { count: 'exact' })
      .eq('source_type', 'job')
      .in('source_id', ids)
      .order('created_at')
      .order('id')
      .range(from, to)));
    if (error) throw error;
    const byJob = new Map<string, SprayRecord[]>();
    for (const record of (data ?? []) as unknown as SprayRecord[]) {
      const known = byJob.get(record.source_id);
      if (known) known.push(record);
      else byJob.set(record.source_id, [record]);
    }
    for (const { id, tankStock } of jobs) {
      const all = byJob.get(id) ?? [];
      if (all.some((record) => record.being_corrected)) continue;
      const counted = tankStock
        ? all.filter((record) => record.job_applied_record_id !== null)
        : all.filter((record) => record.job_applied_record_id === null && record.sprayed_revision !== null).slice(0, 1);
      const amounts = counted.map(recordAcres);
      if (amounts.length === 0 || amounts.some((amount) => amount === null || !Number.isFinite(amount))) continue;
      // Acres are read to a millionth everywhere; this also drops what adding decimals leaves behind.
      acres.set(id, Number(amounts.reduce<number>((sum, amount) => sum + (amount as number), 0).toFixed(6)));
    }
  } catch (error) {
    Sentry.captureException(toSentryError(error), { tags: { source: 'fetch', page: 'unbilled-applications' }, extra: { context: 'sprayed acres' } });
    return 'failed';
  }
  return acres;
}
