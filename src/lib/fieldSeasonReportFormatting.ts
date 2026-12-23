import { parseLocalDate } from './dateUtils';
import type { BlendReportRow, SeasonAcresRow } from './fieldSeasonReportsApi';

export const reportDate = (day: string) =>
  parseLocalDate(day).toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' });

const amountText = (amount: number) => amount.toLocaleString('en-US', { maximumFractionDigits: 4 });

// Shares come from the database rounded to a millionth of an acre, so sums are whole millionths, never floating point.
const MILLION = 1_000_000;
const millionths = (acres: number) => Math.round(acres * MILLION);
const sumMillionths = (rows: { acres: number }[]) => rows.reduce((sum, row) => sum + millionths(row.acres), 0);

const twoDecimals = (value: number) =>
  (Math.round(value / 10_000) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** "1,049.00", for the screen and print. */
export const acresText = (acres: number) => twoDecimals(millionths(acres));
export const totalAcresText = (rows: { acres: number }[]) => twoDecimals(sumMillionths(rows));
/** Unrounded for a spreadsheet, so the lines add up to the total. */
export const exactAcres = (acres: number) => String(millionths(acres) / MILLION);
export const exactTotalAcres = (rows: { acres: number }[]) => String(sumMillionths(rows) / MILLION);

export function serviceText(row: SeasonAcresRow): string {
  if (row.application_service_id === null) return 'No service picked';
  const name = row.application_service_name ?? 'Service name missing';
  return row.outside_vendor_id === null ? name : `${name} · ${row.outside_vendor_name ?? 'Company name missing'}`;
}

/** The service and the outside company saved on the job: one custom applicator, one key. */
export const serviceKey = (row: SeasonAcresRow) => `${row.application_service_id ?? 'none'}|${row.outside_vendor_id ?? 'crx'}`;

export function fieldText(row: SeasonAcresRow): string {
  return [row.field_name ?? 'No field recorded', row.note].filter(Boolean).join(' · ');
}

export function tankProductsText(row: SeasonAcresRow): string {
  if (row.products.length === 0) return 'No tank record';
  return row.products.map((p) => {
    const amount = p.quantity === null ? 'amount not known' : `${amountText(p.quantity)} ${p.unit ?? ''}`.trim();
    return `${p.product_name} ${amount}${p.customer_supplied ? ' (customer supplied)' : ''}`;
  }).join(', ');
}

export interface AcresTotal {
  key: string;
  label: string;
  rows: SeasonAcresRow[];
}

/** Rows grouped by id. Two groups with the same name also show one of their job numbers, to tell them apart. */
export function groupAcres(rows: SeasonAcresRow[], key: (r: SeasonAcresRow) => string, label: (r: SeasonAcresRow) => string): AcresTotal[] {
  const groups = new Map<string, SeasonAcresRow[]>();
  for (const row of rows) groups.set(key(row), [...(groups.get(key(row)) ?? []), row]);
  const totals = [...groups].map(([id, members]) => ({ key: id, label: label(members[0]), rows: members }));
  return totals
    .map((t) => (totals.some((o) => o !== t && o.label === t.label) ? { ...t, label: `${t.label} (job ${t.rows[0].job_number})` } : t))
    .sort((a, b) => a.label.localeCompare(b.label));
}

export const blendJobsText = (row: BlendReportRow) => row.jobs.map((j) => j.job_number).join(', ');

export const blendGrowersText = (row: BlendReportRow) =>
  [...new Map(row.jobs.map((j) => [j.grower_id, j.grower_name])).values()].join(', ');

export const blendAmountText = (row: BlendReportRow) => `${amountText(row.amount)} ${row.unit}`;

export function blendSourceText(row: BlendReportRow): string {
  return row.customer_supplied ? 'Customer supplied' : row.sourced_from ?? 'Vendor name missing';
}

export const NO_WORK = 'No spraying logged';
export const blendWorkText = (row: BlendReportRow) => row.work
  .map((w) => `${w.field_name ?? 'No field recorded'} ${reportDate(w.spray_date)}, ${acresText(w.acres)} ac`).join('; ') || NO_WORK;

/** One column for the screen table, the print copy and the spreadsheet, so the three cannot drift apart. */
export interface ReportColumn<T> {
  key: string;
  header: string;
  text: (row: T) => string;
  /** Only where the spreadsheet needs something other than the screen text, such as unrounded acres. */
  csv?: (row: T) => string;
  right?: boolean;
}

export const seasonAcresColumns: ReportColumn<SeasonAcresRow>[] = [
  { key: 'date', header: 'Date', text: (r) => reportDate(r.application_date) },
  { key: 'job', header: 'Job', text: (r) => r.job_number },
  { key: 'grower', header: 'Grower', text: (r) => r.grower_name },
  { key: 'field', header: 'Field', text: fieldText },
  { key: 'acres', header: 'Acres', text: (r) => acresText(r.acres), csv: (r) => exactAcres(r.acres), right: true },
  { key: 'products', header: 'Products in tank (whole pass)', text: tankProductsText },
  { key: 'service', header: 'Service', text: serviceText },
  { key: 'billed', header: 'Billed by CRX', text: (r) => (r.billed_by_crx ? 'Yes' : 'No') },
];

export const blendColumns: ReportColumn<BlendReportRow>[] = [
  { key: 'date', header: 'Date', text: (r) => reportDate(r.load_date) },
  { key: 'rig', header: 'Rig', text: (r) => r.vehicle_name },
  { key: 'jobs', header: 'Jobs', text: blendJobsText },
  { key: 'growers', header: 'Growers', text: blendGrowersText },
  { key: 'product', header: 'Product', text: (r) => r.product_name },
  { key: 'amount', header: 'Amount', text: (r) => amountText(r.amount), csv: (r) => String(r.amount), right: true },
  { key: 'unit', header: 'Unit', text: (r) => r.unit },
  { key: 'source', header: 'Sourced from', text: blendSourceText },
  { key: 'work', header: 'Sprayed on', text: blendWorkText },
];
