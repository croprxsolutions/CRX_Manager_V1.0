import { supabaseUntyped } from './db';
import {
  APPLICATION_SERVICE_BILLING_DB_READY,
  TODO_CONFIRM_BILLS_CUSTOMER_COLUMN,
  TODO_CONFIRM_OUTSIDE_VENDOR_ID_COLUMN,
} from './applicationServiceBilling';

export { APPLICATION_SERVICE_BILLING_DB_READY };
export const TODO_CONFIRM_JOB_APPLICATION_SERVICE_BILLS_CUSTOMER_COLUMN = 'application_service_bills_customer' as const;
export const TODO_CONFIRM_JOB_APPLICATION_SERVICE_VENDOR_ID_COLUMN = 'application_service_vendor_id' as const;

export interface ApplicationServiceBilling {
  billsCustomer: boolean;
  outsideVendorId: string | null;
  outsideCompanyName: string | null;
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
      .select(`${TODO_CONFIRM_BILLS_CUSTOMER_COLUMN}, ${TODO_CONFIRM_OUTSIDE_VENDOR_ID_COLUMN}`)
      .eq('id', serviceId)
      .maybeSingle();
    const row = record(data);
    const outsideVendorId = row?.[TODO_CONFIRM_OUTSIDE_VENDOR_ID_COLUMN];
    if (error || !row
        || typeof row[TODO_CONFIRM_BILLS_CUSTOMER_COLUMN] !== 'boolean'
        || (outsideVendorId !== null && typeof outsideVendorId !== 'string')) {
      return { available: false, billing: null };
    }
    return {
      available: true,
      billing: {
        billsCustomer: row[TODO_CONFIRM_BILLS_CUSTOMER_COLUMN] as boolean,
        outsideVendorId,
        outsideCompanyName: null,
      },
    };
  } catch {
    return { available: false, billing: null };
  }
}
