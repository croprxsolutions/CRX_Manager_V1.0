import { assertRpcResult, supabaseUntyped } from './db';
import { fetchAllRows, pageWithList } from './pagedRead';

// Set true after the field reports database functions are deployed.
export const FIELD_SEASON_REPORTS_DB_READY = false;

export interface SeasonAcresProduct {
  productId: string;
  name: string;
  amount: number;
  unit: string;
}

export interface SeasonAcresReportRow {
  workEntryId: string;
  sprayDate: string;
  jobId: string;
  jobNumber: string | null;
  customerId: string;
  customerName: string;
  fieldId: string;
  fieldName: string;
  acres: number | string;
  acresHundredths: bigint;
  products: SeasonAcresProduct[];
  applicationServiceId: string | null;
  serviceName: string | null;
  billsCustomer: boolean;
  outsideVendorName: string | null;
}

export interface BlendReportJob {
  jobId: string;
  jobNumber: string | null;
  customerName: string;
}

export interface BlendReportRow {
  loadId: string;
  loadInputId: string;
  confirmedAt: string;
  vehicleName: string | null;
  jobs: BlendReportJob[];
  productId: string;
  productName: string;
  amount: number;
  unit: string;
  sourceVendorId: string | null;
  sourceVendorName: string | null;
  linkedWorkCount: number;
}

export type ReportReadResult<T> =
  | { status: 'available'; rows: T[]; skippedCount: number }
  | { status: 'unavailable'; rows: []; skippedCount: 0 };

type ReportRpcRow = Record<string, unknown>;

// TODO_CONFIRM
const TODO_CONFIRM_BLEND_LOAD_INPUT_ID_KEY = 'load_input_id';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function nullableString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return nonEmptyString(value);
}

function finiteNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function finiteNonNegativeNumber(value: unknown): number | null {
  const parsed = finiteNumber(value);
  return parsed !== null && parsed >= 0 ? parsed : null;
}

function finiteNonNegativeDecimal(value: unknown): number | string | null {
  const parsed = finiteNumber(value);
  return parsed !== null && parsed >= 0 && (typeof value === 'number' || typeof value === 'string') ? value : null;
}

function acresToHundredths(value: number | string): bigint | null {
  const match = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(String(value));
  if (!match) return null;

  const whole = match[2] ?? '0';
  const fraction = match[3] ?? match[4] ?? '';
  const digits = BigInt(`${whole}${fraction}`);
  if (digits === 0n) return 0n;
  const hundredthsScale = Number(match[5] ?? 0) - fraction.length + 2;
  const sign = match[1] === '-' ? -1n : 1n;
  if (!Number.isSafeInteger(hundredthsScale)) return hundredthsScale < 0 ? 0n : null;
  if (hundredthsScale >= 0) return sign * digits * 10n ** BigInt(hundredthsScale);

  const divisorPower = -hundredthsScale;
  if (divisorPower > digits.toString().length) return 0n;
  const divisor = 10n ** BigInt(divisorPower);
  const quotient = digits / divisor;
  const remainder = digits % divisor;
  return sign * (quotient + (remainder * 2n >= divisor ? 1n : 0n));
}

function parseAcres(value: unknown): { acres: number | string; acresHundredths: bigint } | null {
  const acres = finiteNonNegativeDecimal(value);
  if (acres === null) return null;
  const acresHundredths = acresToHundredths(acres);
  return acresHundredths === null ? null : { acres, acresHundredths };
}

export function isMissingRpc(error: unknown, rpcName: string, dbReady = FIELD_SEASON_REPORTS_DB_READY): boolean {
  if (dbReady) return false;
  if (!isRecord(error)) return false;
  if (error.code === 'PGRST202') return true;
  return error.code === '42883' && typeof error.message === 'string' && error.message.toLowerCase().includes(rpcName.toLowerCase());
}

function readRows<T>(
  value: unknown,
  parseRow: (row: Record<string, unknown>) => T | null,
): { rows: T[]; skippedCount: number } {
  if (!Array.isArray(value)) return { rows: [], skippedCount: 0 };
  let skippedCount = 0;
  const rows = value.flatMap((item) => {
    if (!isRecord(item)) {
      skippedCount += 1;
      return [];
    }
    const parsed = parseRow(item);
    if (!parsed) skippedCount += 1;
    return parsed ? [parsed] : [];
  });
  return { rows, skippedCount };
}

function parseSeasonProduct(value: unknown): SeasonAcresProduct | null {
  if (!isRecord(value)) return null;
  const productId = nonEmptyString(value.product_id);
  const name = nonEmptyString(value.name);
  const amount = finiteNonNegativeNumber(value.amount);
  const unit = nonEmptyString(value.unit);
  if (!productId || !name || amount === null || !unit) return null;
  return { productId, name, amount, unit };
}

function parseSeasonAcresRow(row: Record<string, unknown>): SeasonAcresReportRow | null {
  const workEntryId = nonEmptyString(row.work_entry_id);
  const sprayDate = nonEmptyString(row.spray_date);
  const jobId = nonEmptyString(row.job_id);
  const customerId = nonEmptyString(row.customer_id);
  const customerName = nonEmptyString(row.customer_name);
  const fieldId = nonEmptyString(row.field_id);
  const fieldName = nonEmptyString(row.field_name);
  const parsedAcres = parseAcres(row.acres);
  const applicationServiceId = nullableString(row.application_service_id);
  const serviceName = nullableString(row.service_name);
  if (
    !workEntryId || !sprayDate || !jobId || !customerId || !customerName || !fieldId || !fieldName ||
    !parsedAcres || row.application_service_id === undefined ||
    (row.application_service_id !== null && !applicationServiceId) ||
    (row.service_name !== null && row.service_name !== undefined && !serviceName) ||
    (applicationServiceId !== null && !serviceName) ||
    typeof row.bills_customer !== 'boolean' ||
    !Array.isArray(row.products)
  ) return null;

  const products = row.products.map(parseSeasonProduct);
  if (products.some((product) => product === null)) return null;
  return {
    workEntryId,
    sprayDate,
    jobId,
    jobNumber: nullableString(row.job_number),
    customerId,
    customerName,
    fieldId,
    fieldName,
    acres: parsedAcres.acres,
    acresHundredths: parsedAcres.acresHundredths,
    products: products.filter((product): product is SeasonAcresProduct => product !== null),
    applicationServiceId,
    serviceName,
    billsCustomer: row.bills_customer,
    outsideVendorName: nullableString(row.outside_vendor_name),
  };
}

function parseBlendJob(value: unknown): BlendReportJob | null {
  if (!isRecord(value)) return null;
  const jobId = nonEmptyString(value.job_id);
  const customerName = nonEmptyString(value.customer_name);
  if (!jobId || !customerName) return null;
  return { jobId, jobNumber: nullableString(value.job_number), customerName };
}

function parseBlendReportRow(row: Record<string, unknown>): BlendReportRow | null {
  const loadId = nonEmptyString(row.load_id);
  const loadInputId = nonEmptyString(row[TODO_CONFIRM_BLEND_LOAD_INPUT_ID_KEY]);
  const confirmedAt = nonEmptyString(row.confirmed_at);
  const productId = nonEmptyString(row.product_id);
  const productName = nonEmptyString(row.product_name);
  const amount = finiteNonNegativeNumber(row.amount);
  const unit = nonEmptyString(row.unit);
  const linkedWorkCount = finiteNumber(row.linked_work_count);
  if (
    !loadId || !loadInputId || !confirmedAt || Number.isNaN(Date.parse(confirmedAt)) || !productId || !productName || amount === null || !unit ||
    !Array.isArray(row.jobs) || linkedWorkCount === null || !Number.isInteger(linkedWorkCount) || linkedWorkCount < 0 ||
    (row.source_vendor_id !== null && !nonEmptyString(row.source_vendor_id))
  ) return null;

  const jobs = row.jobs.map(parseBlendJob);
  if (jobs.some((job) => job === null)) return null;
  return {
    loadId,
    loadInputId,
    confirmedAt,
    vehicleName: nullableString(row.vehicle_name),
    jobs: jobs.filter((job): job is BlendReportJob => job !== null),
    productId,
    productName,
    amount,
    unit,
    sourceVendorId: row.source_vendor_id === null ? null : nonEmptyString(row.source_vendor_id),
    sourceVendorName: nullableString(row.source_vendor_name),
    linkedWorkCount,
  };
}

function finishReport<T>(
  result: { data: unknown; error: unknown },
  rpcName: string,
  parseRow: (row: Record<string, unknown>) => T | null,
  assertResult: (data: unknown) => unknown,
): ReportReadResult<T> {
  const { data, error } = result;
  if (error) {
    if (isMissingRpc(error, rpcName)) return { status: 'unavailable', rows: [], skippedCount: 0 };
    throw error;
  }
  const rows = assertResult(data);
  return { status: 'available', ...readRows(rows, parseRow) };
}

export async function loadSeasonAcresReport(
  season: number,
  applicationServiceId: string | null = null,
): Promise<ReportReadResult<SeasonAcresReportRow>> {
  // Unique sort keys agreed with the field database lane, so pages never skip or repeat a row.
  const { data, error } = await fetchAllRows<ReportRpcRow>((from, to) =>
    pageWithList(
      supabaseUntyped.rpc('field_season_acres_report', {
        p_season: season,
        p_application_service_id: applicationServiceId,
      }, { count: 'exact' })
        .order('spray_date', { ascending: true })
        .order('work_entry_id', { ascending: true })
        .range(from, to),
    ).then((page) => {
      if (!page.error && typeof page.count !== 'number') {
        return { data: null, error: { message: 'The report total could not be confirmed.' }, count: null };
      }
      return page;
    }),
  );
  return finishReport(
    { data, error },
    'field_season_acres_report',
    parseSeasonAcresRow,
    (result) => assertRpcResult<unknown>(result, 'field_season_acres_report'),
  );
}

export async function loadBlendReport(
  season: number,
  from: string | null = null,
  to: string | null = null,
): Promise<ReportReadResult<BlendReportRow>> {
  // Unique sort keys agreed with the field database lane, so pages never skip or repeat a row.
  const { data, error } = await fetchAllRows<ReportRpcRow>((fromRow, toRow) =>
    pageWithList(
      supabaseUntyped.rpc('field_blend_report', {
        p_season: season,
        p_from: from,
        p_to: to,
      }, { count: 'exact' })
        .order('confirmed_at', { ascending: true })
        .order('load_id', { ascending: true })
        .order('product_id', { ascending: true })
        .order('source_vendor_id', { ascending: true })
        .order(TODO_CONFIRM_BLEND_LOAD_INPUT_ID_KEY, { ascending: true })
        .range(fromRow, toRow),
    ).then((page) => {
      if (!page.error && typeof page.count !== 'number') {
        return { data: null, error: { message: 'The report total could not be confirmed.' }, count: null };
      }
      return page;
    }),
  );
  return finishReport(
    { data, error },
    'field_blend_report',
    parseBlendReportRow,
    (result) => assertRpcResult<unknown>(result, 'field_blend_report'),
  );
}
