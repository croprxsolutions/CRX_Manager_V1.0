// Read-only details the office needs to tell look-alike passes and fields apart (Sol round 1 on the office close screen):
// which tank each pass sprayed and what was in it, and farm / FSA numbers for fields that share a name. The office may
// read these tables directly (field_loads*_office_select, 20270413210000); nothing here writes.
import { supabaseUntyped } from '../../lib/db';
import type { FieldJobWork } from './fieldWorkReviewModel';

export interface TankInfo { loadId: string; confirmedAt: string; gallons: number; mixedBy: string; contents: string }
export interface FieldWorkDetails {
  tanks: Map<string, TankInfo>;
  /** The job has at least one confirmed tank; the database refuses End unsprayed without one. */
  jobHasLoad: boolean;
  /** Field id → "Farm · FSA farm/tract/field · County", for telling same-named fields apart. */
  fieldTags: Map<string, string>;
  /** Pass record id → gallons per acre; two look-alike passes can differ only in the rate that sets the filed dose. */
  rates: Map<string, number | null>;
}

const unique = (values: string[]) => [...new Set(values)];
/** The API returns at most this many rows per read (Supabase default max-rows). */
const TANK_INPUT_READ_CAP = 1000;
const amount = (value: number) => Number(value).toLocaleString('en-US', { maximumFractionDigits: 3 });

interface FieldTagRow {
  id: string; county: string | null; fsa_farm_number: string | null; fsa_tract_number: string | null; fsa_field_number: string | null;
  customer: { farm_name: string | null } | { farm_name: string | null }[] | null;
}

function fieldTag(row: FieldTagRow): string {
  const customer = Array.isArray(row.customer) ? row.customer[0] : row.customer;
  const fsa = [row.fsa_farm_number && `farm ${row.fsa_farm_number}`, row.fsa_tract_number && `tract ${row.fsa_tract_number}`,
    row.fsa_field_number && `field ${row.fsa_field_number}`].filter(Boolean).join(', ');
  return [customer?.farm_name, fsa && `FSA ${fsa}`, row.county && `${row.county} County`].filter(Boolean).join(' · ');
}

export async function readFieldTags(ids: string[]): Promise<Map<string, string>> {
  const tags = new Map<string, string>();
  const wanted = unique(ids.filter(Boolean));
  if (wanted.length === 0) return tags;
  const { data, error } = await supabaseUntyped.from('fields')
    .select('id, county, fsa_farm_number, fsa_tract_number, fsa_field_number, customer:customers(farm_name)').in('id', wanted);
  if (error) throw error;
  for (const row of (data ?? []) as FieldTagRow[]) tags.set(row.id, fieldTag(row));
  return tags;
}

/**
 * Labels for items that may share a name: a name used once stays as is; a repeated name gets its tag; if the tags
 * still match (or one is missing), the label is null so the caller refuses to offer an ambiguous choice.
 */
export function distinctLabels(items: { id: string; name: string }[], tags: Map<string, string>): Map<string, string | null> {
  const count = (key: (i: { id: string; name: string }) => string) => {
    const seen = new Map<string, number>();
    for (const item of items) seen.set(key(item), (seen.get(key(item)) ?? 0) + 1);
    return seen;
  };
  const byName = count((i) => i.name);
  const byTagged = count((i) => `${i.name}\u0000${tags.get(i.id) ?? ''}`);
  const labels = new Map<string, string | null>();
  for (const item of items) {
    const tag = tags.get(item.id);
    if ((byName.get(item.name) ?? 0) <= 1) labels.set(item.id, item.name);
    else if (tag && (byTagged.get(`${item.name}\u0000${tag}`) ?? 0) <= 1) labels.set(item.id, `${item.name} (${tag})`);
    else labels.set(item.id, null);
  }
  return labels;
}

/** Pass record id → gallons per acre (null when none was recorded). A pass missing from the map could not be read. */
async function readPassRates(recordIds: string[]): Promise<Map<string, number | null>> {
  const rates = new Map<string, number | null>();
  if (recordIds.length === 0) return rates;
  const records = await supabaseUntyped.from('job_applied_records').select('id, carrier_rate_gpa').in('id', recordIds);
  if (records.error) throw records.error;
  for (const r of (records.data ?? []) as { id: string; carrier_rate_gpa: number | null }[]) {
    rates.set(r.id, r.carrier_rate_gpa == null || Number(r.carrier_rate_gpa) <= 0 ? null : Number(r.carrier_rate_gpa));
  }
  return rates;
}

export async function readFieldWorkDetails(jobId: string, work: FieldJobWork): Promise<FieldWorkDetails> {
  const links = await supabaseUntyped.from('field_load_jobs').select('load_id').eq('job_id', jobId);
  if (links.error) throw links.error;
  const jobLoads = ((links.data ?? []) as { load_id: string }[]).map((row) => row.load_id);
  const ids = unique([...jobLoads, ...work.passes.flatMap((pass) => pass.segments.map((segment) => segment.load_id))]);
  // A tag read failure only leaves same-named fields untold (and unactionable); the tanks still show.
  const fieldTags = await readFieldTags([...work.fields.map((f) => f.field_id), ...work.passes.map((p) => p.field.field_id ?? '')])
    .catch(() => new Map<string, string>());
  const rates = await readPassRates(work.passes.map((p) => p.record_id));
  const tanks = new Map<string, TankInfo>();
  if (ids.length > 0) {
    const loads = await supabaseUntyped.from('field_loads')
      .select('id, confirmed_at, finished_gallons, mixed_by_name, current_revision_id, carried_in_gallons').in('id', ids);
    if (loads.error) throw loads.error;
    const loadRows = (loads.data ?? []) as { current_revision_id: string | null }[];
    const revisions = unique(loadRows.map((l) => l.current_revision_id ?? '').filter(Boolean));
    // Only the current revision of each tank, and refuse a read that may have hit the server's row cap: an incomplete
    // tank list must not look complete when the office decides between look-alike passes.
    const inputs = revisions.length === 0 ? { data: [], error: null } : await supabaseUntyped.from('field_load_inputs')
      .select('load_id, revision_id, product_name, input_amount, input_unit, is_carried_in').in('revision_id', revisions);
    if (inputs.error) throw inputs.error;
    if ((inputs.data ?? []).length >= TANK_INPUT_READ_CAP || loadRows.length >= TANK_INPUT_READ_CAP) {
      throw new Error('Too many tank lines to show at once.');
    }
    const inputRows = (inputs.data ?? []) as { load_id: string; revision_id: string; product_name: string; input_amount: number; input_unit: string; is_carried_in?: boolean }[];
    for (const load of (loads.data ?? []) as { id: string; confirmed_at: string; finished_gallons: number; mixed_by_name: string; current_revision_id: string | null; carried_in_gallons?: number }[]) {
      const contents = inputRows.filter((i) => i.load_id === load.id && i.revision_id === load.current_revision_id)
        .map((i) => `${i.product_name} ${amount(i.input_amount)} ${i.input_unit}${i.is_carried_in ? ' (carried in)' : ''}`).join(', ');
      // Mix carried from an earlier tank is part of what this tank sprayed; say so even when its products are not itemized.
      const carried = Number(load.carried_in_gallons ?? 0) > 0 ? `; includes ${amount(Number(load.carried_in_gallons))} gal carried in from an earlier tank` : '';
      tanks.set(load.id, { loadId: load.id, confirmedAt: load.confirmed_at, gallons: Number(load.finished_gallons), mixedBy: load.mixed_by_name, contents: `${contents || 'no products listed'}${carried}` });
    }
  }
  return { tanks, jobHasLoad: jobLoads.length > 0, fieldTags, rates };
}
