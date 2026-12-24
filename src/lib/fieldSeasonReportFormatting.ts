import { parseLocalDate } from './dateUtils';
import type { BlendReportRow } from './fieldSeasonReportsApi';

export const reportDate = (day: string) =>
  parseLocalDate(day).toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' });

/** A trace amount says so, never a flat 0. */
const amountText = (amount: number) =>
  (amount > 0 && amount < 0.00005 ? 'under 0.0001' : amount.toLocaleString('en-US', { maximumFractionDigits: 4 }));

const acresText = (acres: number) =>
  acres.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Starts with the 6-character tank code the crew sees; two more keep a season's loads apart. */
export const blendLoadText = (row: BlendReportRow) => row.load_id.slice(0, 8).toUpperCase();

export const blendJobsText = (row: BlendReportRow) => row.jobs.map((j) => j.job_number).join(', ');

export const blendGrowersText = (row: BlendReportRow) =>
  [...new Map(row.jobs.map((j) => [j.grower_id, j.grower_name])).values()].join(', ');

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
  /** Only where the spreadsheet needs something other than the screen text, such as an unrounded amount. */
  csv?: (row: T) => string;
  right?: boolean;
}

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
