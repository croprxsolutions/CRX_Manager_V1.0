import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/jobSourcedFrom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/jobSourcedFrom')>()),
  FIELD_SOURCED_FROM_DB_READY: true,
}));
vi.mock('../../lib/vehicleCarrierDefaults', () => ({ VEHICLE_CARRIER_DEFAULT_DB_READY: true }));
const companyName = vi.hoisted(() => vi.fn());
vi.mock('../../lib/jobServiceBillingSummary', () => ({ APPLICATION_SERVICE_BILLING_DB_READY: true, loadOutsideCompanyName: companyName }));

import {
  ApplicationServiceBillingSummary,
  RigCarrierSourceHint,
  SourcedFromControl,
} from './JobDetailOfficeAdditions';
import {
  jobStockPathForSourcing,
} from '../../lib/jobSourcedFrom';

describe('Job Detail office additions', () => {
  it('enables vendor selection only when the sourced-from data is available', () => {
    const onChange = vi.fn();
    const vendors = [{ id: 'vendor-1', name: 'Spray Partner' }];
    const { rerender } = render(
      <SourcedFromControl
        isOffice
        stockPath={{ available: true, path: 'batch' }}
        available={false}
        canEdit
        sourceVendorId={null}
        vendors={[]}
        onChange={onChange}
      />,
    );
    expect(screen.getByLabelText('Sourced from')).toBeDisabled();
    expect(screen.getByRole('option', { name: 'Not available yet' })).toBeInTheDocument();

    rerender(
      <SourcedFromControl
        isOffice
        stockPath={{ available: true, path: 'batch' }}
        available
        canEdit
        sourceVendorId={null}
        vendors={vendors}
        onChange={onChange}
      />,
    );
    const picker = screen.getByLabelText('Sourced from');
    expect(picker).toBeEnabled();
    expect(screen.getByRole('option', { name: 'CRX stock' })).toBeInTheDocument();
    fireEvent.change(picker, { target: { value: 'vendor-1' } });
    expect(onChange).toHaveBeenCalledWith('vendor-1');
    rerender(
      <SourcedFromControl
        isOffice
        stockPath={{ available: true, path: 'batch' }}
        available
        canEdit
        sourceVendorId="vendor-1"
        vendors={vendors}
        onChange={onChange}
      />,
    );
    // Any vendor other than Customer is a normal sale (Mason, 2026-11-30): no "$0 / no stock" hint.
    expect(screen.queryByText(/no CRX stock/)).not.toBeInTheDocument();
  });

  it('hides sourced-from for old-path and unknown-path jobs', () => {
    const { rerender, container } = render(
      <SourcedFromControl
        isOffice
        stockPath={{ available: true, path: 'at_completion' }}
        available
        canEdit
        sourceVendorId={null}
        vendors={[]}
        onChange={vi.fn()}
      />,
    );
    expect(screen.queryByLabelText('Sourced from')).not.toBeInTheDocument();
    rerender(
      <SourcedFromControl
        isOffice
        stockPath={{ available: false, path: null }}
        available
        canEdit
        sourceVendorId={null}
        vendors={[]}
        onChange={vi.fn()}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the first-save batch control for a new job, with no "choose a vendor" demand (the vendor decides, 2026-12-02)', () => {
    const unavailable = { available: false, path: null } as const;
    const stockPath = jobStockPathForSourcing(null, unavailable, {
      available: true,
      path: 'batch',
    });
    render(
      <SourcedFromControl
        isOffice
        stockPath={stockPath}
        available
        canEdit
        sourceVendorId={null}
        vendors={[{ id: 'vendor-1', name: 'Spray Partner' }]}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByLabelText('Sourced from')).toBeEnabled();
    expect(screen.queryByText(/Choose a vendor for this customer-supplied line/)).not.toBeInTheDocument();
  });

  it('keeps new jobs on the at-completion path', () => {
    const unavailable = { available: false, path: null } as const;
    const stockPath = jobStockPathForSourcing(null, unavailable, {
      available: true,
      path: 'at_completion',
    });
    const { container } = render(
      <SourcedFromControl
        isOffice
        stockPath={stockPath}
        available
        canEdit
        sourceVendorId={null}
        vendors={[]}
        onChange={vi.fn()}
      />,
    );
    expect(stockPath).toEqual({ available: true, path: 'at_completion' });
    expect(container).toBeEmptyDOMElement();
  });

  it('labels a rig default or a job-specific carrier value', () => {
    const { rerender } = render(<RigCarrierSourceHint isOffice label="(rig default)" />);
    expect(screen.getByText('(rig default)')).toBeInTheDocument();
    rerender(<RigCarrierSourceHint isOffice label="(this job's rate)" />);
    expect(screen.getByText("(this job's rate)")).toBeInTheDocument();
  });

  it('shows the selected service billing status at once, and the outside company when its name arrives', async () => {
    let answer!: (read: unknown) => void;
    companyName.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    render(<ApplicationServiceBillingSummary isOffice billing={{ billsCustomer: true, outsideVendorId: 'vendor-1' }} />);
    expect(screen.getByText('Billed by CRX: Yes')).toBeInTheDocument();
    expect(screen.getByText('Outside company: Loading…')).toBeInTheDocument();
    answer({ available: true, name: 'Spray Partner' });
    expect(await screen.findByText('Outside company: Spray Partner')).toBeInTheDocument();
  });

  it('does not label a linked outside vendor as None when its name could not be loaded', async () => {
    companyName.mockResolvedValue({ available: false, name: null });
    render(<ApplicationServiceBillingSummary isOffice billing={{ billsCustomer: false, outsideVendorId: 'vendor-1' }} />);
    expect(await screen.findByText('Outside company: Could not load vendor name')).toBeInTheDocument();
    expect(screen.queryByText('Outside company: None')).not.toBeInTheDocument();
  });

  it('labels a saved archived vendor and does not offer it as a new choice', () => {
    render(
      <SourcedFromControl
        isOffice
        stockPath={{ available: true, path: 'batch' }}
        available
        canEdit
        sourceVendorId="vendor-old"
        vendors={[{ id: 'vendor-old', name: 'Old Supplier', archived: true }]}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByRole('option', { name: 'Old Supplier (archived)' })).toBeDisabled();
  });

  it('shows could-not-load for a linked source vendor whose name lookup failed', () => {
    render(
      <SourcedFromControl
        isOffice
        stockPath={{ available: true, path: 'batch' }}
        available
        canEdit
        sourceVendorId="vendor-old"
        vendors={[]}
        savedSourceVendorIds={['vendor-old']}
        resolvedSavedSourceVendorIds={[]}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByRole('option', { name: 'Vendor name could not be loaded' })).toBeDisabled();
  });

  it('shows the active list name for a linked source vendor whose saved-name lookup failed', () => {
    render(
      <SourcedFromControl
        isOffice
        stockPath={{ available: true, path: 'batch' }}
        available
        canEdit
        sourceVendorId="vendor-old"
        vendors={[{ id: 'vendor-old', name: 'Old Supplier' }]}
        savedSourceVendorIds={['vendor-old']}
        resolvedSavedSourceVendorIds={[]}
        onChange={vi.fn()}
      />,
    );
    expect(screen.queryByRole('option', { name: 'Vendor name could not be loaded' })).toBeNull();
    expect((screen.getByRole('combobox', { name: 'Sourced from' }) as HTMLSelectElement).value).toBe('vendor-old');
    expect(screen.getByRole('option', { name: 'Old Supplier' })).toBeTruthy();
  });

  it('shows a reload note when the batch vendor list failed to load', () => {
    render(
      <SourcedFromControl
        isOffice
        stockPath={{ available: true, path: 'batch' }}
        available={false}
        canEdit
        sourceVendorId={null}
        vendors={[]}
        vendorListLoadFailed
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByText('Vendor list could not be loaded — reload the job')).toBeInTheDocument();
    expect(screen.getByLabelText('Sourced from')).toBeDisabled();
  });

  it('hides the office-only details from crew when readiness flags are enabled', () => {
    const { container } = render(
      <>
        <SourcedFromControl
          isOffice={false}
          stockPath={{ available: true, path: 'batch' }}
          available
          canEdit
          sourceVendorId="vendor-1"
          vendors={[]}
          onChange={vi.fn()}
        />
        <RigCarrierSourceHint isOffice={false} label="(rig default)" />
        <ApplicationServiceBillingSummary
          isOffice={false}
          billing={{ billsCustomer: true, outsideVendorId: 'vendor-1' }}
        />
      </>,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
