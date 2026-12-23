import { supabaseUntyped } from './db';
import { fetchAllRows, fetchAllRowsForIds } from './pagedRead';
import { seasonEndDate, seasonStartDate } from '../utils/season';
import type { SeasonAcresRow } from './fieldSeasonReportsApi';

// Two gaps in get_field_season_acres_report (20270423140000), covered here until the function itself is fixed (issue 3231):
// it counts crew entries only, so acres saved by Complete Job alone are missing, and it lists a field the crew added under
// the job's customer instead of the payer saved with it. Admins and sales reps may read every table used here.

type ServiceFields = 'application_service_id' | 'application_service_name' | 'outside_vendor_id' | 'outside_vendor_name';

/** A finished job with more acres on its Complete Job record than the report counts. */
export interface UncountedJob extends Pick<SeasonAcresRow, 'job_number' | 'grower_name' | ServiceFields> {
  /** The acres the report leaves out. */
  acres: number;
}

interface FinishedJob {
  id: string;
  job_number: string;
  application_service_id: string | null;
  application_service_vendor_id: string | null;
  customers: { farm_name: string } | null;
  application_services: { name: string } | null;
  vendors: { name: string } | null;
}
interface CompletionRecord {
  id: string;
  source_id: string;
  total_acres: number | null;
  application_record_fields: { acres: number | null }[];
}
interface AddedField {
  id: string;
  extra_added_under_customer_id: string;
  customers: { farm_name: string } | null;
}

function allOf<T>({ data, error }: { data: unknown[] | null; error: { message: string } | null }): T[] {
  if (error) throw error;
  return (data ?? []) as T[];
}

/** The row's grower, or the payer saved with a field the crew added. The spray record is filed under the same payer. */
export async function withSavedPayers(rows: SeasonAcresRow[]): Promise<SeasonAcresRow[]> {
  const added = new Map(allOf<AddedField>(await fetchAllRows((from, to) => supabaseUntyped
    .from('job_applied_record_fields')
    .select('id, extra_added_under_customer_id, customers(farm_name)', { count: 'exact' })
    .eq('extra_field', true)
    .not('extra_added_under_customer_id', 'is', null)
    .order('id')
    .range(from, to))).map((field) => [field.id, field]));
  return rows.map((row) => {
    const saved = row.record_field_id === null ? undefined : added.get(row.record_field_id);
    if (!saved || saved.extra_added_under_customer_id === row.grower_id) return row;
    if (!saved.customers) throw new Error('The payer saved with an added field could not be read');
    return { ...row, grower_id: saved.extra_added_under_customer_id, grower_name: saved.customers.farm_name };
  });
}

const recordAcres = (record: CompletionRecord) => (record.application_record_fields.length === 0
  ? record.total_acres ?? 0
  : record.application_record_fields.reduce((sum, field) => sum + (field.acres ?? 0), 0));

/** Finished jobs of the season whose acres are missing from the report's rows, in full or in part. */
export async function loadUncountedJobs(season: number, rows: SeasonAcresRow[]): Promise<UncountedJob[]> {
  // The report's own season rule: a job with no saved season counts in the season of its date.
  const inSeason = `season.eq.${season},and(season.is.null,job_date.gte.${seasonStartDate(season)},job_date.lte.${seasonEndDate(season)})`;
  const jobs = allOf<FinishedJob>(await fetchAllRows((from, to) => supabaseUntyped
    .from('jobs')
    .select('id, job_number, application_service_id, application_service_vendor_id, customers(farm_name), application_services(name), vendors(name)', { count: 'exact' })
    .is('deleted_at', null)
    .in('status', ['completed', 'invoiced'])
    .or(inSeason)
    .order('job_number')
    .order('id')
    .range(from, to)));
  // A record with no job_applied_record_id came from Complete Job, not from a crew entry.
  const records = allOf<CompletionRecord>(await fetchAllRowsForIds(jobs.map((job) => job.id), (ids, from, to) => supabaseUntyped
    .from('application_records')
    .select('id, source_id, total_acres, application_record_fields(acres)', { count: 'exact' })
    .eq('source_type', 'job')
    .is('job_applied_record_id', null)
    .in('source_id', ids)
    .order('id')
    .range(from, to)));

  const counted = new Map<string, number>();
  for (const row of rows) counted.set(row.job_id, (counted.get(row.job_id) ?? 0) + row.acres);
  const completed = new Map(records.map((record) => [record.source_id, recordAcres(record)]));
  return jobs.flatMap((job) => {
    const acres = (completed.get(job.id) ?? 0) - (counted.get(job.id) ?? 0);
    if (acres < 0.005) return []; // less than the report can show
    return [{
      job_number: job.job_number, acres,
      grower_name: job.customers?.farm_name ?? 'Customer name missing',
      application_service_id: job.application_service_id, application_service_name: job.application_services?.name ?? null,
      outside_vendor_id: job.application_service_vendor_id, outside_vendor_name: job.vendors?.name ?? null,
    }];
  });
}
