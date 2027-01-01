import { assertRpcResult, supabaseUntyped } from './db';
import { fetchAllRows, fetchAllRowsForIds, pageWithList } from './pagedRead';

// On since the service screens shipped: the columns and RPC arguments are in 20270419180000.
export const APPLICATION_SERVICE_BILLING_DB_READY = true;

export const BILLS_CUSTOMER_COLUMN = 'bills_customer';
export const OUTSIDE_VENDOR_ID_COLUMN = 'outside_vendor_id';
const BILLS_CUSTOMER_RPC_ARGUMENT = 'p_bills_customer';
const OUTSIDE_VENDOR_ID_RPC_ARGUMENT = 'p_outside_vendor_id';
const CLEAR_OUTSIDE_VENDOR_RPC_ARGUMENT = 'p_clear_outside_vendor';

const APPLICATION_SERVICE_BILLING_COLUMNS = [
  'id',
  BILLS_CUSTOMER_COLUMN,
  OUTSIDE_VENDOR_ID_COLUMN,
  'outside_vendor:vendors(name)',
].join(', ');

export interface ApplicationServiceBillingWrite {
  billsCustomer: boolean | null;
  outsideVendorId?: string | null;
  clearOutsideVendor?: boolean;
}

export interface ApplicationServiceBillingRow {
  serviceId: string;
  billsCustomer: boolean;
  outsideVendorId: string | null;
  outsideVendorName: string | null;
}

export interface ApplicationServiceBillingRead {
  available: boolean;
  byServiceId: Map<string, ApplicationServiceBillingRow>;
}

export interface ApplicationServiceVendorChoice {
  id: string;
  name: string;
}

export interface ApplicationServiceSaveArgs {
  p_name: string;
  p_default_rate_per_acre_cents: number;
  p_is_active: boolean;
  p_sort_order: number;
  p_vehicle_id: string | null;
  p_cost_per_acre_cents: number | null;
  p_service_id: string | null;
  /** The version the form was opened on; the database refuses the save when the service changed since. Edits only. */
  p_expected_updated_at?: string;
}

export interface ApplicationServiceSaveResult {
  success: boolean;
  service_id: string;
  created: boolean;
  /** Missing only on a repeated answer saved before 20270506170000. */
  updated_at?: string;
}

function rowsFrom(value: unknown): Record<string, unknown>[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter((row): row is Record<string, unknown> => row !== null && typeof row === 'object');
}

function parseBillingRow(value: Record<string, unknown>): ApplicationServiceBillingRow | null {
  const outsideVendorId = value[OUTSIDE_VENDOR_ID_COLUMN];
  const outsideVendor = value.outside_vendor;
  const vendor = outsideVendor !== null && typeof outsideVendor === 'object'
    ? outsideVendor as Record<string, unknown>
    : null;
  if (
    typeof value.id !== 'string'
    || typeof value[BILLS_CUSTOMER_COLUMN] !== 'boolean'
    || (outsideVendorId !== null && typeof outsideVendorId !== 'string')
  ) return null;

  return {
    serviceId: value.id,
    billsCustomer: value[BILLS_CUSTOMER_COLUMN] as boolean,
    outsideVendorId: typeof outsideVendorId === 'string' ? outsideVendorId : null,
    outsideVendorName: typeof vendor?.name === 'string' ? vendor.name : null,
  };
}

export async function readApplicationServiceBilling(
  serviceIds: string[],
): Promise<ApplicationServiceBillingRead> {
  const uniqueServiceIds = [...new Set(serviceIds)];
  if (uniqueServiceIds.length === 0) return { available: true, byServiceId: new Map() };

  let data: unknown;
  let error: unknown;
  try {
    const result = await fetchAllRowsForIds(
      uniqueServiceIds,
      (idChunk, from, to) => pageWithList(supabaseUntyped
        .from('application_services')
        .select(APPLICATION_SERVICE_BILLING_COLUMNS, { count: 'exact' })
        .in('id', idChunk)
        .order('id')
        .range(from, to)),
    );
    data = result.data;
    error = result.error;
  } catch {
    return { available: false, byServiceId: new Map() };
  }
  if (error) return { available: false, byServiceId: new Map() };

  const rows = rowsFrom(data);
  if (!rows || rows.length !== uniqueServiceIds.length) {
    return { available: false, byServiceId: new Map() };
  }

  const byServiceId = new Map<string, ApplicationServiceBillingRow>();
  for (const row of rows) {
    const parsed = parseBillingRow(row);
    if (!parsed) return { available: false, byServiceId: new Map() };
    byServiceId.set(parsed.serviceId, parsed);
  }
  if (byServiceId.size !== uniqueServiceIds.length || uniqueServiceIds.some((id) => !byServiceId.has(id))) {
    return { available: false, byServiceId: new Map() };
  }
  return { available: true, byServiceId };
}

export async function readApplicationServiceBillingIfReady(
  serviceIds: string[],
  databaseReady = APPLICATION_SERVICE_BILLING_DB_READY,
): Promise<ApplicationServiceBillingRead | null> {
  if (!databaseReady) return null;
  return readApplicationServiceBilling(serviceIds);
}

type VendorRow = ApplicationServiceVendorChoice & { is_customer_source: boolean | null };

export async function loadActiveApplicationServiceVendors(): Promise<ApplicationServiceVendorChoice[] | null> {
  try {
    const { data, error } = await fetchAllRows<VendorRow>((from, to) => pageWithList(supabaseUntyped
      .from('vendors')
      .select('id, name, is_customer_source', { count: 'exact' })
      .is('deleted_at', null)
      .order('name')
      .order('id')
      .range(from, to)));
    if (error || !data) return null;
    // The protected Customer row is a stock source, not a company; the database refuses it here.
    return data.filter((vendor) => vendor.is_customer_source !== true).map(({ id, name }) => ({ id, name }));
  } catch {
    return null;
  }
}

export interface ApplicationServiceBillingForm {
  available: boolean;
  billsCustomer: boolean;
  outsideVendorId: string;
  existingVendor: ApplicationServiceVendorChoice | null;
  activeVendors: ApplicationServiceVendorChoice[] | null;
}

// Billing values for one existing service's form. `available` is true only when the
// values were really read, so a failed read can never be saved back as defaults.
export async function loadApplicationServiceBillingForm(
  serviceId: string,
  databaseReady = APPLICATION_SERVICE_BILLING_DB_READY,
): Promise<ApplicationServiceBillingForm> {
  const read = await readApplicationServiceBillingIfReady([serviceId], databaseReady);
  const billing = read?.byServiceId.get(serviceId);
  const available = read?.available === true && billing !== undefined;
  return {
    available,
    billsCustomer: billing?.billsCustomer ?? true,
    outsideVendorId: billing?.outsideVendorId ?? '',
    existingVendor: billing?.outsideVendorId && billing.outsideVendorName
      ? { id: billing.outsideVendorId, name: billing.outsideVendorName }
      : null,
    activeVendors: available ? await loadActiveApplicationServiceVendors() : null,
  };
}

export async function saveApplicationService(
  args: ApplicationServiceSaveArgs,
  billing: ApplicationServiceBillingWrite | null,
  idempotencyKey: string,
  databaseReady = APPLICATION_SERVICE_BILLING_DB_READY,
): Promise<ApplicationServiceSaveResult> {
  const rpcArgs: Record<string, unknown> = {
    ...args,
    p_idempotency_key: idempotencyKey,
  };
  if (
    billing
    && billing.outsideVendorId !== undefined
    && billing.outsideVendorId !== null
    && billing.clearOutsideVendor === true
  ) {
    throw new Error('Cannot set an outside vendor and clear it in the same save.');
  }
  // A non-null billing value means the caller has confirmed it was read for an
  // existing service, or is a known default for a new service, and the DB lane is ready.
  if (databaseReady && billing !== null) {
    rpcArgs[BILLS_CUSTOMER_RPC_ARGUMENT] = billing.billsCustomer;
    if (billing.outsideVendorId !== undefined) {
      rpcArgs[OUTSIDE_VENDOR_ID_RPC_ARGUMENT] = billing.outsideVendorId;
    }
    if (billing.clearOutsideVendor !== undefined) {
      rpcArgs[CLEAR_OUTSIDE_VENDOR_RPC_ARGUMENT] = billing.clearOutsideVendor;
    }
  }

  const { data, error } = await supabaseUntyped.rpc('admin_save_application_service', rpcArgs);
  if (error) throw error;
  return assertRpcResult<ApplicationServiceSaveResult>(
    data,
    'admin_save_application_service',
  );
}
