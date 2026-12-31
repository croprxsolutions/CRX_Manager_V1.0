import { assertRpcResult, supabaseUntyped } from './db';

// Rows as get_field_season_acres_report and get_field_blend_report (both 20270504180000) return them. The database does the
// counting: this file only checks that every row can be read.

/** The service and the outside company saved on the job. */
export interface ServiceOf {
  application_service_id: string | null;
  application_service_name: string | null;
  outside_vendor_id: string | null;
  outside_vendor_name: string | null;
}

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

/** Acres that count: one field on one pass, or from Complete Job, for one paying grower. A split field has one row each. */
export interface SeasonAcresRow extends ServiceOf {
  /** complete_job: acres the job was finished with that no counted crew entry shows. */
  source: 'crew' | 'complete_job';
  record_id: string;
  /** The number the Record Book shows. Null for a pass that was not filed as a record. */
  record_number: string | null;
  application_date: string;
  job_number: string;
  /** Null when who pays is not known; grower_name then says why, and the acres are in no grower's total. */
  grower_id: string | null;
  grower_name: string;
  field_name: string | null;
  note: string | null;
  acres: number;
  products: SeasonAcresProduct[];
  billed_by_crx: boolean;
}

/** A crew pass that is in no total, whole, with the reason. */
export interface HeldPass extends ServiceOf {
  record_id: string;
  /** Its number in the Record Book; null when the pass is not filed. */
  record_number: string | null;
  application_date: string;
  job_id: string;
  job_number: string;
  /** The job's customer, not who pays. */
  customer_name: string;
  field_name: string | null;
  note: string | null;
  acres: number;
  /** office_filed_less: the job was finished with fewer acres for this field than the crew logged, and those count. */
  reason: 'job_open' | 'being_corrected' | 'possible_repeat' | 'no_field' | 'office_filed_less';
  may_repeat: boolean;
  /** Complete Job acres in the totals for this field, or for the whole job when either names no field. They may be the same acres. */
  completed_acres_in_totals: number;
}

/** Acres a filed blend ticket shows that its job does not show for the same field. In no total. */
export interface BlendOnlyAcres extends ServiceOf {
  /** may_be_job_acres: its job has acres in the totals, and they or the ticket name no field, so they may be the same acres. */
  reason: 'ticket_only' | 'may_be_job_acres';
  record_number: string;
  application_date: string;
  job_number: string | null;
  customer_name: string;
  field_name: string | null;
  acres: number;
}

/** Added up by the database from the rows: acres = growers + payer_not_known. */
export interface AcresTotals {
  acres: number;
  totals_by_grower: { grower_id: string; grower_name: string; acres: number }[];
  /** Counted acres in no grower's total, by the reason nobody is known to pay for them. */
  payer_not_known: { reason: string; acres: number }[];
}

/** One service flown or sprayed by CRX, or by one outside company. */
export type ServiceTotals = ServiceOf & AcresTotals;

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
/** Names people type. One saved as only spaces must not hide everyone else's lines. */
const isName = (v: unknown): v is string => typeof v === 'string';
const isIdOrNull = (v: unknown) => v === null || isText(v);
const isTextOrNull = (v: unknown) => v === null || typeof v === 'string';
const isAmount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const listOf = (v: unknown, ok: (item: Loose) => boolean) => Array.isArray(v) && v.every((item) => isObject(item) && ok(item));

const isService = (r: Loose) =>
  [r.application_service_id, r.application_service_name, r.outside_vendor_id, r.outside_vendor_name].every(isTextOrNull);

const isSeasonAcresRow = (r: Loose) =>
  [r.record_id, r.job_number].every(isText) && isName(r.grower_name) && isDay(r.application_date) && isAmount(r.acres) && isService(r)
  && [r.grower_id, r.record_number].every(isIdOrNull) && [r.field_name, r.note].every(isTextOrNull) && (r.source === 'crew' || r.source === 'complete_job')
  && typeof r.billed_by_crx === 'boolean'
  && listOf(r.products, (p) => isName(p.product_name) && (p.quantity === null || isAmount(p.quantity)) && isTextOrNull(p.unit)
    && (p.customer_supplied === null || typeof p.customer_supplied === 'boolean')
    && (p.mixed_sources === undefined || (p.mixed_sources === true && (p.customer_quantity === null || isAmount(p.customer_quantity)))));

const HELD_REASONS = ['job_open', 'being_corrected', 'possible_repeat', 'no_field', 'office_filed_less'];
const isHeldPass = (r: Loose) =>
  [r.record_id, r.job_id, r.job_number].every(isText) && isName(r.customer_name) && isDay(r.application_date) && isAmount(r.acres) && isService(r)
  && isIdOrNull(r.record_number) && [r.field_name, r.note].every(isTextOrNull) && HELD_REASONS.includes(r.reason as string)
  && typeof r.may_repeat === 'boolean' && isAmount(r.completed_acres_in_totals);

const isBlendOnlyAcres = (r: Loose) =>
  isText(r.record_number) && isName(r.customer_name) && isDay(r.application_date) && isAmount(r.acres) && isService(r)
  && [r.job_number, r.field_name].every(isTextOrNull) && (r.reason === 'ticket_only' || r.reason === 'may_be_job_acres');

const isTotals = (r: Loose) => isAmount(r.acres)
  && listOf(r.totals_by_grower, (g) => isText(g.grower_id) && isName(g.grower_name) && isAmount(g.acres))
  && listOf(r.payer_not_known, (u) => isText(u.reason) && isAmount(u.acres));

const isBlendReportRow = (r: Loose) =>
  [r.load_id, r.unit].every(isText) && [r.vehicle_name, r.product_name].every(isName) && isDay(r.load_date) && isAmount(r.amount)
  && isTextOrNull(r.sourced_from) && typeof r.customer_supplied === 'boolean'
  && listOf(r.jobs, (j) => [j.job_number, j.grower_id].every(isText) && isName(j.grower_name))
  && listOf(r.work, (w) => isDay(w.spray_date) && isText(w.job_number) && isTextOrNull(w.field_name) && isAmount(w.acres));

const isDenied = (error: { message?: string } | null) => !!error?.message?.includes('INSUFFICIENT_ROLE');

/** All or nothing: one row this screen cannot read fails the report, so a list is never quietly short. */
function readRows<T>(report: unknown, rpcName: string, isRow: (row: Loose) => boolean): FieldReport<T> {
  if (!isObject(report) || !listOf(report.rows, isRow)) throw new Error(`${rpcName} returned rows this screen cannot read`);
  return { denied: false, rows: report.rows as T[], readAt: new Date() };
}

export const NO_TOTALS: AcresTotals = { acres: 0, totals_by_grower: [], payer_not_known: [] };
export type SeasonAcresReport = FieldReport<SeasonAcresRow> & {
  held: HeldPass[];
  blendOnly: BlendOnlyAcres[];
  totals: AcresTotals;
  byService: ServiceTotals[];
};

export async function loadSeasonAcresReport(season: number): Promise<SeasonAcresReport> {
  const { data, error } = await supabaseUntyped.rpc('get_field_season_acres_report', { p_season: season });
  if (isDenied(error)) return { denied: true, rows: [], readAt: new Date(), held: [], blendOnly: [], totals: NO_TOTALS, byService: [] };
  if (error) throw error;
  const report: unknown = assertRpcResult(data, 'get_field_season_acres_report');
  const read = readRows<SeasonAcresRow>(report, 'get_field_season_acres_report', isSeasonAcresRow);
  // An answer without these lists is the older function, whose rows mix in work that is not settled.
  if (!isObject(report) || !listOf(report.held, isHeldPass) || !listOf(report.blend_only, isBlendOnlyAcres)
    || !isTotals(report) || !listOf(report.totals_by_service, (t) => isService(t) && isTotals(t))) {
    throw new Error('get_field_season_acres_report returned rows this screen cannot read');
  }
  return {
    ...read, held: report.held as HeldPass[], blendOnly: report.blend_only as BlendOnlyAcres[],
    totals: report as unknown as AcresTotals, byService: report.totals_by_service as ServiceTotals[],
  };
}

export async function loadBlendReport(season: number, from: string | null, to: string | null): Promise<FieldReport<BlendReportRow>> {
  const { data, error } = await supabaseUntyped.rpc('get_field_blend_report', { p_season: season, p_from: from, p_to: to });
  if (isDenied(error)) return { denied: true, rows: [], readAt: new Date() };
  if (error) throw error;
  return readRows(assertRpcResult(data, 'get_field_blend_report'), 'get_field_blend_report', isBlendReportRow);
}
