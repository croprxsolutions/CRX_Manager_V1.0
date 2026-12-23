import { supabaseUntyped } from './db';
import { loadFieldVendorNames } from './jobSourcedFrom';
import { fetchAllRows, fetchAllRowsForIds } from './pagedRead';
import { seasonEndDate, seasonStartDate } from '../utils/season';
import type { SeasonAcresRow } from './fieldSeasonReportsApi';

// Two gaps in get_field_season_acres_report (20270423140000), covered here until the function itself is fixed (issue 3231):
// it counts crew entries only, so acres saved by Complete Job alone are missing, and it lists a field the crew added under
// the job's customer, not whoever pays for that field. Admins and sales reps may read every table used here.

/** A field of a finished job with more acres on the Complete Job record than crews logged. Its payer is on the job. */
export interface UncountedField extends Pick<SeasonAcresRow, 'job_number' | 'field_name'
  | 'application_service_id' | 'application_service_name' | 'outside_vendor_id' | 'outside_vendor_name'> {
  /** The acres the report leaves out. */
  acres: number;
  /** The job also has crew acres with no field named, which may be these. */
  maybeCounted: boolean;
}

interface FinishedJob {
  id: string;
  job_number: string;
  application_service_id: string | null;
  application_service_vendor_id: string | null;
  application_services: { name: string } | null;
}
interface CompletionRecord {
  id: string;
  source_id: string;
  total_acres: number | null;
  field_id: string | null;
  fields: { field_name: string } | null;
  application_record_fields: { field_id: string | null; acres: number | null; fields: { field_name: string } | null }[];
}

function allOf<T>({ data, error }: { data: unknown[] | null; error: { message: string } | null }): T[] {
  if (error) throw error;
  return (data ?? []) as T[];
}

/** Acres are kept to a millionth, so sums and differences drop the floating-point tail. */
const exact = (acres: number) => Math.round(acres * 1_000_000) / 1_000_000;

/** Shown in place of a grower: an added field's split is not on the job, so this page does not name who pays. */
export const CHECK_PAYER = 'Crew-added field: check who pays';

/** Takes a grower's name off every field the crew added, so its acres count for the service but for no grower. */
export async function markAddedFields(rows: SeasonAcresRow[]): Promise<SeasonAcresRow[]> {
  const ids = rows.flatMap((row) => row.record_field_id ?? []);
  const added = new Map(allOf<{ id: string; extra_field: boolean }>(await fetchAllRowsForIds(ids, (chunk, from, to) => supabaseUntyped
    .from('job_applied_record_fields')
    .select('id, extra_field', { count: 'exact' })
    .in('id', chunk)
    .order('id')
    .range(from, to))).map((field) => [field.id, field.extra_field]));
  // An added field later put on the job with a split comes as one row per share; with no grower named it is one line again.
  const lines = new Map<string, SeasonAcresRow>();
  rows.forEach((row, i) => {
    const isAdded = row.record_field_id !== null && added.get(row.record_field_id);
    // Saving a corrected pass replaces its field rows, so a row that is gone means the report itself is already old.
    if (isAdded === undefined) throw new Error('A pass was changed while the report was loading');
    const key = isAdded ? `added ${row.record_field_id}` : `row ${i}`;
    const line = lines.get(key);
    if (line) lines.set(key, { ...line, acres: exact(line.acres + row.acres) });
    else lines.set(key, isAdded ? { ...row, grower_id: 'check-payer', grower_name: CHECK_PAYER } : row);
  });
  return [...lines.values()];
}

/** Acres per field; an older record with no field lines has its one field, if any, on the record itself. */
function recordFields(record: CompletionRecord) {
  if (record.application_record_fields.length === 0) {
    return [{ field_id: record.field_id, field_name: record.fields?.field_name ?? null, acres: record.total_acres ?? 0 }];
  }
  const fields = new Map<string | null, { field_id: string | null; field_name: string | null; acres: number }>();
  for (const line of record.application_record_fields) {
    const acres = (fields.get(line.field_id)?.acres ?? 0) + (line.acres ?? 0);
    fields.set(line.field_id, { field_id: line.field_id, field_name: line.fields?.field_name ?? null, acres });
  }
  return [...fields.values()];
}

interface FinishedWork {
  jobs: FinishedJob[];
  records: CompletionRecord[];
}

/** The season's finished jobs and their Complete Job records. Read before the report, so a crew entry saved in between is counted, never listed as missing. */
export async function loadFinishedWork(season: number): Promise<FinishedWork> {
  // The report's own season rule: a job with no saved season counts in the season of its date.
  const inSeason = `season.eq.${season},and(season.is.null,job_date.gte.${seasonStartDate(season)},job_date.lte.${seasonEndDate(season)})`;
  const jobs = allOf<FinishedJob>(await fetchAllRows((from, to) => supabaseUntyped
    .from('jobs')
    .select('id, job_number, application_service_id, application_service_vendor_id, application_services(name)', { count: 'exact' })
    .is('deleted_at', null)
    .in('status', ['completed', 'invoiced'])
    .or(inSeason)
    .order('job_number')
    .order('id')
    .range(from, to)));
  // A record with no job_applied_record_id came from Complete Job, not from a crew entry.
  const records = allOf<CompletionRecord>(await fetchAllRowsForIds(jobs.map((job) => job.id), (ids, from, to) => supabaseUntyped
    .from('application_records')
    .select('id, source_id, total_acres, field_id, fields!application_records_field_id_fkey(field_name), application_record_fields(field_id, acres, fields(field_name))', { count: 'exact' })
    .eq('source_type', 'job')
    .is('job_applied_record_id', null)
    .in('source_id', ids)
    .order('created_at')
    .order('id')
    .range(from, to)));
  return { jobs, records };
}

/** Fields of the season's finished jobs whose acres are missing from the report's rows, in full or in part. */
export async function findUncountedFields({ jobs, records }: FinishedWork, rows: SeasonAcresRow[]): Promise<UncountedField[]> {
  // Field by field: a second pass on one field must not hide a field nobody logged.
  const fieldKey = (jobId: string, fieldId: string | null) => `${jobId}|${fieldId ?? 'none'}`;
  const counted = new Map<string, number>();
  for (const row of rows) {
    const key = fieldKey(row.job_id, row.field_id);
    counted.set(key, (counted.get(key) ?? 0) + row.acres);
  }
  // A job's oldest record wins, as the spray record screens read it.
  const recordOf = new Map([...records].reverse().map((record) => [record.source_id, record]));
  const missing = jobs.flatMap((job) => {
    const record = recordOf.get(job.id);
    return (record ? recordFields(record) : [])
      .map((field) => ({
        job, field_name: field.field_name,
        acres: exact(field.acres - (counted.get(fieldKey(job.id, field.field_id)) ?? 0)),
        maybeCounted: field.field_id !== null && counted.has(fieldKey(job.id, null)),
      }))
      .filter((field) => field.acres >= 0.005); // less than the report can show
  });
  // Not read from vendors: a sales rep cannot read an archived company there.
  const vendors = await loadFieldVendorNames(missing.map(({ job }) => job.application_service_vendor_id));
  if (!vendors.available) throw new Error('The outside applicator names could not be read');
  return missing.map(({ job, field_name, acres, maybeCounted }) => ({
    job_number: job.job_number, field_name, acres, maybeCounted,
    application_service_id: job.application_service_id, application_service_name: job.application_services?.name ?? null,
    outside_vendor_id: job.application_service_vendor_id,
    outside_vendor_name: vendors.vendors.find((v) => v.id === job.application_service_vendor_id)?.name ?? null,
  }));
}
