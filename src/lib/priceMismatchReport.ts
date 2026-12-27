// T1.4: Reports › Operational › Price Mismatches. Pure helpers for the screen (sums, dates, CSV); the rows come from
// get_price_mismatch_report, already in whole cents.
import { fmtCentsCSV } from './csvExport';
import { parseLocalDate } from './dateUtils';
import type { Database } from '../types/supabase';

export type PriceMismatchRow = Database['public']['Functions']['get_price_mismatch_report']['Returns'][number];
export type MismatchPreset = 'this_month' | 'last_month' | 'this_year' | 'custom';

export const MISMATCH_PRESETS: { key: MismatchPreset; label: string }[] = [
  { key: 'this_month', label: 'This month' },
  { key: 'last_month', label: 'Last month' },
  { key: 'this_year', label: 'This year' },
  { key: 'custom', label: 'Custom' },
];

const hasReason = (r: PriceMismatchRow) => Boolean(r.reason?.trim());
export const noReasonGiven = (r: PriceMismatchRow) => !hasReason(r);

/** The strip and the total row: charged under the quote (negative), over it, net (= their sum), lines with no reason. */
export function mismatchTotals(rows: PriceMismatchRow[]) {
  let underCents = 0;
  let overCents = 0;
  for (const r of rows) {
    if (r.line_difference_cents < 0) underCents += r.line_difference_cents;
    else overCents += r.line_difference_cents;
  }
  return { lines: rows.length, underCents, overCents, netCents: underCents + overCents, noReason: rows.filter(noReasonGiven).length };
}

const pad = (n: number) => String(n).padStart(2, '0');
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** A preset's whole month or year around `today` (YYYY-MM-DD, the business day). */
export function mismatchPresetDates(preset: Exclude<MismatchPreset, 'custom'>, today: string) {
  const [y, m] = today.split('-').map(Number);
  if (preset === 'this_year') return { from: `${y}-01-01`, to: `${y}-12-31` };
  const [py, pm] = preset === 'this_month' ? [y, m] : m === 1 ? [y - 1, 12] : [y, m - 1];
  return { from: `${py}-${pad(pm)}-01`, to: `${py}-${pad(pm)}-${pad(lastDay(py, pm))}` };
}

const day = (d: string, year: boolean) => parseLocalDate(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}) });

/** "Dec 1 – Dec 31, 2026"; the year on both ends when they differ. */
export function mismatchRangeLabel(from: string, to: string) {
  const sameYear = from.slice(0, 4) === to.slice(0, 4);
  return `${day(from, !sameYear)} – ${day(to, true)}`;
}

export const documentLabel = (r: PriceMismatchRow) => `Invoice ${r.invoice_number}`;

export const MISMATCH_CSV_COLUMNS = [
  { key: 'date', header: 'Date' }, { key: 'customer', header: 'Customer' }, { key: 'product', header: 'Product' },
  { key: 'document', header: 'Document' }, { key: 'qty', header: 'Qty' }, { key: 'unit', header: 'Unit' },
  { key: 'quote_price', header: 'Quote price' }, { key: 'quote_number', header: 'Quote #' }, { key: 'charged', header: 'Charged' },
  { key: 'diff_unit', header: 'Difference per unit' }, { key: 'diff_line', header: 'Difference on the line' },
  { key: 'who', header: 'Who' }, { key: 'reason', header: 'Reason' },
];

export function mismatchCsvRows(rows: PriceMismatchRow[]) {
  return rows.map((r) => ({
    date: r.invoice_date, customer: r.customer_name ?? '', product: r.product_name ?? '', document: documentLabel(r),
    qty: Number(r.quantity), unit: r.unit_size ?? '', quote_price: fmtCentsCSV(r.quote_price_cents), quote_number: r.quote_number ?? '',
    charged: fmtCentsCSV(r.charged_price_cents), diff_unit: fmtCentsCSV(r.difference_cents), diff_line: fmtCentsCSV(r.line_difference_cents),
    who: r.actor_name ?? '', reason: r.reason?.trim() ?? '',
  }));
}
