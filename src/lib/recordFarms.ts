// Which fields a spray record covers, and whose they are. Shown only.
import { supabase } from './db';
import { fetchAllRowsForIds, pageWithList } from './pagedRead';

/** A field with its owner; crew read the owner's name through customers_crew, as every role may. */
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

/** The fields that got some of a lot, for a recall: one filed at 0 acres is left out, unless no field of the record has more. */
export function sprayedFields(fields: RecordField[]): RecordField[] {
  return fields.some((field) => Number(field.acres) > 0) ? fields.filter((field) => !isZero(field)) : fields;
}

/** The farms a record concerns: its customer first, then each other farm that owns one of its fields. */
export function recordFarms(customer: { id: string | null | undefined; name: string }, fields: OwnedField[]): { ids: string[]; names: string } {
  const farms = new Map<string, string | null>(customer.id ? [[customer.id, null]] : []);
  for (const field of fields) {
    if (field.customer_id && !farms.has(field.customer_id)) farms.set(field.customer_id, field.customer?.farm_name || null);
  }
  return { ids: [...farms.keys()], names: [customer.name, ...[...farms.values()].filter((name) => name !== null)].join(', ') };
}

/** The sprayed fields of these records with their owners, by record id. Throws when they could not be read. */
export async function readRecordFields(recordIds: string[]): Promise<Map<string, OwnedField[]>> {
  const { data, error } = await fetchAllRowsForIds(recordIds, (ids, from, to) => pageWithList(supabase
    .from('application_records').select(`id, ${RECORD_FIELDS_SELECT}`, { count: 'exact' }).in('id', ids).order('id').range(from, to)));
  if (error) throw error;
  return new Map(((data ?? []) as unknown as Array<RecordWithFields & { id: string }>).map((record) => [record.id, sprayedFields(recordFields(record))]));
}
