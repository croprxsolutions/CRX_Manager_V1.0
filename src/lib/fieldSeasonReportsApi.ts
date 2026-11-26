import { assertRpcResult, supabaseUntyped } from './db';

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
  acres: number;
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

const TODO_CONFIRM_FIELD_SEASON_ACRES_REPORT_RPC = 'field_season_acres_report';
const TODO_CONFIRM_FIELD_BLEND_REPORT_RPC = 'field_blend_report';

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

function isMissingRpc(error: unknown): boolean {
  if (!isRecord(error)) return false;
  return error.code === 'PGRST202' || error.code === '42883';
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
  const acres = finiteNonNegativeNumber(row.acres);
  const applicationServiceId = nullableString(row.application_service_id);
  const serviceName = nullableString(row.service_name);
  if (
    !workEntryId || !sprayDate || !jobId || !customerId || !customerName || !fieldId || !fieldName ||
    acres === null || row.application_service_id === undefined ||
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
    acres,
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
  const confirmedAt = nonEmptyString(row.confirmed_at);
  const productId = nonEmptyString(row.product_id);
  const productName = nonEmptyString(row.product_name);
  const amount = finiteNonNegativeNumber(row.amount);
  const unit = nonEmptyString(row.unit);
  const linkedWorkCount = finiteNumber(row.linked_work_count);
  if (
    !loadId || !confirmedAt || Number.isNaN(Date.parse(confirmedAt)) || !productId || !productName || amount === null || !unit ||
    !Array.isArray(row.jobs) || linkedWorkCount === null || !Number.isInteger(linkedWorkCount) || linkedWorkCount < 0
  ) return null;

  const jobs = row.jobs.map(parseBlendJob);
  if (jobs.some((job) => job === null)) return null;
  return {
    loadId,
    confirmedAt,
    vehicleName: nullableString(row.vehicle_name),
    jobs: jobs.filter((job): job is BlendReportJob => job !== null),
    productId,
    productName,
    amount,
    unit,
    sourceVendorId: nullableString(row.source_vendor_id),
    sourceVendorName: nullableString(row.source_vendor_name),
    linkedWorkCount,
  };
}

async function callReport<T>(
  rpcName: string,
  args: Record<string, unknown>,
  parseRow: (row: Record<string, unknown>) => T | null,
): Promise<ReportReadResult<T>> {
  const { data, error } = await supabaseUntyped.rpc(rpcName, args);
  if (error) {
    if (isMissingRpc(error)) return { status: 'unavailable', rows: [], skippedCount: 0 };
    throw error;
  }
  const rows = assertRpcResult<unknown>(data, rpcName);
  return { status: 'available', ...readRows(rows, parseRow) };
}

export function loadSeasonAcresReport(
  season: number,
  applicationServiceId: string | null = null,
): Promise<ReportReadResult<SeasonAcresReportRow>> {
  return callReport(
    TODO_CONFIRM_FIELD_SEASON_ACRES_REPORT_RPC,
    { p_season: season, p_application_service_id: applicationServiceId },
    parseSeasonAcresRow,
  );
}

export function loadBlendReport(
  season: number,
  from: string | null = null,
  to: string | null = null,
): Promise<ReportReadResult<BlendReportRow>> {
  return callReport(
    TODO_CONFIRM_FIELD_BLEND_REPORT_RPC,
    { p_season: season, p_from: from, p_to: to },
    parseBlendReportRow,
  );
}
