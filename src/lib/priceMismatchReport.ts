// T1.4: Reports › Operational › Price Mismatches. Pure helpers for the screen (sums, dates, CSV); the rows come from
// get_price_mismatch_report, already in whole cents.
import { fmtCentsCSV } from './csvExport';
import { parseLocalDate } from './dateUtils';
import { possiblePriceDate, possiblePricesByQuote, possiblePriceText, priceWords, type PossibleQuotePrice } from './quotePriceMismatch';
import type { Database } from '../types/supabase';

/** A row as the database types it; the two kinds below say which fields go together. */
export type ReportRow = Database['public']['Functions']['get_price_mismatch_report']['Returns'][number];
type Difference = 'quote_price_cents' | 'difference_cents' | 'line_difference_cents';
/** A line with a known quoted price: it is in the sums. */
export type CountedRow = Omit<ReportRow, Difference | 'possible_prices'> & Record<Difference, number> & { possible_prices: null };
/** A line whose quoted price is not certain: no quote price and no difference, but every price the customer could have. */
export type CantTellRow = Omit<ReportRow, Difference | 'possible_prices'> & Record<Difference, null> & { possible_prices: PossibleQuotePrice[] };
export type PriceMismatchRow = CountedRow | CantTellRow;
export type MismatchPreset = 'this_month' | 'last_month' | 'this_year' | 'custom';

export const MISMATCH_PRESETS: { key: MismatchPreset; label: string }[] = [
  { key: 'this_month', label: 'This month' },
  { key: 'last_month', label: 'Last month' },
  { key: 'this_year', label: 'This year' },
  { key: 'custom', label: 'Custom' },
];

export const CANT_TELL = "Can't tell";
export const isCounted = (r: PriceMismatchRow): r is CountedRow => !r.possible_prices;
/** The Reason column's words. "Not asked": the database kept that nobody was asked when the price was saved, or no quoted price is known. */
export const reasonWords = (r: PriceMismatchRow) => r.reason?.trim() || (!isCounted(r) || r.reason_not_asked ? 'Not asked' : 'No reason given');
export const noReasonGiven = (r: PriceMismatchRow) => isCounted(r) && !r.reason_not_asked && !r.reason?.trim();

/** The strip and the total row: charged under the quote (negative), over it, net (= their sum), lines with no reason. Lines with no known quoted price are only in `notCounted`. */
export function mismatchTotals(rows: PriceMismatchRow[]) {
  let underCents = 0;
  let overCents = 0;
  const counted = rows.filter(isCounted);
  for (const r of counted) {
    if (r.line_difference_cents < 0) underCents += r.line_difference_cents;
    else overCents += r.line_difference_cents;
  }
  return { lines: counted.length, underCents, overCents, netCents: underCents + overCents, noReason: counted.filter(noReasonGiven).length, notCounted: rows.length - counted.length };
}

/** "2 lines are not counted: ..." for the strip and the CSV's last line; null when every line is counted. */
export function notCountedText(lines: number): string | null {
  if (lines === 0) return null;
  return `${lines} ${lines === 1 ? 'line is' : 'lines are'} not counted: can't tell which price the customer got.`;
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

/** "Q-1042: $10.00 Dec 27 sent; $12.00 Dec 29 email failed; Q-1050: ..." */
const possiblePricesCsv = (prices: PossibleQuotePrice[]) => possiblePricesByQuote(prices)
  .map((q) => `${q.quoteNumber}: ${q.prices.map((p) => `${possiblePriceText(p)} ${possiblePriceDate(p)} ${priceWords(p)}`).join('; ')}`).join('; ');

export function mismatchCsvRows(rows: PriceMismatchRow[]): Record<string, unknown>[] {
  const lines = rows.map((r) => ({
    date: r.invoice_date, customer: r.customer_name ?? '', product: r.product_name ?? '', document: documentLabel(r),
    qty: Number(r.quantity), unit: r.unit_size ?? '', charged: fmtCentsCSV(r.charged_price_cents), who: r.actor_name ?? '', reason: reasonWords(r),
    ...(isCounted(r) ? {
      quote_price: fmtCentsCSV(r.quote_price_cents), quote_number: r.quote_number ?? '', diff_unit: fmtCentsCSV(r.difference_cents),
      diff_line: fmtCentsCSV(r.line_difference_cents),
    } : {
      quote_price: CANT_TELL, quote_number: possiblePricesCsv(r.possible_prices), diff_unit: CANT_TELL, diff_line: CANT_TELL,
    }),
  }));
  const notCounted = notCountedText(mismatchTotals(rows).notCounted);
  return notCounted ? [...lines, {}, { date: notCounted }] : lines;
}
