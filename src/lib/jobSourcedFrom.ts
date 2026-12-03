import { fetchAllRows, pageWithList } from './pagedRead';

export const FIELD_SOURCED_FROM_DB_READY = false;
const TODO_CONFIRM_JOB_STOCK_PATH_COLUMN = 'stock_path' as const;
const TODO_CONFIRM_JOB_CHEMICAL_SOURCE_VENDOR_COLUMN = 'source_vendor_id' as const;
const TODO_CONFIRM_JOB_CHEMICAL_SOURCE_SELECT = 'id, source_vendor_id';
// vendors.is_customer_source arrives with #2769: named here, like the columns above, until then.
const TODO_CONFIRM_VENDOR_SOURCE_SELECT = 'id, name, is_customer_source';
export const TODO_CONFIRM_FIELD_BATCH_STOCK_SETTING_KEY = 'field_batch_stock_enabled' as const;
// The DB-ready round must surface these server error prefixes plainly.
export const TODO_CONFIRM_BATCH_CHEMICAL_SOURCE_INVALID_PREFIX = 'BATCH_CHEMICAL_SOURCE_INVALID' as const;
export const TODO_CONFIRM_BATCH_JOB_MUST_BE_BORN_OPEN_PREFIX = 'BATCH_JOB_MUST_BE_BORN_OPEN' as const;

export type JobStockPath = 'at_completion' | 'batch';

export interface JobStockPathRead {
  available: boolean;
  path: JobStockPath | null;
}

export function jobStockPathFromFieldBatchSetting(settingValue: string | null | undefined): JobStockPath {
  return settingValue === 'true' ? 'batch' : 'at_completion';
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
  inactive?: boolean;
  /** vendors.is_customer_source: the one protected "Customer" vendor. */
  isCustomerSource?: boolean;
}

export interface JobChemicalSourcesRead {
  available: boolean;
  sourcesByChemicalId: Record<string, string | null>;
}

/**
 * On a batch job the vendor picked decides who pays (Mason, 2026-12-02): vendor "Customer" is
 * customer supplied ($0); CRX stock or any other vendor bills. Mirrors batch save_job and the
 * job_chemicals source trigger (20270413210000), which overwrite the tick the same way.
 * null = a vendor id not in the list, so the line's own tick stands.
 */
export function customerSuppliedFromSourceVendor(
  sourceVendorId: string | null | undefined,
  vendors: JobSourceVendor[],
): boolean | null {
  if (!sourceVendorId) return false;
  const vendor = vendors.find((v) => v.id === sourceVendorId);
  return vendor ? vendor.isCustomerSource === true : null;
}

export function jobSupportsVendorSourcing(
  featureReady: boolean,
  isOffice: boolean,
  stockPath: JobStockPathRead,
): boolean {
  return featureReady && isOffice && stockPath.available && stockPath.path === 'batch';
}

export function sourceReadBlocksJobSave(
  featureReady: boolean,
  isOffice: boolean,
  reads: {
    chemicalSourcesAvailable: boolean;
    stockPath: JobStockPathRead;
    vendorListAvailable: boolean;
  },
): boolean {
  return featureReady && isOffice && (
    !reads.chemicalSourcesAvailable
    || !reads.stockPath.available
    || (reads.stockPath.available && reads.stockPath.path === 'batch' && !reads.vendorListAvailable)
  );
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
      if (vendorId !== null && typeof vendorId !== 'string') return unavailableChemicalSources;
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
    const { data, error } = await fetchAllRows<{ id: unknown; name: unknown; is_customer_source?: unknown }>((from, to) => pageWithList(
      supabaseUntyped
        .from('vendors')
        .select(TODO_CONFIRM_VENDOR_SOURCE_SELECT, { count: 'exact' })
        .is('deleted_at', null)
        .order('name')
        .order('id')
        .range(from, to),
    ));
    if (error || !data) return { available: false, vendors: [] };
    const vendors = data.flatMap((vendor) => (typeof vendor.id === 'string' && typeof vendor.name === 'string'
      ? [{ id: vendor.id, name: vendor.name, isCustomerSource: vendor.is_customer_source === true }]
      : []));
    return { available: true, vendors };
  } catch {
    return { available: false, vendors: [] };
  }
}

export async function loadSavedJobSourceVendors(vendorIds: string[]): Promise<JobSourceVendor[]> {
  if (vendorIds.length === 0) return [];
  try {
    const { supabaseUntyped } = await import('./db');
    const { data, error } = await supabaseUntyped
      .from('vendors')
      .select(`${TODO_CONFIRM_VENDOR_SOURCE_SELECT}, deleted_at`)
      .in('id', vendorIds);
    if (error || !Array.isArray(data)) return [];
    return data.flatMap((value) => {
      const row = record(value);
      if (!row || typeof row.id !== 'string' || typeof row.name !== 'string') return [];
      return [{ id: row.id, name: row.name, inactive: row.deleted_at != null, isCustomerSource: row.is_customer_source === true }];
    });
  } catch {
    return [];
  }
}
