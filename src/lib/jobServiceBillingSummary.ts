import { supabaseUntyped } from './db';
import { jobSourceVendorLabel, loadFieldVendorNames } from './jobSourcedFrom';
import {
  APPLICATION_SERVICE_BILLING_DB_READY,
  BILLS_CUSTOMER_COLUMN,
  OUTSIDE_VENDOR_ID_COLUMN,
} from './applicationServiceBilling';

export { APPLICATION_SERVICE_BILLING_DB_READY };
export const TODO_CONFIRM_JOB_APPLICATION_SERVICE_BILLS_CUSTOMER_COLUMN = 'application_service_bills_customer' as const;
export const TODO_CONFIRM_JOB_APPLICATION_SERVICE_VENDOR_ID_COLUMN = 'application_service_vendor_id' as const;

export interface ApplicationServiceBilling {
  billsCustomer: boolean;
  outsideVendorId: string | null;
}

/** Read apart from the job: the name is only shown, so a slow or failed read never holds or blocks a save. */
export async function loadOutsideCompanyName(vendorId: string): Promise<{ available: boolean; name: string | null }> {
  const { available, vendors } = await loadFieldVendorNames([vendorId]);
  return { available, name: jobSourceVendorLabel(vendors[0]) };
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export async function loadApplicationServiceBilling(
  serviceId: string,
): Promise<{ available: boolean; billing: ApplicationServiceBilling | null }> {
  try {
    const { data, error } = await supabaseUntyped
      .from('application_services')
      .select(`${BILLS_CUSTOMER_COLUMN}, ${OUTSIDE_VENDOR_ID_COLUMN}`)
      .eq('id', serviceId)
      .maybeSingle();
    const row = record(data);
    const outsideVendorId = row?.[OUTSIDE_VENDOR_ID_COLUMN];
    if (error || !row
        || typeof row[BILLS_CUSTOMER_COLUMN] !== 'boolean'
        || (outsideVendorId !== null && typeof outsideVendorId !== 'string')) {
      return { available: false, billing: null };
    }
    return {
      available: true,
      billing: {
        billsCustomer: row[BILLS_CUSTOMER_COLUMN] as boolean,
        outsideVendorId,
      },
    };
  } catch {
    return { available: false, billing: null };
  }
}
