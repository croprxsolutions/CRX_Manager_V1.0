// Which fields a spray record covers, and whose they are. Shown only.
import { supabase } from './db';
import { fetchAllRowsForIds, pageWithList } from './pagedRead';

/** A field with its owner; crew read the owner's name through customers_crew, for the farms it gives them. */
const FIELD = 'field:fields(field_name, customer_id, customer:customers_crew(farm_name))';
/** What an application_records read asks for to use the functions below. */
export const RECORD_FIELDS_SELECT = `${FIELD}, application_record_fields(id, sort_order, acres, ${FIELD})` as const;

interface OwnedField { field_name?: string | null; customer_id?: string | null; customer?: { farm_name?: string | null } | null }
export interface RecordWithFields {
  field?: OwnedField | null;
  application_record_fields?: Array<{ id: string; sort_order: number | null; acres?: number | string | null; field?: OwnedField | null }> | null;
}

export type RecordField = OwnedField & { acres?: number | string | null };

/**
 * Every field a record lists, in its saved order, with its acres. A record without a list has only its own field_id. A field this
 * person may not read is empty.
 */
export function recordFields(record: RecordWithFields): RecordField[] {
  const lines = [...(record.application_record_fields ?? [])].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.id.localeCompare(b.id));
  return lines.length > 0 ? lines.map((line) => ({ ...line.field, acres: line.acres })) : [{ ...record.field }];
}

/** Filed at 0 acres: not sprayed, or its acres were left blank. Nothing on the record tells which. */
const isZero = (field: RecordField) => field.acres != null && Number(field.acres) === 0;

/** The fields by name. Beside others, one filed at 0 acres says so, as in the Application Logbooks. */
export function recordFieldNames(fields: RecordField[]): string {
  return fields.filter((field) => field.field_name).map((field) => `${field.field_name}${fields.length > 1 && isZero(field) ? ' (0 ac)' : ''}`).join(', ');
}

/**
 * The farms a record concerns: its customer first, then each other farm that owns one of its fields. `markZero` (Lot Trace, where no
 * acres stand beside the fields) says "(0 ac)" after a farm whose every field here was filed at 0 acres while another has more. A farm
 * this person may not read is "another farm".
 */
export function recordFarms(customer: { id: string | null | undefined; name: string }, fields: RecordField[], markZero = false): { ids: string[]; names: string } {
  const mark = markZero && fields.some((field) => Number(field.acres) > 0);
  const ids = [...new Set([customer.id, ...fields.map((field) => field.customer_id)].filter((id) => id != null))];
  const named = (name: string, id: string | null | undefined) => {
    const own = fields.filter((field) => id != null && field.customer_id === id);
    return `${name}${mark && own.length > 0 && own.every(isZero) ? ' (0 ac)' : ''}`;
  };
  const others = ids.filter((id) => id !== customer.id)
    .map((id) => named(fields.find((field) => field.customer_id === id)?.customer?.farm_name || 'another farm', id));
  return { ids, names: [named(customer.name, customer.id), ...others].join(', ') };
}

/**
 * How a record reads in a file made for one farm (Mason, 2027-01-01): no other farm's name and, when others own some of its fields, only
 * this farm's fields and acres. Acres are blank when one of its fields has none on file. A record whose customer is this farm but whose
 * fields it does not own (any longer) is shown whole, as in the By Customer logbook.
 */
export function recordForFarm<T extends number | null | undefined>(
  record: { fields: RecordField[]; total_acres: T }, farm: { id: string; name: string },
): { customer_name: string; field_name: string; total_acres: T | number | null } {
  const own = record.fields.filter((field) => field.customer_id === farm.id);
  const isPart = own.length > 0 && own.length < record.fields.length;
  const acres = own.some((field) => field.acres == null) ? null
    : Math.round(own.reduce((sum, field) => sum + Number(field.acres), 0) * 10000) / 10000;
  return {
    customer_name: farm.name,
    field_name: recordFieldNames(isPart ? own : record.fields) || '-',
    total_acres: isPart ? acres : record.total_acres,
  };
}

/**
 * Which of these jobs have a field of this farm. A job closed pass by pass files one record for each field, all under the job's
 * customer. On such a job a record of a field the farm does not own is the neighbor's. Throws when that cannot be told:
 * the row rules leave out what this person may not read (crew, once the job's time is over) without an error.
 */
export async function jobsWithFieldOf(farmId: string, jobIds: string[]): Promise<Set<string>> {
  const { data, error } = await fetchAllRowsForIds([...new Set(jobIds)], (ids, from, to) => pageWithList(supabase
    .from('job_fields').select('id, job_id, field:fields(customer_id)', { count: 'exact' }).in('job_id', ids).order('id').range(from, to)));
  if (error) throw error;
  const rows = (data ?? []) as unknown as Array<{ job_id: string; field: { customer_id: string } | null }>;
  // A field the crew added while spraying is not on the job, only on its filed pass.
  const { data: filed, error: filedError } = await fetchAllRowsForIds([...new Set(jobIds)], (ids, from, to) => pageWithList(supabase
    .from('application_records').select('id, source_id, application_record_fields(field:fields(customer_id))', { count: 'exact' })
    .eq('source_type', 'job').in('source_id', ids).order('id').range(from, to)));
  if (filedError) throw filedError;
  const passes = (filed ?? []) as unknown as Array<{ source_id: string; application_record_fields: Array<{ field: { customer_id: string } | null }> | null }>;
  const withOwn = new Set([
    ...rows.filter((row) => row.field?.customer_id === farmId).map((row) => row.job_id),
    ...passes.filter((pass) => pass.application_record_fields?.some(({ field }) => field?.customer_id === farmId)).map((pass) => pass.source_id),
  ]);
  for (const jobId of jobIds) {
    const owners = rows.filter((row) => row.job_id === jobId).map((row) => row.field?.customer_id);
    if (!withOwn.has(jobId) && (owners.length === 0 || owners.includes(undefined))) throw new Error('The fields of a job could not be read');
  }
  return withOwn;
}

/** The fields of these records with their acres and owners, by record id. Throws when they could not be read. */
export async function readRecordFields(recordIds: string[]): Promise<Map<string, RecordField[]>> {
  const { data, error } = await fetchAllRowsForIds(recordIds, (ids, from, to) => pageWithList(supabase
    .from('application_records').select(`id, ${RECORD_FIELDS_SELECT}`, { count: 'exact' }).in('id', ids).order('id').range(from, to)));
  if (error) throw error;
  return new Map(((data ?? []) as unknown as Array<RecordWithFields & { id: string }>).map((record) => [record.id, recordFields(record)]));
}
