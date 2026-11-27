import { fetchAllRows, pageWithList } from './pagedRead';

export const FIELD_SOURCED_FROM_DB_READY = false;
const TODO_CONFIRM_JOB_STOCK_PATH_COLUMN = 'stock_path' as const;
const TODO_CONFIRM_JOB_CHEMICAL_SOURCE_VENDOR_COLUMN = 'source_vendor_id' as const;
const TODO_CONFIRM_JOB_CHEMICAL_SOURCE_SELECT = 'id, source_vendor_id';
const TODO_CONFIRM_GET_NEW_JOB_STOCK_PATH_RPC = 'get_new_job_stock_path' as const;
const TODO_CONFIRM_GET_FIELD_VENDOR_NAMES_RPC = 'get_field_vendor_names' as const;
const TODO_CONFIRM_FIELD_VENDOR_NAMES_ARGUMENT = 'p_vendor_ids' as const;
const TODO_CONFIRM_FIELD_VENDOR_NAMES_ID = 'id' as const;
const TODO_CONFIRM_FIELD_VENDOR_NAMES_NAME = 'name' as const;
const TODO_CONFIRM_FIELD_VENDOR_NAMES_ARCHIVED = 'archived' as const;
// The DB-ready round must surface these server error prefixes plainly.
export const TODO_CONFIRM_BATCH_CHEMICAL_SOURCE_INVALID_PREFIX = 'BATCH_CHEMICAL_SOURCE_INVALID' as const;
export const TODO_CONFIRM_BATCH_JOB_MUST_BE_BORN_OPEN_PREFIX = 'BATCH_JOB_MUST_BE_BORN_OPEN' as const;

export type JobStockPath = 'at_completion' | 'batch';

export interface JobStockPathRead {
  available: boolean;
  path: JobStockPath | null;
}

export function jobStockPathForSourcing(
  jobId: string | null | undefined,
  savedStockPath: JobStockPathRead,
  newJobStockPath: JobStockPathRead,
): JobStockPathRead {
  if (jobId) return savedStockPath;
  return newJobStockPath;
}

export interface JobSourceVendor {
  id: string;
  name: string;
  archived?: boolean;
}

export function jobSourceVendorLabel(vendor: JobSourceVendor | null | undefined): string | null {
  if (!vendor) return null;
  return vendor.archived ? `${vendor.name} (archived)` : vendor.name;
}

export interface JobChemicalSourcesRead {
  available: boolean;
  sourcesByChemicalId: Record<string, string | null>;
}

export function batchCustomerSuppliedLineNeedsVendor(
  stockPath: JobStockPathRead,
  customerSupplied: boolean,
  sourceVendorId: string | null | undefined,
): boolean {
  return stockPath.available && stockPath.path === 'batch' && customerSupplied && !sourceVendorId;
}

export function batchCustomerSuppliedLineVendorError(
  stockPath: JobStockPathRead,
  customerSupplied: boolean,
  sourceVendorId: string | null | undefined,
): string | null {
  return batchCustomerSuppliedLineNeedsVendor(stockPath, customerSupplied, sourceVendorId)
    ? 'choose a vendor for this customer-supplied line on a batch job'
    : null;
}

export function jobSupportsVendorSourcing(
  featureReady: boolean,
  isOffice: boolean,
  stockPath: JobStockPathRead,
): boolean {
  return featureReady && isOffice && stockPath.available && stockPath.path === 'batch';
}

export function isBatchVendorSourcedLine(
  featureReady: boolean,
  stockPath: JobStockPathRead,
  sourceVendorId: string | null | undefined,
): boolean {
  return jobSupportsVendorSourcing(featureReady, true, stockPath) && Boolean(sourceVendorId);
}

export function isJobChemicalNonBillable(
  featureReady: boolean,
  stockPath: JobStockPathRead,
  customerSupplied: boolean,
  sourceVendorId: string | null | undefined,
): boolean {
  return customerSupplied || isBatchVendorSourcedLine(featureReady, stockPath, sourceVendorId);
}

export function sourceReadBlocksJobSave(
  featureReady: boolean,
  isOffice: boolean,
  reads: {
    isNew: boolean;
    chemicalSourcesAvailable: boolean;
    stockPath: JobStockPathRead;
    vendorListAvailable: boolean;
  },
): boolean {
  if (!featureReady || !isOffice) return false;
  // Only a job known to be at_completion never carries vendor sources.
  if (reads.stockPath.available && reads.stockPath.path !== 'batch') return false;
  // A new job needs its path; any other job must not save without its saved sources,
  // because the payload would send source_vendor_id: null and wipe them.
  if (!reads.stockPath.available && reads.isNew) return true;
  return !reads.chemicalSourcesAvailable || (reads.stockPath.available && !reads.vendorListAvailable);
}

const unavailableStockPath: JobStockPathRead = { available: false, path: null };
const unavailableChemicalSources: JobChemicalSourcesRead = { available: false, sourcesByChemicalId: {} };

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export async function loadJobStockPath(jobId: string): Promise<JobStockPathRead> {
  try {
    const { supabaseUntyped } = await import('./db');
    const { data, error } = await supabaseUntyped
      .from('jobs')
      .select(TODO_CONFIRM_JOB_STOCK_PATH_COLUMN)
      .eq('id', jobId)
      .maybeSingle();
    const row = record(data);
    if (error || !row) return unavailableStockPath;
    const path = row[TODO_CONFIRM_JOB_STOCK_PATH_COLUMN];
    if (path === 'at_completion' || path === 'batch') return { available: true, path };
  } catch {
    return unavailableStockPath;
  }
  return unavailableStockPath;
}

/** Reads the field job's stock path for a new, unsaved office job. */
export async function loadNewJobStockPath(): Promise<JobStockPathRead> {
  try {
    const { assertRpcResult, supabaseUntyped } = await import('./db');
    // Keep the name explicit for the source inventory guard; the TODO constant
    // also names the provisional contract used when checking the reply.
    const { data, error } = await supabaseUntyped.rpc('get_new_job_stock_path');
    if (error) return unavailableStockPath;
    const path = assertRpcResult<unknown>(data, TODO_CONFIRM_GET_NEW_JOB_STOCK_PATH_RPC);
    if (path === 'at_completion' || path === 'batch') return { available: true, path };
  } catch {
    return unavailableStockPath;
  }
  return unavailableStockPath;
}

/** Reads the new column separately so a missing database migration never breaks the job load. */
export async function loadJobChemicalSources(jobId: string | null): Promise<JobChemicalSourcesRead> {
  try {
    const { supabaseUntyped } = await import('./db');
    let query = supabaseUntyped
      .from('job_chemicals')
      .select(TODO_CONFIRM_JOB_CHEMICAL_SOURCE_SELECT);
    query = jobId ? query.eq('job_id', jobId) : query.limit(0);
    const { data, error } = await query;
    if (error || !Array.isArray(data)) return unavailableChemicalSources;

    const sourcesByChemicalId: Record<string, string | null> = {};
    for (const value of data) {
      const row = record(value);
      if (!row || typeof row.id !== 'string') return unavailableChemicalSources;
      const vendorId = row[TODO_CONFIRM_JOB_CHEMICAL_SOURCE_VENDOR_COLUMN];
      if (vendorId !== null && (typeof vendorId !== 'string' || vendorId.length === 0)) return unavailableChemicalSources;
      sourcesByChemicalId[row.id] = vendorId;
    }
    return { available: true, sourcesByChemicalId };
  } catch {
    return unavailableChemicalSources;
  }
}

export async function loadActiveJobSourceVendors(): Promise<{ available: boolean; vendors: JobSourceVendor[] }> {
  try {
    const { supabaseUntyped } = await import('./db');
    const { data, error } = await fetchAllRows<Pick<JobSourceVendor, 'id' | 'name'>>((from, to) => pageWithList(
      supabaseUntyped
        .from('vendors')
        .select('id, name', { count: 'exact' })
        .is('deleted_at', null)
        .order('name')
        .order('id')
        .range(from, to),
    ));
    if (error || !data) return { available: false, vendors: [] };
    const vendors = data.flatMap((vendor) => typeof vendor.id === 'string' && typeof vendor.name === 'string'
      ? [{ id: vendor.id, name: vendor.name, archived: false }]
      : []);
    return { available: true, vendors };
  } catch {
    return { available: false, vendors: [] };
  }
}

export async function loadFieldVendorNames(
  vendorIds: readonly (string | null | undefined)[],
): Promise<{ available: boolean; vendors: JobSourceVendor[] }> {
  const uniqueVendorIds = [...new Set(vendorIds.filter((id): id is string => typeof id === 'string' && id.length > 0))];
  if (uniqueVendorIds.length === 0) return { available: true, vendors: [] };
  try {
    const { assertRpcResult, supabaseUntyped } = await import('./db');
    const { data, error } = await supabaseUntyped.rpc('get_field_vendor_names', {
      [TODO_CONFIRM_FIELD_VENDOR_NAMES_ARGUMENT]: uniqueVendorIds,
    });
    if (error) return { available: false, vendors: [] };
    const rows = assertRpcResult<unknown>(data, TODO_CONFIRM_GET_FIELD_VENDOR_NAMES_RPC);
    if (!Array.isArray(rows)) return { available: false, vendors: [] };
    const vendors = rows.flatMap((value) => {
      const row = record(value);
      const id = row?.[TODO_CONFIRM_FIELD_VENDOR_NAMES_ID];
      const name = row?.[TODO_CONFIRM_FIELD_VENDOR_NAMES_NAME];
      const archived = row?.[TODO_CONFIRM_FIELD_VENDOR_NAMES_ARCHIVED];
      if (typeof id !== 'string' || typeof name !== 'string' || typeof archived !== 'boolean') return [];
      return [{ id, name, archived }];
    });
    const returnedIds = new Set(vendors.map((vendor) => vendor.id));
    if (vendors.length !== rows.length
        || returnedIds.size !== uniqueVendorIds.length
        || uniqueVendorIds.some((id) => !returnedIds.has(id))) {
      return { available: false, vendors: [] };
    }
    return { available: true, vendors };
  } catch {
    return { available: false, vendors: [] };
  }
}

export async function loadJobVendorDisplayData(args: {
  sourceVendorIds: readonly (string | null | undefined)[];
  includeSourceVendors: boolean;
  outsideVendorId: unknown;
  includeOutsideVendor: boolean;
}): Promise<{
  available: boolean;
  sourceVendorIds: string[];
  sourceVendors: JobSourceVendor[];
  outsideVendorId: string | null;
  outsideCompanyName: string | null;
}> {
  const sourceVendorIds = args.includeSourceVendors
    ? [...new Set(args.sourceVendorIds.filter((id): id is string => typeof id === 'string' && id.length > 0))]
    : [];
  const outsideVendorId = args.includeOutsideVendor
    && typeof args.outsideVendorId === 'string'
    && args.outsideVendorId.length > 0
    ? args.outsideVendorId
    : null;
  const vendorIds = [...new Set([...sourceVendorIds, ...(outsideVendorId ? [outsideVendorId] : [])])];
  const read = await loadFieldVendorNames(vendorIds);
  return {
    available: read.available,
    sourceVendorIds,
    sourceVendors: read.available ? read.vendors.filter((vendor) => sourceVendorIds.includes(vendor.id)) : [],
    outsideVendorId,
    outsideCompanyName: read.available
      ? jobSourceVendorLabel(read.vendors.find((vendor) => vendor.id === outsideVendorId))
      : null,
  };
}
