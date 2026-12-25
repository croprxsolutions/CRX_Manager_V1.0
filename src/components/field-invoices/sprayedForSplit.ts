/**
 * What the source job's spray record holds, shown beside what is typed on Split Billing (Mason, 2026-12-25: "Warn them").
 * It only shows and warns: nothing here goes into the save.
 *
 * The record is the one Transfer to Invoice bills from (_job_sprayed_record_20270418), and its amounts are read, not worked out:
 * complete_job stored each line's sprayed quantity on it. Units convert as the split save converts them.
 */
import { supabase } from '../../lib/db';
import { fieldAppPricedQuantity, sumAcresExact } from '../../lib/chemCalculator';
import { sameExactDecimal } from '../../lib/money';
import type { ProductForm } from '../../types';

interface SprayedLine { product_id: string | null; quantity: number | null; unit: string | null; customer_supplied?: boolean | null }
interface RecordRead {
  product_data: SprayedLine[] | null;
  application_record_fields: Array<{ field_id: string | null; acres: string }> | null;
}

export interface SprayedOnJob {
  /** Acres per field, every decimal. */
  fields: Map<string, string>;
  total: string;
  products: SprayedLine[];
}

const plain = (text: string) => (text.includes('.') ? text.replace(/\.?0+$/, '') : text);
const total = (list: string[]) => plain(sumAcresExact(list.map((acres_to_treat) => ({ acres_to_treat }))) ?? '');
export const acresText = (amount: string) => `${amount} ${amount === '1' ? 'acre' : 'acres'}`;

/** Null when the job has no record that kept its acres. Field work keeps them on a record per pass. */
export async function readSprayedOnJob(jobId: string, signal: AbortSignal): Promise<SprayedOnJob | null> {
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
    .abortSignal(signal)
    .maybeSingle();
  if (error) throw error;
  const record = data as unknown as RecordRead | null;
  if (!record) return null;
  const rows = record.application_record_fields ?? [];
  const fields = new Map<string, string>();
  for (const r of rows) if (r.field_id) fields.set(r.field_id, plain(r.acres));
  return { fields, total: total(rows.map((r) => r.acres)), products: Array.isArray(record.product_data) ? record.product_data : [] };
}

/**
 * The amount of a product sprayed on the job, in `unit` when the job's unit converts to it, else in the job's own unit, which is
 * not compared. The grower's own product is left out, as it is not billed. Null when the job has none.
 */
export function sprayedAmount(job: SprayedOnJob | null, productId: string, form: ProductForm | null, unit: string) {
  const lines = (job?.products ?? []).filter((l) => productId && l.product_id === productId && !l.customer_supplied && l.quantity != null);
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
  fields: Array<{ field_id: string; field_name: string; applied_acres: string }>;
  services: Array<{ name: string; acres: string }>;
  products: Array<{ id: string; name: string; form: ProductForm | null; quantity: string; unit: string }>;
}

/** Each typed number that is not exactly the recorded one, in words. A blank box is not a number to compare. */
export function sprayedDifferences(job: SprayedOnJob | null, typed: TypedAmounts): string[] {
  if (!job) return [];
  const differs = (text: string, recorded: string) => Number.isFinite(parseFloat(text)) && !sameExactDecimal(text, recorded);
  const said: string[] = [];
  for (const f of typed.fields) {
    const recorded = job.fields.get(f.field_id);
    if (recorded != null && differs(f.applied_acres, recorded)) {
      // The save refuses a field recorded at 0 acres (20270503150000), so this one says what to do.
      said.push(`${f.field_name}: ${acresText(f.applied_acres)} typed, ${recorded} sprayed.${Number(recorded) === 0 ? ' Remove this field; it is not billed.' : ''}`);
    }
  }
  for (const s of typed.services) {
    if (differs(s.acres, job.total)) said.push(`${s.name}: ${acresText(s.acres)} typed, ${job.total} sprayed.`);
  }
  for (const p of typed.products) {
    const sprayed = sprayedAmount(job, p.id, p.form, p.unit);
    if (sprayed?.comparable && differs(p.quantity, sprayed.amount)) said.push(`${p.name}: ${p.quantity} ${sprayed.unit} typed, ${sprayed.amount} ${sprayed.unit} sprayed.`);
  }
  return said;
}
