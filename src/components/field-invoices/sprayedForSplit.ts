/**
 * What the source job's spray record holds, shown beside what is typed on Split Billing (Mason, 2026-12-25: "Warn them").
 * It only shows and warns: nothing here goes into the save.
 *
 * The record is the one Transfer to Invoice bills from (_job_sprayed_record_20270418), and its amounts are read, not worked out:
 * complete_job stored each line's sprayed quantity on it. Units convert as the split save converts them.
 */
import { supabase } from '../../lib/db';
import { exactDecimalSum, exactDecimalText, fieldAppPricedQuantity } from '../../lib/chemCalculator';
import { sameExactDecimal } from '../../lib/money';
import { PAGE_SIZE } from '../../lib/pagedRead';
import type { ProductForm } from '../../types';

interface SprayedLine { product_id: string | null; quantity: number | null; unit: string | null; customer_supplied?: boolean | null }
interface RecordRead {
  product_data: SprayedLine[] | null;
  application_record_fields: Array<{ field_id: string | null; acres: string }> | null;
}

export interface SprayedOnJob {
  /** Acres per field, every decimal. */
  fields: Map<string, string>;
  /** Null when the list of fields came back at the API's row limit: some may be missing. */
  total: string | null;
  products: SprayedLine[];
}

const plain = (text: string) => (text.includes('.') ? text.replace(/\.?0+$/, '') : text);
const total = (list: string[]) => {
  const sum = exactDecimalSum(list);
  return sum && plain(exactDecimalText(sum));
};
/**
 * The number in an amount box as plain decimal text, every digit kept; null when the box holds none. The one reading of these boxes:
 * the warning compares this text, and the save sends its number.
 */
export const typedAmount = (text: string): string | null =>
  // A number box takes 3e1. An exponent of four digits is no amount, and would be very long to write out.
  (text.trim() === '' || /e[+-]?0*[1-9]\d{3}/i.test(text) ? null : total([text]));
export const typedNumber = (text: string): number => Number(typedAmount(text) ?? NaN);
export const acresText = (amount: string) => `${amount} ${amount === '1' ? 'acre' : 'acres'}`;

/** Null when the job has no record that kept its acres. Field work keeps them on a record per pass. */
export async function readSprayedOnJob(jobId: string): Promise<SprayedOnJob | null> {
  const { data, error } = await supabase
    .from('application_records')
    .select('product_data, application_record_fields(field_id, acres::text)')
    .eq('source_type', 'job')
    .eq('source_id', jobId)
    .is('job_applied_record_id', null)
    .not('sprayed_revision', 'is', null)
    .order('created_at')
    .order('id')
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  const record = data as unknown as RecordRead | null;
  if (!record) return null;
  const rows = record.application_record_fields ?? [];
  const fields = new Map<string, string>();
  for (const r of rows) if (r.field_id) fields.set(r.field_id, plain(r.acres));
  return { fields, total: rows.length >= PAGE_SIZE ? null : total(rows.map((r) => r.acres)), products: Array.isArray(record.product_data) ? record.product_data : [] };
}

/** The save refuses a field recorded at 0 acres (20270505100000). */
export const recordedAtZero = (job: SprayedOnJob | null, fieldId: string) => Number(job?.fields.get(fieldId) ?? NaN) === 0;

/** Part of the product was ours, also when its amounts can't be added up. Ours is the part that is billed. */
export const oursOnJob = (job: SprayedOnJob | null, productId: string) =>
  (job?.products ?? []).some((l) => l.product_id === productId && !l.customer_supplied && Number(l.quantity) !== 0);
/** The customer supplied some of the product for the job. */
export const theirsOnJob = (job: SprayedOnJob | null, productId: string) =>
  (job?.products ?? []).some((l) => productId && l.product_id === productId && !!l.customer_supplied);

/**
 * The amount of a product sprayed on the job, in `unit` when the job's unit converts to it, else in the job's own unit, which is
 * not compared. The grower's own product is left out, as it is not billed; `growers` reads that part instead. Null when the job has none.
 */
export function sprayedAmount(job: SprayedOnJob | null, productId: string, form: ProductForm | null, unit: string, growers = false) {
  const lines = (job?.products ?? []).filter((l) => productId && l.product_id === productId && !!l.customer_supplied === growers && l.quantity != null);
  const add = (to: string | null) => {
    const amounts = lines.map((l) => fieldAppPricedQuantity(Number(l.quantity), l.unit, to, form));
    // 15 digits: drops the noise a ton conversion leaves in the last one.
    return amounts.some((a) => a == null) ? null : total(amounts.map((a) => String(Number((a as number).toPrecision(15)))));
  };
  if (lines.length === 0) return null;
  const converted = unit.trim() ? add(unit) : null;
  if (converted != null) return { amount: converted, unit: unit.trim(), comparable: true };
  const own = add(lines[0].unit);
  return own == null ? null : { amount: own, unit: lines[0].unit ?? '', comparable: false };
}

export interface TypedAmounts {
  fields: Array<{ field_id: string; name: string; applied_acres: string }>;
  services: Array<{ name: string; acres: string }>;
  products: Array<{ id: string; name: string; form: ProductForm | null; quantity: string; unit: string }>;
}

/** Each typed number that is not exactly the recorded one, in words. A blank box is not a number to compare. */
export function sprayedDifferences(job: SprayedOnJob | null, typed: TypedAmounts): string[] {
  if (!job) return [];
  const typedOther = (text: string, recorded: string | null | undefined) => {
    const amount = typedAmount(text);
    return amount != null && recorded != null && !sameExactDecimal(amount, recorded) ? amount : null;
  };
  const said: string[] = [];
  if (job.total == null) said.push("The job's spray record has 1,000 or more fields, so the sprayed acres of some of them may not be compared here.");
  for (const f of typed.fields) {
    const recorded = job.fields.get(f.field_id);
    const other = typedOther(f.applied_acres, recorded);
    const zero = recordedAtZero(job, f.field_id); // said whatever is typed, because the save refuses it
    if (other != null || zero) said.push(`${f.name}: ${other != null ? `${acresText(other)} typed, ` : ''}${recorded} sprayed.${zero ? ' Remove this field; it is not billed.' : ''}`);
  }
  for (const s of typed.services) {
    const other = typedOther(s.acres, job.total);
    if (other != null) said.push(`${s.name}: ${acresText(other)} typed, ${job.total} sprayed.`);
  }
  for (const p of typed.products) {
    const sprayed = sprayedAmount(job, p.id, p.form, p.unit);
    const other = sprayed?.comparable ? typedOther(p.quantity, sprayed.amount) : null;
    if (sprayed && other != null) said.push(`${p.name}: ${other} ${sprayed.unit} typed, ${sprayed.amount} ${sprayed.unit} sprayed.`);
  }
  return said;
}
