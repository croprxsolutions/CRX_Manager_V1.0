import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const flag = vi.hoisted(() => ({ ready: true }));
vi.mock('../../lib/applicationServiceBilling', () => ({
  get APPLICATION_SERVICE_BILLING_DB_READY() { return flag.ready; },
}));

import ApplicationServiceBillingFields from './ApplicationServiceBillingFields';

const props = {
  billsCustomer: true,
  outsideVendorId: '',
  billingAvailable: true,
  outsideVendorAvailable: true,
  vendorListFailed: false,
  activeVendors: [{ id: 'vendor-1', name: 'Invented Air' }],
  existingOutsideVendor: null,
  onOutsideVendorChange: () => {},
};

describe('ApplicationServiceBillingFields', () => {
  it('renders nothing while the switch is off', () => {
    flag.ready = false;
    const { container } = render(<ApplicationServiceBillingFields {...props} />);
    expect(container.innerHTML).toBe('');
    flag.ready = true;
  });

  it('shows the billing answer locked, with the reason beside it', () => {
    render(<ApplicationServiceBillingFields {...props} />);
    const billed = screen.getByRole('checkbox', { name: 'CRX bills the customer for this service' });
    expect(billed).toBeChecked();
    expect(billed).toBeDisabled();
    expect(billed).toHaveAccessibleDescription(/cannot be marked as not billed yet/);
  });

  it('keeps an archived company visible and marks it', () => {
    render(<ApplicationServiceBillingFields {...props} outsideVendorId="vendor-old" existingOutsideVendor={{ id: 'vendor-old', name: 'Old Air' }} />);
    expect(screen.getByLabelText('Outside company')).toHaveDisplayValue('Old Air (archived)');
  });

  it('says the list is loading, then that it failed', () => {
    const { rerender } = render(<ApplicationServiceBillingFields {...props} outsideVendorAvailable={false} activeVendors={null} />);
    expect(screen.getByText('Loading companies…')).toBeInTheDocument();
    rerender(<ApplicationServiceBillingFields {...props} outsideVendorAvailable={false} activeVendors={null} vendorListFailed />);
    expect(screen.getByText(/Couldn't load outside companies/)).toBeInTheDocument();
  });

  it('shows no ticked box for an answer it could not read', () => {
    render(<ApplicationServiceBillingFields {...props} billingAvailable={false} outsideVendorAvailable={false} />);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByText('CRX bills the customer for this service: could not load')).toBeInTheDocument();
  });

  it('never shows a saved company whose name could not be read as "No outside company"', () => {
    render(<ApplicationServiceBillingFields {...props} outsideVendorId="vendor-old" />);
    expect(screen.getByLabelText('Outside company')).toHaveDisplayValue('Saved company (name could not load)');
  });
});
