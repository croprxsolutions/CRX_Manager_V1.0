/**
 * KI-195: the EPA number a job's printouts show per product. A sprayed or finished job keeps the number each product
 * had (`job_product_epa`, migration 20261204120000); only a product with no kept row reads the catalog, as before.
 */
import { supabase } from './db';
import { normalizeEpaRegistration } from './epaRegistrationStatus';

const EPA_NOT_RECORDED = 'Not recorded';
// Mason 2026-11-24: a product kept with no number (most adjuvants/fertilizers) prints a dash, as before the spray.
const EPA_NONE = '—';

export interface KeptEpa {
  epa_registration: string | null;
  not_recorded: boolean;
}

/** Print text for one product: the kept number, a dash (kept with no number), `Not recorded`, else the catalog's. */
export function jobEpaText(kept: KeptEpa | undefined, catalog: string | null): string | null {
  if (!kept) return catalog;
  if (kept.not_recorded) return EPA_NOT_RECORDED;
  return kept.epa_registration?.trim() || EPA_NONE;
}

async function assertJobVisible(jobId: string, office: boolean): Promise<void> {
  const query = office ? supabase.from('jobs').select('id') : supabase.from('jobs_crew').select('id');
  const { data: job, error } = await query.eq('id', jobId).maybeSingle();
  if (error || !job) throw (error ?? new Error('This job can no longer be opened, so its EPA numbers cannot be printed'));
}

interface ProductLabel {
  epa_registration: string | null;
  rei_hours: number | null;
  phi_days: number | null;
  signal_word?: string | null;
  rei_not_applicable?: boolean;
  phi_not_applicable?: boolean;
}

/** Earliest correction after each kept EPA. A failed read must not look like empty history. */
export async function fetchFirstLabelChanges(keptRows: { product_id: string; recorded_at: string }[]) {
  const firstChanges = new Map<string, Required<ProductLabel>>();
  await Promise.all(keptRows.map(async ({ product_id, recorded_at }) => {
    // Compare in PostgreSQL to retain the kept timestamp's sub-millisecond precision.
    const { data, error } = await supabase.from('product_label_value_history')
      .select('epa_registration, rei_hours, phi_days, signal_word, rei_not_applicable, phi_not_applicable')
      .eq('product_id', product_id)
      .gt('recorded_at', recorded_at)
      .order('recorded_at')
      .order('id')
      .limit(1);
    if (error || !data) throw (error ?? new Error('Could not load the product label history for this job'));
    if (data[0]) firstChanges.set(product_id, data[0]);
  }));
  return firstChanges;
}

/** Apply the kept EPA number and any matching prior label. A failed read aborts the print. */
export async function applyKeptEpa<T extends ProductLabel>(
  jobId: string,
  labels: Map<string, T>,
  office = true,
): Promise<void> {
  if (labels.size === 0) return;
  // The kept rows are visible only while the job is: a job the caller cannot see must not read as "none kept".
  // Checked before AND after the read, so access that ends (or starts) in between cannot pass an empty answer.
  await assertJobVisible(jobId, office);
  // Only the printed products: at most one row each, so the answer is never cut short.
  const { data, error } = await supabase
    .from('job_product_epa')
    .select('product_id, epa_registration, not_recorded, recorded_at')
    .eq('job_id', jobId)
    .in('product_id', [...labels.keys()]);
  if (error || !data) throw (error ?? new Error('Could not load the EPA numbers kept on this job'));
  const kept = new Map(data.map((r) => [r.product_id, r]));
  const firstChange = await fetchFirstLabelChanges(data.filter((row) => !row.not_recorded));
  await assertJobVisible(jobId, office);
  labels.forEach((label, productId) => {
    const saved = kept.get(productId);
    const previous = firstChange.get(productId);
    // Match the first change, even if a later change happens to match the kept EPA again.
    if (saved && !saved.not_recorded && previous &&
        normalizeEpaRegistration(previous.epa_registration) === normalizeEpaRegistration(saved.epa_registration)) {
      label.rei_hours = previous.rei_hours;
      label.phi_days = previous.phi_days;
      if ('signal_word' in label) label.signal_word = previous.signal_word;
      if ('rei_not_applicable' in label) label.rei_not_applicable = previous.rei_not_applicable;
      if ('phi_not_applicable' in label) label.phi_not_applicable = previous.phi_not_applicable;
    }
    label.epa_registration = jobEpaText(saved, label.epa_registration);
  });
}
