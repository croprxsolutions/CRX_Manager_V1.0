import { parseLocalDate } from './dateUtils';
import type { BlendReportRow, SeasonAcresRow, ServiceOf } from './fieldSeasonReportsApi';

export const reportDate = (day: string) =>
  parseLocalDate(day).toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' });

/** A trace amount says so, never a flat 0. */
const amountText = (amount: number) =>
  (amount > 0 && amount < 0.00005 ? 'under 0.0001' : amount.toLocaleString('en-US', { maximumFractionDigits: 4 }));

// Every acres figure comes from the database rounded to a millionth, so sums are whole millionths, never floating point.
const MILLION = 1_000_000;
const millionths = (acres: number) => Math.round(acres * MILLION);
const sumMillionths = (rows: { acres: number }[]) => rows.reduce((sum, row) => sum + millionths(row.acres), 0);

/** "1,049.00", for the screen and print. */
export const acresText = (acres: number) => acres.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const totalAcresText = (rows: { acres: number }[]) => acresText(sumMillionths(rows) / MILLION);
/** Unrounded for a spreadsheet, so the lines add up to the total. */
export const exactAcres = (acres: number) => String(millionths(acres) / MILLION);

export function serviceText(row: ServiceOf): string {
  if (row.application_service_id === null) return 'No service picked';
  const name = row.application_service_name ?? 'Service name missing';
  return row.outside_vendor_id === null ? name : `${name} · ${row.outside_vendor_name ?? 'Company name missing'}`;
}

/** The service and the outside company saved on the job: one custom applicator, one key. */
export const serviceKey = (row: ServiceOf) => `${row.application_service_id ?? 'none'}|${row.outside_vendor_id ?? 'crx'}`;

/** Customer Detail can save a name of only spaces. */
export const nameText = (name: string) => (name.trim() === '' ? 'Customer name missing' : name);

export function fieldText(row: { field_name: string | null; note?: string | null }): string {
  return [row.field_name ?? 'No field recorded', row.note].filter(Boolean).join(' · ');
}

/** Whose product it was: all the grower's, or their part of a line both supplied. */
function suppliedText({ unit, customer_supplied, mixed_sources, customer_quantity }: SeasonAcresRow['products'][number]): string {
  if (customer_supplied) return ' (customer supplied)';
  if (!mixed_sources) return '';
  return customer_quantity == null ? ' (part customer supplied)' : ` (${amountText(customer_quantity)} ${unit ?? ''} of it customer supplied)`;
}

export function tankProductsText(row: SeasonAcresRow): string {
  if (row.source === 'complete_job') return 'From Complete Job, no crew entry';
  if (row.products.length === 0) return 'No tank record';
  return row.products.map((p) => {
    const amount = p.quantity === null ? 'amount not known' : `${amountText(p.quantity)} ${p.unit ?? ''}`.trim();
    return `${p.product_name} ${amount}${suppliedText(p)}`;
  }).join(', ');
}

export interface AcresTotal<T> {
  key: string;
  label: string;
  rows: T[];
}

/** Enough of a record's id to tell two alike apart. A load's starts with the 6-character tank code the crew sees. */
export const shortId = (id: string) => id.slice(0, 8).toUpperCase();

/** Adds something to the labels that more than one group has. */
const tellApart = <T>(totals: AcresTotal<T>[], extra: (total: AcresTotal<T>) => string) =>
  totals.map((t) => (totals.some((o) => o !== t && o.label === t.label) ? { ...t, label: `${t.label} (${extra(t)})` } : t));

/** Rows grouped by id. Groups with the same name also show a job number, and a code when even that is the same. */
export function groupAcres<T extends { job_number: string }>(rows: T[], key: (r: T) => string, label: (r: T) => string): AcresTotal<T>[] {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(key(row));
    if (group) group.push(row);
    else groups.set(key(row), [row]);
  }
  const totals = [...groups].map(([id, members]) => ({ key: id, label: label(members[0]), rows: members }));
  return tellApart(tellApart(totals, (t) => `job ${t.rows[0].job_number}`), (t) => shortId(t.key))
    .sort((a, b) => a.label.localeCompare(b.label));
}

export const blendLoadText = (row: BlendReportRow) => shortId(row.load_id);

export const blendJobsText = (row: BlendReportRow) => row.jobs.map((j) => j.job_number).join(', ');

export const blendGrowersText = (row: BlendReportRow) =>
  [...new Map(row.jobs.map((j) => [j.grower_id, nameText(j.grower_name)])).values()].join(', ');

export const blendAmountText = (row: BlendReportRow) => `${amountText(row.amount)} ${row.unit}`;

export function blendSourceText(row: BlendReportRow): string {
  return row.customer_supplied ? 'Customer supplied' : row.sourced_from ?? 'Vendor name missing';
}

/** A pass saved without this load, or that used only what was carried out of it, is on file but not here. */
export const NO_WORK = 'No spraying logged from this load';
export const blendWorkText = (row: BlendReportRow) => row.work
  // Two jobs on one load can both have a "North", so each field then names its job.
  .map((w) => `${row.jobs.length > 1 ? `${w.job_number} ` : ''}${w.field_name ?? 'No field recorded'} ${reportDate(w.spray_date)}, ${acresText(w.acres)} ac`).join('; ') || NO_WORK;

/** One column for the screen table, the print copy and the spreadsheet, so the three cannot drift apart. */
export interface ReportColumn<T> {
  key: string;
  header: string;
  text: (row: T) => string;
  /** Only where the spreadsheet needs something other than the screen text, such as unrounded acres. */
  csv?: (row: T) => string;
  right?: boolean;
  /** Left off the screen and print. */
  csvOnly?: boolean;
}

/** The amounts are the spray record's (rate from the pass's gallons per acre), not the job page's tank amounts. */
export const RECORD_PRODUCT_LABEL = 'Product on the spray record (whole pass)';

export const seasonAcresColumns: ReportColumn<SeasonAcresRow>[] = [
  { key: 'date', header: 'Date', text: (r) => reportDate(r.application_date) },
  { key: 'job', header: 'Job', text: (r) => r.job_number },
  { key: 'grower', header: 'Grower', text: (r) => nameText(r.grower_name) },
  { key: 'field', header: 'Field', text: fieldText },
  { key: 'acres', header: 'Acres', text: (r) => acresText(r.acres), csv: (r) => exactAcres(r.acres), right: true },
  { key: 'pass', header: 'Pass or record', text: (r) => r.record_number ?? shortId(r.record_id), csvOnly: true },
  { key: 'products', header: RECORD_PRODUCT_LABEL, text: tankProductsText },
  { key: 'service', header: 'Service', text: serviceText },
  { key: 'billed', header: 'Billed by CRX', text: (r) => (r.billed_by_crx ? 'Yes' : 'No') },
  // Filled only under the lines, so adding up a column never mixes lines with totals or with acres that were not counted.
  { key: 'total', header: 'Total acres', text: () => '', csvOnly: true },
  { key: 'waiting', header: 'Acres not counted', text: () => '', csvOnly: true },
  { key: 'maybe', header: 'Acres that may already be counted', text: () => '', csvOnly: true },
  { key: 'replaced', header: 'Crew acres the office filed as fewer', text: () => '', csvOnly: true },
  { key: 'repeat', header: 'May repeat another pass', text: () => '', csvOnly: true },
  { key: 'completed', header: 'Complete Job acres in totals beside it', text: () => '', csvOnly: true },
];

export const blendColumns: ReportColumn<BlendReportRow>[] = [
  { key: 'date', header: 'Date', text: (r) => reportDate(r.load_date) },
  { key: 'load', header: 'Load', text: blendLoadText },
  { key: 'rig', header: 'Rig', text: (r) => r.vehicle_name },
  { key: 'jobs', header: 'Jobs', text: blendJobsText },
  { key: 'growers', header: 'Growers', text: blendGrowersText },
  { key: 'product', header: 'Product', text: (r) => r.product_name },
  { key: 'amount', header: 'Amount', text: (r) => amountText(r.amount), csv: (r) => String(r.amount), right: true },
  { key: 'unit', header: 'Unit', text: (r) => r.unit },
  { key: 'source', header: 'Sourced from', text: blendSourceText },
  { key: 'work', header: 'Sprayed on', text: blendWorkText },
];
