import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import ApplicationServiceBillingFields from './ApplicationServiceBillingFields';

describe('ApplicationServiceBillingFields', () => {
  it('renders nothing while the database lane is not ready', () => {
    const { container } = render(
      <ApplicationServiceBillingFields
        billsCustomer
        outsideVendorId=""
        billingAvailable={false}
        outsideVendorAvailable={false}
        activeVendors={null}
        existingOutsideVendor={null}
        onBillsCustomerChange={() => {}}
        onOutsideVendorChange={() => {}}
      />,
    );
    expect(container.innerHTML).toBe('');
  });
});
