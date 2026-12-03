import { readApplicationServiceBilling } from './applicationServiceBilling';

// One source for the 2.3 flag and column names (Taha's #2694 LOW 1): flipping or renaming them in
// applicationServiceBilling.ts also turns on this job summary.
export { APPLICATION_SERVICE_BILLING_DB_READY } from './applicationServiceBilling';

export interface ApplicationServiceBilling {
  billsCustomer: boolean;
  outsideCompanyName: string | null;
}

export async function loadApplicationServiceBilling(
  serviceId: string,
): Promise<{ available: boolean; billing: ApplicationServiceBilling | null }> {
  const read = await readApplicationServiceBilling([serviceId]).catch(() => null);
  const row = read?.byServiceId.get(serviceId);
  if (!read?.available || !row) return { available: false, billing: null };
  return {
    available: true,
    billing: { billsCustomer: row.billsCustomer, outsideCompanyName: row.outsideVendorName },
  };
}
