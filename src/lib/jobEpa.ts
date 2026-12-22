/**
 * KI-195: the EPA number a job's printouts show per product. A sprayed or finished job keeps the number each product
 * had (`job_product_epa`, migration 20261204120000); only a product with no kept row reads the catalog, as before.
 *
 * #2952 (Mason, 2026-12-20): the same row also keeps the label values the job was sprayed under (migration
 * 20270430090000). A row with `label_source` set wins over the catalog for every value it keeps, a kept blank
 * included; the max rate and its unit always travel as one pair. A row without `label_source` (or no row) reads the
 * catalog, as before.
 */
import { supabase } from './db';
import { normalizeRateUnit } from './labelGuardrails';

export const EPA_NOT_RECORDED = 'Not recorded';
// Mason 2026-11-24: a product kept with no number (most adjuvants/fertilizers) prints a dash, as before the spray.
const EPA_NONE = '—';

export interface KeptEpa {
  epa_registration: string | null;
  not_recorded: boolean;
}

/** The label values a sprayed job kept for one product. */
export interface KeptLabel {
  rei_hours: number | null;
  phi_days: number | null;
  rei_not_applicable: boolean;
  phi_not_applicable: boolean;
  signal_word: string | null;
  max_label_rate: number | null;
  max_label_rate_unit: string | null;
}

interface KeptRow extends KeptEpa, KeptLabel {
  product_id: string;
  label_source: string | null;
}

type LabelValues = Partial<KeptLabel>;

const KEPT_VALUE_KEYS = ['rei_hours', 'phi_days', 'rei_not_applicable', 'phi_not_applicable', 'signal_word'] as const;

/** Print text for one product: the kept number, a dash (kept with no number), `Not recorded`, else the catalog's. */
export function jobEpaText(kept: KeptEpa | undefined, catalog: string | null): string | null {
  if (!kept) return catalog;
  if (kept.not_recorded) return EPA_NOT_RECORDED;
  return kept.epa_registration?.trim() || EPA_NONE;
}

/**
 * Overwrite the label values `label` carries with the job's kept ones. Only keys the caller already has are touched,
 * so a reader that never showed a value does not start to. The max rate and its unit move together.
 */
export function overlayKeptLabel<T extends LabelValues>(label: T, kept: KeptLabel | undefined): T {
  if (!kept) return label;
  const target = label as Record<string, unknown>;
  for (const key of KEPT_VALUE_KEYS) {
    if (key in label) target[key] = kept[key];
  }
  if ('max_label_rate' in label || 'max_label_rate_unit' in label) {
    target.max_label_rate = kept.max_label_rate;
    target.max_label_rate_unit = kept.max_label_rate_unit;
  }
  return label;
}

type MaxPair = { max_label_rate: number | null; max_label_rate_unit: string | null };

const usableMax = (pair: MaxPair | undefined): pair is { max_label_rate: number; max_label_rate_unit: string | null } =>
  typeof pair?.max_label_rate === 'number' && Number.isFinite(pair.max_label_rate) && pair.max_label_rate > 0;

/**
 * #2952 (Sol r4/r5): the max-rate pair a check on a possibly sprayed job should use: the STRICTER of the kept max and
 * today's catalog max. A blank, zero or unusable max never wins (the rate comparison treats it as "no max"); with
 * both usable and the same unit, the lower wins; with different units, the catalog's (the check before #2952).
 * The result is never looser than the catalog alone.
 */
export function stricterMax(catalog: MaxPair, kept: MaxPair | undefined): MaxPair {
  if (!usableMax(kept)) return catalog;
  if (!usableMax(catalog)) return { max_label_rate: kept.max_label_rate, max_label_rate_unit: kept.max_label_rate_unit };
  const unit = normalizeRateUnit(kept.max_label_rate_unit);
  if (unit == null || unit !== normalizeRateUnit(catalog.max_label_rate_unit)) return catalog;
  return kept.max_label_rate < catalog.max_label_rate
    ? { max_label_rate: kept.max_label_rate, max_label_rate_unit: kept.max_label_rate_unit }
    : catalog;
}

async function assertJobVisible(jobId: string, office: boolean): Promise<void> {
  const query = office ? supabase.from('jobs').select('id') : supabase.from('jobs_crew').select('id');
  const { data: job, error } = await query.eq('id', jobId).maybeSingle();
  if (error || !job) throw (error ?? new Error('This job can no longer be opened, so its EPA numbers cannot be printed'));
}

async function readKeptRows(jobId: string, productIds: string[], office: boolean): Promise<Map<string, KeptRow>> {
  // The kept rows are visible only while the job is: a job the caller cannot see must not read as "none kept".
  // Checked before AND after the read, so access that ends (or starts) in between cannot pass an empty answer.
  await assertJobVisible(jobId, office);
  // Only the asked-for products: at most one row each, so the answer is never cut short.
  const { data, error } = await supabase
    .from('job_product_epa')
    .select('product_id, epa_registration, not_recorded, label_source, rei_hours, phi_days, rei_not_applicable, '
      + 'phi_not_applicable, signal_word, max_label_rate, max_label_rate_unit')
    .eq('job_id', jobId)
    .in('product_id', productIds);
  if (error || !data) throw (error ?? new Error('Could not load the EPA numbers kept on this job'));
  await assertJobVisible(jobId, office);
  return new Map((data as unknown as KeptRow[]).map((r) => [r.product_id, r]));
}

function keptLabelOf(row: KeptRow | undefined): KeptLabel | undefined {
  if (!row || row.label_source == null) return undefined;
  return {
    rei_hours: row.rei_hours,
    phi_days: row.phi_days,
    rei_not_applicable: row.rei_not_applicable,
    phi_not_applicable: row.phi_not_applicable,
    signal_word: row.signal_word,
    max_label_rate: row.max_label_rate == null ? null : Number(row.max_label_rate),
    max_label_rate_unit: row.max_label_rate_unit,
  };
}

/**
 * The label values the job kept, by product id (products with no kept values are absent: read the catalog).
 * Throws when the kept rows cannot be read: a past-work reader must never fall back to the catalog silently.
 */
export async function readKeptLabels(
  jobId: string,
  productIds: Iterable<string>,
  office = true,
): Promise<Map<string, KeptLabel>> {
  const ids = [...new Set(productIds)];
  const out = new Map<string, KeptLabel>();
  if (ids.length === 0) return out;
  const rows = await readKeptRows(jobId, ids, office);
  rows.forEach((row, productId) => {
    const kept = keptLabelOf(row);
    if (kept) out.set(productId, kept);
  });
  return out;
}

/**
 * Replace each product's catalog `epa_registration` in `labels` (keyed by product id) with the job's print text, and
 * each label value the entry carries (REI, PHI, signal word, max rate pair) with the job's kept value.
 * Throws when the kept rows cannot be read: a compliance printout must never fall back to the catalog.
 */
export async function applyKeptEpa<T extends { epa_registration: string | null } & LabelValues>(
  jobId: string,
  labels: Map<string, T>,
  office = true,
  { oneSourcePerRow = false }: { oneSourcePerRow?: boolean } = {},
): Promise<void> {
  if (labels.size === 0) return;
  const kept = await readKeptRows(jobId, [...labels.keys()], office);
  labels.forEach((label, productId) => {
    const row = kept.get(productId);
    // A row kept at PR A's cutover after the product's EPA number had changed holds the replacement label's values
    // beside the old number, and a row kept with no label copy (capture rolled back) has a number but no values. A
    // reader that promises one source per row (the safety sheet) keeps such a product wholly on the catalog, as it
    // printed before; the others print the kept number and values, as the contract says.
    if (oneSourcePerRow && row && (row.label_source === 'cutover_epa_differs' || row.label_source == null)) return;
    label.epa_registration = jobEpaText(row, label.epa_registration);
    overlayKeptLabel(label, keptLabelOf(row));
  });
}
