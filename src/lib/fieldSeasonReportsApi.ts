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
  fieldId: string | null;
  fieldName: string;
  note: string | null;
  acres: number | string;
  acresHundredths: bigint;
  products: SeasonAcresProduct[];
  applicationServiceId: string | null;
  serviceName: string | null;
  billsCustomer: boolean;
  outsideVendorId: string | null;
  outsideVendorName: string | null;
}

export interface BlendReportJob {
  jobId: string;
  jobNumber: string | null;
  customerId: string;
  customerName: string;
}

export interface BlendReportLinkedWork {
  workEntryId: string;
  fieldName: string | null;
  sprayDate: string;
}

export interface BlendReportRow {
  loadId: string;
  loadInputId: string;
  confirmedAt: string;
  vehicleName: string | null;
  jobs: BlendReportJob[];
  linkedWork: BlendReportLinkedWork[];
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
const TODO_CONFIRM_BLEND_LINKED_WORK_KEY = 'linked_work';
const TODO_CONFIRM_LINKED_WORK_ENTRY_ID_KEY = 'work_entry_id';
const TODO_CONFIRM_LINKED_WORK_FIELD_NAME_KEY = 'field_name';
const TODO_CONFIRM_LINKED_WORK_SPRAY_DATE_KEY = 'spray_date';
const TODO_CONFIRM_SEASON_ACRES_NOTE_KEY = 'note';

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

type ExactAcres = { coefficient: bigint; scale: number };

function parseExactAcres(value: number | string): ExactAcres | null {
  const match = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(String(value));
  if (!match) return null;

  const whole = match[2] ?? '0';
  const fraction = match[3] ?? match[4] ?? '';
  let coefficient = BigInt(`${whole}${fraction}`);
  if (match[1] === '-') coefficient *= -1n;
  let scale = fraction.length - Number(match[5] ?? 0);
  if (!Number.isSafeInteger(scale)) return null;
  if (scale < 0) {
    coefficient *= 10n ** BigInt(-scale);
    scale = 0;
  }
  while (scale > 0 && coefficient % 10n === 0n) {
    coefficient /= 10n;
    scale -= 1;
  }
  return { coefficient, scale };
}

function exactAcresToHundredths({ coefficient, scale }: ExactAcres): bigint {
  if (scale <= 2) return coefficient * 10n ** BigInt(2 - scale);
  const divisorPower = scale - 2;
  if (divisorPower > coefficient.toString().length) return 0n;
  const divisor = 10n ** BigInt(divisorPower);
  const quotient = coefficient / divisor;
  const remainder = coefficient % divisor;
  return quotient + (remainder * 2n >= divisor ? 1n : 0n);
}

function acresToHundredths(value: number | string): bigint | null {
  const exact = parseExactAcres(value);
  return exact ? exactAcresToHundredths(exact) : null;
}

export function sumExactAcresToHundredths(values: readonly (number | string)[]): bigint {
  const exactValues = values.map(parseExactAcres);
  if (exactValues.some((value) => value === null)) return 0n;
  const exact = exactValues.filter((value): value is ExactAcres => value !== null);
  if (exact.length === 0) return 0n;
  const scale = exact.reduce((maximum, value) => Math.max(maximum, value.scale), 0);
  const coefficient = exact.reduce(
    (total, value) => total + value.coefficient * 10n ** BigInt(scale - value.scale),
    0n,
  );
  return exactAcresToHundredths({ coefficient, scale });
}

function isValidReportDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function reportDateRangeError(from: string, to: string): string | null {
  const hasInvalidDate = (from !== '' && !isValidReportDate(from)) || (to !== '' && !isValidReportDate(to));
  return hasInvalidDate || (from !== '' && to !== '' && from > to)
    ? 'From must be on or before To.'
    : null;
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
  uniqueKey?: (row: Record<string, unknown>) => string | null,
): { rows: T[]; skippedCount: number } {
  if (!Array.isArray(value)) return { rows: [], skippedCount: 0 };
  let skippedCount = 0;
  const rows: T[] = [];
  const seenKeys = new Set<string>();
  for (const item of value) {
    if (!isRecord(item)) {
      skippedCount += 1;
      continue;
    }
    const key = uniqueKey?.(item);
    if (key !== undefined && key !== null) {
      if (seenKeys.has(key)) {
        skippedCount += 1;
        continue;
      }
      seenKeys.add(key);
    }
    const parsed = parseRow(item);
    if (!parsed) {
      skippedCount += 1;
      continue;
    }
    rows.push(parsed);
  }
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

function hasRequiredText<T extends Record<string, string | null>>(
  values: T,
): values is T & { [K in keyof T]: string } {
  return Object.values(values).every((value) => value !== null);
}

function isNullOrNonEmptyString(value: unknown): boolean {
  return value === null || nonEmptyString(value) !== null;
}

function optionalNote(value: unknown): { valid: boolean; note: string | null } {
  if (value === null || value === undefined) return { valid: true, note: null };
  if (typeof value !== 'string') return { valid: false, note: null };
  return { valid: true, note: nonEmptyString(value) };
}

function hasValidServiceFields(
  row: Record<string, unknown>,
  applicationServiceId: string | null,
  serviceName: string | null,
): boolean {
  const hasValidId = row.application_service_id === null || applicationServiceId !== null;
  const hasValidName = row.service_name === null || row.service_name === undefined || serviceName !== null;
  const requiresName = applicationServiceId === null || serviceName !== null;
  return row.application_service_id !== undefined && hasValidId && hasValidName && requiresName;
}

function parseSeasonAcresRow(row: Record<string, unknown>): SeasonAcresReportRow | null {
  const workEntryId = nonEmptyString(row.work_entry_id);
  const sprayDate = nonEmptyString(row.spray_date);
  const jobId = nonEmptyString(row.job_id);
  const customerId = nonEmptyString(row.customer_id);
  const customerName = nonEmptyString(row.customer_name);
  const fieldId = row.field_id === null ? null : nonEmptyString(row.field_id);
  const rawFieldName = row.field_name === null ? null : nonEmptyString(row.field_name);
  const note = optionalNote(row[TODO_CONFIRM_SEASON_ACRES_NOTE_KEY]);
  const parsedAcres = parseAcres(row.acres);
  const applicationServiceId = nullableString(row.application_service_id);
  const serviceName = nullableString(row.service_name);
  const outsideVendorId = row.outside_vendor_id === null ? null : nonEmptyString(row.outside_vendor_id);
  const requiredText = { workEntryId, sprayDate, jobId, customerId, customerName };
  if (
    !hasRequiredText(requiredText) ||
    !sprayDate || !isValidReportDate(sprayDate) ||
    !isNullOrNonEmptyString(row.field_id) || !isNullOrNonEmptyString(row.field_name) ||
    (fieldId !== null && rawFieldName === null) || !note.valid ||
    !parsedAcres || !hasValidServiceFields(row, applicationServiceId, serviceName) ||
    !isNullOrNonEmptyString(row.outside_vendor_id) ||
    typeof row.bills_customer !== 'boolean' ||
    !Array.isArray(row.products)
  ) return null;

  const products = row.products.map(parseSeasonProduct);
  if (products.some((product) => product === null)) return null;
  return {
    ...requiredText,
    jobNumber: nullableString(row.job_number),
    fieldId,
    fieldName: fieldId === null ? 'Field not assigned yet' : rawFieldName!,
    note: note.note,
    acres: parsedAcres.acres,
    acresHundredths: parsedAcres.acresHundredths,
    products: products.filter((product): product is SeasonAcresProduct => product !== null),
    applicationServiceId,
    serviceName,
    billsCustomer: row.bills_customer,
    outsideVendorId,
    outsideVendorName: nullableString(row.outside_vendor_name),
  };
}

function parseBlendJob(value: unknown): BlendReportJob | null {
  if (!isRecord(value)) return null;
  const jobId = nonEmptyString(value.job_id);
  const customerId = nonEmptyString(value.customer_id);
  const customerName = nonEmptyString(value.customer_name);
  if (!jobId || !customerId || !customerName) return null;
  return { jobId, jobNumber: nullableString(value.job_number), customerId, customerName };
}

function parseBlendLinkedWork(value: unknown): BlendReportLinkedWork | null {
  if (!isRecord(value)) return null;
  const workEntryId = nonEmptyString(value[TODO_CONFIRM_LINKED_WORK_ENTRY_ID_KEY]);
  const sprayDate = nonEmptyString(value[TODO_CONFIRM_LINKED_WORK_SPRAY_DATE_KEY]);
  const rawFieldName = value[TODO_CONFIRM_LINKED_WORK_FIELD_NAME_KEY];
  const fieldName = rawFieldName === null ? null : nonEmptyString(rawFieldName);
  if (!workEntryId || !sprayDate || !isValidReportDate(sprayDate) || (rawFieldName !== null && fieldName === null)) return null;
  return { workEntryId, fieldName, sprayDate };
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
    !Array.isArray(row.jobs) || !Array.isArray(row[TODO_CONFIRM_BLEND_LINKED_WORK_KEY]) || linkedWorkCount === null || !Number.isInteger(linkedWorkCount) || linkedWorkCount < 0 ||
    (row.source_vendor_id !== null && !nonEmptyString(row.source_vendor_id))
  ) return null;

  const jobs = row.jobs.map(parseBlendJob);
  const linkedWork = (row[TODO_CONFIRM_BLEND_LINKED_WORK_KEY] as unknown[]).map(parseBlendLinkedWork);
  if (
    jobs.some((job) => job === null) ||
    linkedWork.some((entry) => entry === null) ||
    linkedWorkCount !== linkedWork.length
  ) return null;
  return {
    loadId,
    loadInputId,
    confirmedAt,
    vehicleName: nullableString(row.vehicle_name),
    jobs: jobs.filter((job): job is BlendReportJob => job !== null),
    linkedWork: linkedWork.filter((entry): entry is BlendReportLinkedWork => entry !== null),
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
  uniqueKey?: (row: Record<string, unknown>) => string | null,
): ReportReadResult<T> {
  const { data, error } = result;
  if (error) {
    if (isMissingRpc(error, rpcName)) return { status: 'unavailable', rows: [], skippedCount: 0 };
    throw error;
  }
  const rows = assertResult(data);
  return { status: 'available', ...readRows(rows, parseRow, uniqueKey) };
}

export async function loadSeasonAcresReport(
  season: number,
  applicationServiceId: string | null = null,
): Promise<ReportReadResult<SeasonAcresReportRow>> {
  // Unique sort keys agreed with the field database lane, so pages never skip or repeat a row.
  const { data, error } = await fetchAllRows<ReportRpcRow>((from, to) =>
    pageWithList<ReportRpcRow>(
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
    (row) => nonEmptyString(row.work_entry_id),
  );
}

export async function loadBlendReport(
  season: number,
  from: string | null = null,
  to: string | null = null,
): Promise<ReportReadResult<BlendReportRow>> {
  // Unique sort keys agreed with the field database lane, so pages never skip or repeat a row.
  const { data, error } = await fetchAllRows<ReportRpcRow>((fromRow, toRow) =>
    pageWithList<ReportRpcRow>(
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
