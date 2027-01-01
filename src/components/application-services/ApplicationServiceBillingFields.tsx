import { APPLICATION_SERVICE_BILLING_DB_READY, type ApplicationServiceVendorChoice } from '../../lib/applicationServiceBilling';

interface Props {
  billsCustomer: boolean;
  outsideVendorId: string;
  billingAvailable: boolean;
  outsideVendorAvailable: boolean;
  vendorListFailed: boolean;
  activeVendors: ApplicationServiceVendorChoice[] | null;
  existingOutsideVendor: ApplicationServiceVendorChoice | null;
  onOutsideVendorChange: (value: string) => void;
}

export default function ApplicationServiceBillingFields({
  billsCustomer,
  outsideVendorId,
  billingAvailable,
  outsideVendorAvailable,
  vendorListFailed,
  activeVendors,
  existingOutsideVendor,
  onOutsideVendorChange,
}: Props) {
  if (!APPLICATION_SERVICE_BILLING_DB_READY) return null;
  // The saved company when the list lacks it. Its name may be unreadable, which is not "No outside company".
  const unlistedCompany = outsideVendorId && !activeVendors?.some((vendor) => vendor.id === outsideVendorId);

  let vendorMessage = 'Loading companies…';
  // The company is one of the billing settings, so the list is not to blame when those could not be read.
  if (!billingAvailable) vendorMessage = 'The outside company is one of the billing settings that could not load. It stays as it is.';
  else if (vendorListFailed) vendorMessage = "Couldn't load outside companies. The saved company stays as it is. Reload the page to try again.";

  return (
    <>
      <div className="space-y-2">
        {!billingAvailable && <p className="text-sm font-medium text-nav-dark">CRX bills the customer for this service: could not load</p>}
        {billingAvailable && <label className="flex items-center gap-2 text-sm font-medium text-nav-dark">
          {/* Locked: the database refuses "not billed" until invoices skip the fee (Mason, 2026-12-06). */}
          <input type="checkbox" checked={billsCustomer} disabled readOnly aria-describedby="bills-customer-reason" />
          CRX bills the customer for this service
        </label>}
        <p id="bills-customer-reason" className="text-sm text-secondary">
          {billingAvailable
            ? 'Locked on for now: every invoice still charges the service fee, so a service cannot be marked as not billed yet. Acres are always logged.'
            : "Couldn't load this service's billing settings. They stay as they are when you save. Reload the page to try again."}
        </p>
      </div>
      <div>
        <label className="block text-sm font-medium text-nav-dark mb-1" htmlFor="outside-company">Outside company (optional)</label>
        <select
          id="outside-company"
          aria-label="Outside company"
          value={outsideVendorId}
          disabled={!outsideVendorAvailable}
          onChange={(event) => onOutsideVendorChange(event.target.value)}
          className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
        >
          <option value="">{billingAvailable ? 'No outside company' : 'Could not load'}</option>
          {unlistedCompany && (
            <option value={outsideVendorId}>
              {existingOutsideVendor ? `${existingOutsideVendor.name}${activeVendors ? ' (archived)' : ''}` : 'Saved company (name could not load)'}
            </option>
          )}
          {activeVendors?.map((vendor) => <option key={vendor.id} value={vendor.id}>{vendor.name}</option>)}
        </select>
        <p className="mt-1 text-sm text-secondary">
          {outsideVendorAvailable
            ? 'The company that does this work, when it is not CRX. New jobs with this service show it.'
            : vendorMessage}
        </p>
      </div>
    </>
  );
}
