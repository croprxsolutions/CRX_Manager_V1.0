import { assertRpcResult, supabaseUntyped } from './db';

// Rows as get_field_blend_report (20270419180000) returns them. The season acres report joins this page once its database
// function counts finished, reviewed work only (issue 3231).

interface BlendReportJob {
  job_number: string;
  grower_id: string;
  grower_name: string;
}

interface BlendReportWork {
  spray_date: string;
  job_number: string;
  field_name: string | null;
  acres: number;
}

/** One product from one source in one confirmed load. */
export interface BlendReportRow {
  load_id: string;
  load_date: string;
  vehicle_name: string;
  jobs: BlendReportJob[];
  work: BlendReportWork[];
  product_name: string;
  amount: number;
  unit: string;
  sourced_from: string | null;
  customer_supplied: boolean;
}

/** denied: the database refused this login (a sales rep whose Job Schedule page is turned off). */
export type FieldReport<T> = { denied: boolean; rows: T[]; readAt: Date };

type Loose = Record<string, unknown>;
const isObject = (v: unknown): v is Loose => v !== null && typeof v === 'object' && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const isTextOrNull = (v: unknown) => v === null || typeof v === 'string';
const isAmount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const listOf = (v: unknown, ok: (item: Loose) => boolean) => Array.isArray(v) && v.every((item) => isObject(item) && ok(item));

const isBlendReportRow = (r: Loose) =>
  [r.load_id, r.vehicle_name, r.product_name, r.unit].every(isText) && isDay(r.load_date) && isAmount(r.amount)
  && isTextOrNull(r.sourced_from) && typeof r.customer_supplied === 'boolean'
  && listOf(r.jobs, (j) => [j.job_number, j.grower_id, j.grower_name].every(isText))
  && listOf(r.work, (w) => isDay(w.spray_date) && isText(w.job_number) && isTextOrNull(w.field_name) && isAmount(w.acres));

const isDenied = (error: { message?: string } | null) => !!error?.message?.includes('INSUFFICIENT_ROLE');

/** All or nothing: one row this screen cannot read fails the report, so a list is never quietly short. */
function readRows<T>(report: unknown, rpcName: string, isRow: (row: Loose) => boolean): FieldReport<T> {
  if (!isObject(report) || !listOf(report.rows, isRow)) throw new Error(`${rpcName} returned rows this screen cannot read`);
  return { denied: false, rows: report.rows as T[], readAt: new Date() };
}

export async function loadBlendReport(season: number, from: string | null, to: string | null): Promise<FieldReport<BlendReportRow>> {
  const { data, error } = await supabaseUntyped.rpc('get_field_blend_report', { p_season: season, p_from: from, p_to: to });
  if (isDenied(error)) return { denied: true, rows: [], readAt: new Date() };
  if (error) throw error;
  return readRows(assertRpcResult(data, 'get_field_blend_report'), 'get_field_blend_report', isBlendReportRow);
}
