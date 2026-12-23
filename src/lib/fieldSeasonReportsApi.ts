import { assertRpcResult, supabaseUntyped } from './db';
import { findUncountedFields, loadFinishedWork, markAddedFields, type UncountedField } from './fieldSeasonAcresChecks';

// Rows as get_field_season_acres_report (20270423140000) and get_field_blend_report (20270419180000) return them.

interface SeasonAcresProduct {
  product_name: string;
  /** Whole-pass amount; null when the pass has no usable tank rate. */
  quantity: number | null;
  unit: string | null;
  /** False on a mixed line. */
  customer_supplied: boolean | null;
  /** Sent only when CRX and the grower both supplied the product (20270502010000); customer_quantity is the grower's part. */
  mixed_sources?: boolean;
  customer_quantity?: number | null;
}

/** One sprayed field on one pass for one paying grower; a field split between growers gives one row each. */
export interface SeasonAcresRow {
  record_id: string;
  /** Null on an old entry with acres but no field. */
  record_field_id: string | null;
  application_date: string;
  job_id: string;
  job_number: string;
  grower_id: string;
  grower_name: string;
  field_id: string | null;
  field_name: string | null;
  note: string | null;
  acres: number;
  products: SeasonAcresProduct[];
  application_service_id: string | null;
  application_service_name: string | null;
  outside_vendor_id: string | null;
  outside_vendor_name: string | null;
  billed_by_crx: boolean;
}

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

const isSeasonAcresRow = (r: Loose) =>
  [r.record_id, r.job_id, r.job_number, r.grower_id, r.grower_name].every(isText) && isDay(r.application_date) && isAmount(r.acres)
  && [r.record_field_id, r.field_id, r.field_name, r.note, r.application_service_id, r.application_service_name, r.outside_vendor_id, r.outside_vendor_name].every(isTextOrNull)
  && typeof r.billed_by_crx === 'boolean'
  && listOf(r.products, (p) => isText(p.product_name) && (p.quantity === null || isAmount(p.quantity)) && isTextOrNull(p.unit)
    && (p.customer_supplied === null || typeof p.customer_supplied === 'boolean')
    && (p.mixed_sources === undefined || (p.mixed_sources === true && (p.customer_quantity === null || isAmount(p.customer_quantity)))));

const isBlendReportRow = (r: Loose) =>
  [r.load_id, r.vehicle_name, r.product_name, r.unit].every(isText) && isDay(r.load_date) && isAmount(r.amount)
  && isTextOrNull(r.sourced_from) && typeof r.customer_supplied === 'boolean'
  && listOf(r.jobs, (j) => [j.job_number, j.grower_id, j.grower_name].every(isText))
  && listOf(r.work, (w) => isDay(w.spray_date) && isText(w.job_number) && isTextOrNull(w.field_name) && isAmount(w.acres));

const isDenied = (error: { message?: string } | null) => !!error?.message?.includes('INSUFFICIENT_ROLE');

/** All or nothing: one row this screen cannot read fails the report, so a total is never quietly short. */
function readRows<T>(report: unknown, rpcName: string, isRow: (row: Loose) => boolean): FieldReport<T> {
  if (!isObject(report) || !listOf(report.rows, isRow)) throw new Error(`${rpcName} returned rows this screen cannot read`);
  return { denied: false, rows: report.rows as T[], readAt: new Date() };
}

export type SeasonAcresReport = FieldReport<SeasonAcresRow> & { uncounted: UncountedField[] };

export async function loadSeasonAcresReport(season: number): Promise<SeasonAcresReport> {
  const finished = await loadFinishedWork(season);
  const { data, error } = await supabaseUntyped.rpc('get_field_season_acres_report', { p_season: season });
  if (isDenied(error)) return { denied: true, rows: [], readAt: new Date(), uncounted: [] };
  if (error) throw error;
  const { rows, readAt } = readRows<SeasonAcresRow>(assertRpcResult(data, 'get_field_season_acres_report'), 'get_field_season_acres_report', isSeasonAcresRow);
  const [lines, uncounted] = await Promise.all([markAddedFields(rows), findUncountedFields(finished, rows)]);
  return { denied: false, rows: lines, readAt, uncounted };
}

export async function loadBlendReport(season: number, from: string | null, to: string | null): Promise<FieldReport<BlendReportRow>> {
  const { data, error } = await supabaseUntyped.rpc('get_field_blend_report', { p_season: season, p_from: from, p_to: to });
  if (isDenied(error)) return { denied: true, rows: [], readAt: new Date() };
  if (error) throw error;
  return readRows(assertRpcResult(data, 'get_field_blend_report'), 'get_field_blend_report', isBlendReportRow);
}
