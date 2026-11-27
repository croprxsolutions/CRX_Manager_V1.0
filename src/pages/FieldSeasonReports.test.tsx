import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import FieldSeasonReports from './FieldSeasonReports';
import { computeSeason } from '../utils/season';

const mocks = vi.hoisted(() => ({
  loadSeasonAcresReport: vi.fn(),
  loadBlendReport: vi.fn(),
  toast: vi.fn(),
  captureException: vi.fn(),
}));

vi.mock('../lib/fieldSeasonReportsApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/fieldSeasonReportsApi')>();
  return {
    ...actual,
    loadSeasonAcresReport: mocks.loadSeasonAcresReport,
    loadBlendReport: mocks.loadBlendReport,
  };
});
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: mocks.captureException } }));

const acresRows = [
  {
    workEntryId: 'work-1', sprayDate: '2027-04-12', jobId: 'job-1', jobNumber: 'J-1001',
    customerId: 'customer-1', customerName: 'Grower 1', fieldId: 'field-1', fieldName: 'Field A',
    acres: 49, acresHundredths: 4900n, products: [{ productId: 'product-1', name: 'X', amount: 12.4649, unit: 'gal' }],
    applicationServiceId: 'service-custom', serviceName: 'Custom applicator', billsCustomer: false, outsideVendorId: 'vendor-1', outsideVendorName: 'V',
  },
  {
    workEntryId: 'work-2', sprayDate: '2027-04-13', jobId: 'job-2', jobNumber: 'J-1002',
    customerId: 'customer-2', customerName: 'Grower 2', fieldId: 'field-2', fieldName: 'Field B',
    acres: 10.5, acresHundredths: 1050n, products: [{ productId: 'product-2', name: 'Y', amount: 2, unit: 'gal' }],
    applicationServiceId: 'service-crx', serviceName: 'CRX application', billsCustomer: true, outsideVendorId: null, outsideVendorName: null,
  },
];

const blendRows = [
  {
    loadId: 'load-shared', loadInputId: 'input-shared', confirmedAt: '2027-04-12T10:00:00Z', vehicleName: 'Rig 1',
    jobs: [
      { jobId: 'job-1', jobNumber: 'J-1001', customerId: 'customer-1', customerName: 'Grower 1' },
      { jobId: 'job-2', jobNumber: 'J-1002', customerId: 'customer-2', customerName: 'Grower 2' },
    ],
    linkedWork: [
      { workEntryId: 'work-1', fieldName: 'Field A', sprayDate: '2027-04-11' },
      { workEntryId: 'work-2', fieldName: null, sprayDate: '2027-04-12' },
    ],
    productId: 'product-1', productName: 'Z', amount: 10, unit: 'gal',
    sourceVendorId: 'vendor-1', sourceVendorName: 'Vendor V', linkedWorkCount: 2,
  },
  {
    loadId: 'load-unlinked', loadInputId: 'input-unlinked', confirmedAt: '2027-04-13T10:00:00Z', vehicleName: 'Rig 2', jobs: [],
    productId: 'product-2', productName: 'X', amount: 5, unit: 'gal',
    linkedWork: [], sourceVendorId: null, sourceVendorName: null, linkedWorkCount: 0,
  },
];

async function readBlob(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

function keepCsvBlob(blobs: Blob[], blob: Blob | MediaSource): void {
  if (!(blob instanceof Blob)) throw new Error('CSV export must create a Blob');
  blobs.push(blob);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.loadSeasonAcresReport.mockResolvedValue({ status: 'available', rows: acresRows, skippedCount: 0 });
  mocks.loadBlendReport.mockResolvedValue({ status: 'available', rows: blendRows, skippedCount: 0 });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('FieldSeasonReports', () => {
  it('links the report tabs to their panel and supports left/right arrow movement', () => {
    render(<FieldSeasonReports />);

    const acresTab = screen.getByRole('tab', { name: 'Season acres' });
    const blendTab = screen.getByRole('tab', { name: 'Blend' });
    const panel = screen.getByRole('tabpanel');
    expect(acresTab).toHaveAttribute('id', 'field-season-report-tab-acres');
    expect(acresTab).toHaveAttribute('aria-controls', 'field-season-report-panel');
    expect(acresTab).toHaveAttribute('aria-selected', 'true');
    expect(blendTab).toHaveAttribute('aria-controls', 'field-season-report-panel');
    expect(blendTab).toHaveAttribute('aria-selected', 'false');
    expect(panel).toHaveAttribute('aria-labelledby', acresTab.id);

    fireEvent.keyDown(acresTab, { key: 'ArrowRight' });
    expect(blendTab).toHaveFocus();
    expect(blendTab).toHaveAttribute('aria-selected', 'true');
    expect(panel).toHaveAttribute('aria-labelledby', blendTab.id);

    fireEvent.keyDown(blendTab, { key: 'ArrowLeft' });
    expect(acresTab).toHaveFocus();
    expect(acresTab).toHaveAttribute('aria-selected', 'true');
  });

  it('shows the S34 example row, service and grower totals, and the copied billed flag without a cost column', async () => {
    render(<FieldSeasonReports />);

    const exampleRow = await screen.findByRole('row', {
      name: '2027-04-12 · Grower 1 · Field A · 49.00 ac · X 12.4649 gal · Custom applicator · V · billed: no',
    });
    expect(within(exampleRow).getByText('2027-04-12').closest('td')).toHaveAttribute('data-label', 'Date');
    expect(within(exampleRow).getByText('No')).toBeInTheDocument();
    const crxRow = screen.getByRole('row', { name: /2027-04-13 · Grower 2 · Field B/ });
    expect(within(crxRow).getByText('Yes')).toBeInTheDocument();
    expect(screen.getByText('Totals by service')).toBeInTheDocument();
    expect(screen.getByText('Totals by grower')).toBeInTheDocument();
    expect(screen.getAllByText('49.00 ac').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole('columnheader', { name: 'Billed by CRX' })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: /cost|price/i })).not.toBeInTheDocument();
  });

  it('rounds acre rows half-up and sums hundredths without binary float drift', async () => {
    const rows = [
      { ...acresRows[0], workEntryId: 'work-half-acre', acres: 1.005, acresHundredths: 101n },
      { ...acresRows[1], workEntryId: 'work-tenth-1', customerId: 'customer-tenths', customerName: 'Tenth Grower', fieldName: 'Field C', acres: 0.1, acresHundredths: 10n, applicationServiceId: 'service-tenths', serviceName: 'Tenth service' },
      { ...acresRows[1], workEntryId: 'work-tenth-2', customerId: 'customer-tenths', customerName: 'Tenth Grower', fieldName: 'Field D', acres: 0.2, acresHundredths: 20n, applicationServiceId: 'service-tenths', serviceName: 'Tenth service' },
    ];
    mocks.loadSeasonAcresReport.mockResolvedValue({ status: 'available', rows, skippedCount: 0 });
    render(<FieldSeasonReports />);

    expect(await screen.findByRole('row', { name: /Field A · 1\.01 ac/ })).toBeInTheDocument();
    expect(screen.getByText(/3 work entries · 1\.31 ac total/)).toBeInTheDocument();
    expect(screen.getAllByText('0.30 ac')).toHaveLength(2);
  });

  it('shows first-copy acres and blocks export when a duplicate work entry was skipped', async () => {
    mocks.loadSeasonAcresReport.mockResolvedValue({
      status: 'available',
      rows: [{ ...acresRows[0], acres: 110, acresHundredths: 11000n }],
      skippedCount: 1,
    });
    render(<FieldSeasonReports />);

    expect(await screen.findByText('1 work entry · 110.00 ac total')).toBeInTheDocument();
    expect(screen.getByText('1 rows could not be read and are not in these totals — tell the office admin')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download CSV' })).toBeDisabled();
  });

  it('sums exact acres before rounding once and includes work without an assigned field', async () => {
    const rows = [
      { ...acresRows[0], acres: '49.004', acresHundredths: 4900n, fieldId: null, fieldName: 'Field not assigned yet', note: 'Low spot by the gate' },
      {
        ...acresRows[1], workEntryId: 'work-unassigned-2', customerId: acresRows[0].customerId, customerName: acresRows[0].customerName,
        acres: '10.004', acresHundredths: 1000n, applicationServiceId: 'service-custom', serviceName: 'Custom applicator',
        outsideVendorId: 'vendor-1', outsideVendorName: 'V',
      },
    ];
    const blobs: Blob[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      keepCsvBlob(blobs, blob);
      return 'blob:acre-total';
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    mocks.loadSeasonAcresReport.mockResolvedValue({ status: 'available', rows, skippedCount: 0 });
    render(<FieldSeasonReports />);

    const unassignedRow = await screen.findByRole('row', { name: /Grower 1 · Field not assigned yet · 49\.00 ac/ });
    expect(within(unassignedRow).getByText('Field not assigned yet')).toBeInTheDocument();
    expect(unassignedRow.querySelector('[data-label="Field"]')).toHaveTextContent('Field not assigned yet · Low spot by the gate');
    expect(within(unassignedRow).getByText(/Low spot by the gate/)).toHaveClass('print:hidden');
    expect(screen.getByText('2 work entries · 59.01 ac total')).toBeInTheDocument();
    expect(screen.getAllByText('59.01 ac')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    await waitFor(() => expect(blobs).toHaveLength(1));
    const csv = await readBlob(blobs[0]);
    // Mason 2026-11-26: crew notes are screen only; the CSV can go to outside applicators.
    expect(csv).toContain('"Date","Grower","Field","Acres"');
    expect(csv).not.toContain('Low spot by the gate');
    expect(csv).toContain('"2027-04-12","Grower 1","Field not assigned yet","49.004"');
    expect(csv).toContain('"2027-04-13","Grower 1","Field B","10.004"');
    expect(csv).toContain('"Total","","","59.01","","",""');
  });

  it('keeps separate grower and service totals when display names match', async () => {
    const rows = [
      { ...acresRows[0], workEntryId: 'work-green-1', customerId: 'customer-green-1', customerName: 'Green Acres', acres: 10, acresHundredths: 1000n, applicationServiceId: 'service-one', serviceName: 'Custom applicator', outsideVendorName: null },
      { ...acresRows[1], workEntryId: 'work-green-2', customerId: 'customer-green-2', customerName: 'Green Acres', acres: 20, acresHundredths: 2000n, applicationServiceId: 'service-two', serviceName: 'Custom applicator' },
      { ...acresRows[1], workEntryId: 'work-no-service', customerId: 'customer-no-service', customerName: 'Other grower', acres: 5, acresHundredths: 500n, applicationServiceId: null, serviceName: null },
    ];
    mocks.loadSeasonAcresReport.mockResolvedValue({ status: 'available', rows, skippedCount: 0 });
    render(<FieldSeasonReports />);

    await screen.findByRole('row', { name: /Green Acres · Field A/ });
    const growerSection = document.getElementById('season-acres-by-grower');
    const serviceSection = document.getElementById('season-acres-by-service');
    expect(growerSection).not.toBeNull();
    expect(serviceSection).not.toBeNull();
    const growerRows = within(growerSection!).getAllByRole('row');
    expect(within(growerRows[1]).getByText('Green Acres [J-1001]')).toBeInTheDocument();
    expect(within(growerRows[1]).getByText('Green Acres [J-1001]').closest('td')).toHaveAttribute('data-label', 'Grower');
    expect(within(growerRows[1]).getByText('10.00 ac')).toBeInTheDocument();
    expect(within(growerRows[2]).getByText('Green Acres [J-1002]')).toBeInTheDocument();
    expect(within(growerRows[2]).getByText('20.00 ac')).toBeInTheDocument();

    const serviceRows = within(serviceSection!).getAllByRole('row');
    const tenAcreServiceRow = serviceRows.find((row) => within(row).queryByText('10.00 ac'));
    const twentyAcreServiceRow = serviceRows.find((row) => within(row).queryByText('20.00 ac'));
    expect(tenAcreServiceRow).toBeDefined();
    expect(twentyAcreServiceRow).toBeDefined();
    const tenAcreService = within(tenAcreServiceRow!).getByText(/Custom applicator/);
    const twentyAcreService = within(twentyAcreServiceRow!).getByText(/Custom applicator/);
    expect(tenAcreService.closest('td')).toHaveAttribute('data-label', 'Service');
    expect(tenAcreService).toHaveTextContent('Custom applicator');
    expect(twentyAcreService).toHaveTextContent('Custom applicator');
    expect(within(serviceRows[3]).getByText('No service')).toBeInTheDocument();
    expect(within(serviceRows[3]).getByText('5.00 ac')).toBeInTheDocument();
  });

  it('warns when season or blend rows were skipped', async () => {
    mocks.loadSeasonAcresReport.mockResolvedValue({ status: 'available', rows: acresRows, skippedCount: 2 });
    mocks.loadBlendReport.mockResolvedValue({ status: 'available', rows: blendRows, skippedCount: 3 });
    render(<FieldSeasonReports />);

    expect(await screen.findByText('2 rows could not be read and are not in these totals — tell the office admin')).toBeInTheDocument();
    expect(screen.getByText('2 rows could not be read — the export would be incomplete. Reload or report it.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download CSV' })).toBeDisabled();
    fireEvent.click(screen.getByRole('tab', { name: 'Blend' }));
    expect(await screen.findByText('3 rows could not be read and are not in these totals — tell the office admin')).toBeInTheDocument();
    expect(screen.getByText('3 rows could not be read — the export would be incomplete. Reload or report it.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download CSV' })).toBeDisabled();
  });

  it('shows the waiting empty state when the report RPC is missing', async () => {
    mocks.loadSeasonAcresReport.mockResolvedValue({ status: 'unavailable', rows: [] });
    render(<FieldSeasonReports />);
    expect(await screen.findByText('These reports are not available yet — waiting for the field database.')).toBeInTheDocument();
  });

  it('shows a load failure and reports the error when a report RPC fails', async () => {
    const rpcError = { code: 'PGRST202', message: 'could not find the function' };
    mocks.loadSeasonAcresReport.mockRejectedValue(rpcError);
    render(<FieldSeasonReports />);

    expect(await screen.findByText('Season acres could not be loaded')).toBeInTheDocument();
    expect(mocks.captureException).toHaveBeenCalledWith(rpcError, {
      tags: { source: 'fetch', action: 'load_field_season_acres_report' },
    });
  });

  it('sends service and blend date filters with their report reads', async () => {
    render(<FieldSeasonReports />);
    await screen.findByRole('row', { name: /Grower 1 · Field A/ });

    const customOption = screen.getByRole('option', { name: 'Custom applicator · V' });
    fireEvent.change(screen.getByLabelText('Application service'), { target: { value: customOption.getAttribute('value') } });
    await waitFor(() => expect(mocks.loadSeasonAcresReport).toHaveBeenLastCalledWith(expect.any(Number), 'service-custom'));

    fireEvent.click(screen.getByRole('tab', { name: 'Blend' }));
    await screen.findByRole('row', { name: /J-1001, J-1002/ });
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2027-04-01' } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2027-04-30' } });
    await waitFor(() => expect(mocks.loadBlendReport).toHaveBeenLastCalledWith(expect.any(Number), '2027-04-01', '2027-04-30'));
  });

  it('offers and exports each service and outside-vendor pair independently', async () => {
    const rows = [
      { ...acresRows[0], workEntryId: 'work-vendor-a', customerName: 'Vendor A grower', applicationServiceId: 'service-shared', serviceName: 'Shared service', outsideVendorId: 'vendor-a', outsideVendorName: 'Vendor A' },
      { ...acresRows[1], workEntryId: 'work-vendor-b', customerName: 'Vendor B grower', applicationServiceId: 'service-shared', serviceName: 'Shared service', outsideVendorId: 'vendor-b', outsideVendorName: 'Vendor B' },
    ];
    const blobs: Blob[] = [];
    const downloads: string[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      keepCsvBlob(blobs, blob);
      return `blob:vendor-${blobs.length}`;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
      const anchor = document.querySelector<HTMLAnchorElement>('a[download]');
      if (anchor) downloads.push(anchor.download);
    });
    mocks.loadSeasonAcresReport.mockResolvedValue({ status: 'available', rows, skippedCount: 0 });
    render(<FieldSeasonReports />);

    const select = screen.getByLabelText('Application service');
    expect(await screen.findByRole('option', { name: 'Shared service · Vendor A' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Shared service · Vendor B' })).toBeInTheDocument();
    const vendorAOption = screen.getByRole('option', { name: 'Shared service · Vendor A' });
    fireEvent.change(select, { target: { value: vendorAOption.getAttribute('value') } });
    await waitFor(() => expect(document.getElementById('season-acres-rows')).not.toBeNull());
    expect(await within(document.getElementById('season-acres-rows')!).findByRole('row', { name: /Vendor A grower/ })).toBeInTheDocument();
    await waitFor(() => expect(mocks.loadSeasonAcresReport).toHaveBeenLastCalledWith(computeSeason(), 'service-shared'));
    expect(within(document.getElementById('season-acres-rows')!).queryByRole('row', { name: /Vendor B grower/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    await waitFor(() => expect(blobs).toHaveLength(1));
    const vendorACsv = await readBlob(blobs[0]);
    expect(vendorACsv).toContain('"Vendor A grower"');
    expect(vendorACsv).not.toContain('"Vendor B grower"');
    expect(downloads[0]).toMatch(/^season-acres-\d{4}-shared-service-vendor-a_/);

    const vendorBOption = screen.getByRole('option', { name: 'Shared service · Vendor B' });
    fireEvent.change(select, { target: { value: vendorBOption.getAttribute('value') } });
    await waitFor(() => expect(document.getElementById('season-acres-rows')).not.toBeNull());
    expect(await within(document.getElementById('season-acres-rows')!).findByRole('row', { name: /Vendor B grower/ })).toBeInTheDocument();
    expect(within(document.getElementById('season-acres-rows')!).queryByRole('row', { name: /Vendor A grower/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    await waitFor(() => expect(blobs).toHaveLength(2));
    const vendorBCsv = await readBlob(blobs[1]);
    expect(vendorBCsv).toContain('"Vendor B grower"');
    expect(vendorBCsv).not.toContain('"Vendor A grower"');
    expect(downloads[1]).toMatch(/^season-acres-\d{4}-shared-service-vendor-b_/);
  });

  it('makes same-name service options and export labels unique', async () => {
    const rows = [
      { ...acresRows[0], workEntryId: 'work-same-name-1', customerName: 'First grower', applicationServiceId: 'service-one', serviceName: 'Same service', outsideVendorId: 'vendor-a', outsideVendorName: 'Vendor A' },
      { ...acresRows[1], workEntryId: 'work-same-name-2', customerName: 'Second grower', applicationServiceId: 'service-two', serviceName: 'Same service', outsideVendorId: 'vendor-a', outsideVendorName: 'Vendor A' },
    ];
    const blobs: Blob[] = [];
    const downloads: string[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      keepCsvBlob(blobs, blob);
      return `blob:same-name-${blobs.length}`;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
      const anchor = document.querySelector<HTMLAnchorElement>('a[download]');
      if (anchor) downloads.push(anchor.download);
    });
    mocks.loadSeasonAcresReport.mockResolvedValue({ status: 'available', rows, skippedCount: 0 });
    render(<FieldSeasonReports />);

    const options = await screen.findAllByRole('option', { name: /Same service/ });
    const labels = options.map((option) => option.textContent ?? '');
    expect(labels).toHaveLength(2);
    expect(new Set(labels).size).toBe(2);
    expect(labels.every((label) => label.includes('Vendor A'))).toBe(true);

    for (const [index, option] of options.entries()) {
      fireEvent.change(screen.getByLabelText('Application service'), { target: { value: option.getAttribute('value') } });
      const grower = index === 0 ? 'First grower' : 'Second grower';
      await waitFor(() => expect(document.getElementById('season-acres-rows')).not.toBeNull());
      expect(await within(document.getElementById('season-acres-rows')!).findByRole('row', { name: new RegExp(grower) })).toBeInTheDocument();
      expect(screen.getByText(`Season ${computeSeason()} · Application service: ${labels[index]}`)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
      await waitFor(() => expect(blobs).toHaveLength(index + 1));
    }

    expect(new Set(downloads).size).toBe(2);
    expect(downloads[0]).not.toBe(downloads[1]);
  });

  it('keeps service choices after the same season is cleared and retyped', async () => {
    render(<FieldSeasonReports />);
    const serviceOption = await screen.findByRole('option', { name: 'Custom applicator · V' });
    const select = screen.getByLabelText('Application service');
    fireEvent.change(select, { target: { value: serviceOption.getAttribute('value') } });
    await waitFor(() => expect(mocks.loadSeasonAcresReport).toHaveBeenLastCalledWith(computeSeason(), 'service-custom'));

    const seasonInput = screen.getByLabelText('Season');
    fireEvent.change(seasonInput, { target: { value: '' } });
    fireEvent.change(seasonInput, { target: { value: String(computeSeason()) } });

    expect(await screen.findByRole('option', { name: 'Custom applicator · V' })).toBeInTheDocument();
    await waitFor(() => expect(mocks.loadSeasonAcresReport).toHaveBeenLastCalledWith(computeSeason(), null));
  });

  it('rejects invalid and inverted date ranges without requesting or exporting them', async () => {
    render(<FieldSeasonReports />);
    fireEvent.click(screen.getByRole('tab', { name: 'Blend' }));
    await screen.findByRole('row', { name: /J-1001, J-1002/ });

    const from = screen.getByLabelText('From');
    const to = screen.getByLabelText('To');
    fireEvent.change(from, { target: { value: '2027-04-30' } });
    await waitFor(() => expect(mocks.loadBlendReport).toHaveBeenLastCalledWith(computeSeason(), '2027-04-30', null));
    // The valid range's rows are loaded and exportable before the range is inverted.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Download CSV' })).toBeEnabled());
    const requestCount = mocks.loadBlendReport.mock.calls.length;
    fireEvent.change(to, { target: { value: '2027-04-01' } });

    expect(screen.getByRole('alert')).toHaveTextContent('From must be on or before To.');
    expect(within(screen.getByRole('tabpanel')).getByRole('status')).toHaveTextContent('From must be on or before To.');
    expect(mocks.loadBlendReport).toHaveBeenCalledTimes(requestCount);
    expect(screen.getByRole('button', { name: 'Download CSV' })).toBeDisabled();
  });

  it('accepts a season typed one digit at a time and disables export while the new rows load', async () => {
    const currentSeason = computeSeason();
    const nextSeason = currentSeason + 1;
    let resolveNextSeason: ((result: { status: 'available'; rows: typeof acresRows; skippedCount: number }) => void) | undefined;
    mocks.loadSeasonAcresReport.mockImplementation((requestedSeason: number) => {
      if (requestedSeason === nextSeason) {
        return new Promise((resolve) => { resolveNextSeason = resolve; });
      }
      return Promise.resolve({ status: 'available', rows: acresRows, skippedCount: 0 });
    });
    render(<FieldSeasonReports />);
    await screen.findByRole('row', { name: /Grower 1 · Field A/ });

    const seasonInput = screen.getByLabelText('Season');
    // Type one digit at a time: partial years must stay in the box.
    fireEvent.change(seasonInput, { target: { value: '' } });
    for (let n = 1; n <= 4; n += 1) {
      fireEvent.change(seasonInput, { target: { value: String(nextSeason).slice(0, n) } });
      expect(seasonInput).toHaveValue(String(nextSeason).slice(0, n));
      if (n === 3) expect(screen.getByRole('button', { name: 'Download CSV' })).toBeDisabled();
    }

    expect(seasonInput).toHaveValue(String(nextSeason));
    await waitFor(() => expect(mocks.loadSeasonAcresReport).toHaveBeenLastCalledWith(nextSeason, null));
    expect(screen.getByRole('button', { name: 'Download CSV' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Print' })).toBeDisabled();
    expect(resolveNextSeason).toBeDefined();
    resolveNextSeason?.({ status: 'available', rows: acresRows, skippedCount: 0 });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Download CSV' })).toBeEnabled());
  });

  it('disables exports when returning to a tab before its refreshed rows resolve', async () => {
    let seasonReadCount = 0;
    mocks.loadSeasonAcresReport.mockImplementation(() => {
      seasonReadCount += 1;
      if (seasonReadCount === 1) return Promise.resolve({ status: 'available', rows: acresRows, skippedCount: 0 });
      return new Promise(() => {});
    });
    mocks.loadBlendReport.mockReturnValue(new Promise(() => {}));
    render(<FieldSeasonReports />);
    await screen.findByRole('row', { name: /Grower 1 · Field A/ });

    fireEvent.click(screen.getByRole('tab', { name: 'Blend' }));
    await waitFor(() => expect(mocks.loadBlendReport).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('tab', { name: 'Season acres' }));

    expect(screen.queryByRole('row', { name: /Grower 1 · Field A/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Print' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Download CSV' })).toBeDisabled();
  });

  it('hides the loaded season rows while the season input is incomplete', async () => {
    render(<FieldSeasonReports />);

    const seasonInput = screen.getByLabelText('Season');
    fireEvent.change(seasonInput, { target: { value: '2026' } });
    await screen.findByRole('row', { name: /Grower 1 · Field A/ });

    fireEvent.change(seasonInput, { target: { value: '202' } });

    expect(screen.queryByRole('row', { name: /Grower 1 · Field A/ })).not.toBeInTheDocument();
    expect(screen.getByText('Enter a valid four-digit season to load its report.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Print' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Download CSV' })).toBeDisabled();
  });

  it('renders shared blend work in one row and highlights a load with no linked work', async () => {
    render(<FieldSeasonReports />);
    fireEvent.click(screen.getByRole('tab', { name: 'Blend' }));

    const sharedRow = await screen.findByRole('row', { name: /J-1001, J-1002 · Grower 1, Grower 2/ });
    expect(sharedRow.closest('table')?.parentElement).toHaveClass('overflow-x-auto');
    expect(within(sharedRow).getByText('10 gal')).toBeInTheDocument();
    expect(within(sharedRow).getByText('Vendor V')).toBeInTheDocument();
    expect(within(sharedRow).getByText('2')).toBeInTheDocument();
    expect(within(sharedRow).getByText('Field A (2027-04-11); Field not assigned yet (2027-04-12)')).toBeInTheDocument();
    expect(sharedRow).toHaveAttribute('data-no-work', 'false');

    const unlinkedRow = screen.getByRole('row', { name: /No work linked/ });
    expect(unlinkedRow).toHaveAttribute('data-no-work', 'true');
    expect(unlinkedRow).toHaveClass('bg-amber-50');
    expect(within(unlinkedRow).getByText(/0 · No work linked/)).toBeInTheDocument();
    expect(within(unlinkedRow).getByText('No linked entries')).toBeInTheDocument();
  });

  it('deduplicates shared-load growers by customer and labels repeated names with job numbers', async () => {
    mocks.loadBlendReport.mockResolvedValue({
      status: 'available',
      skippedCount: 0,
      rows: [{
        ...blendRows[0],
        jobs: [
          { jobId: 'job-a1', jobNumber: 'J-1001', customerId: 'customer-a', customerName: 'Same Grower' },
          { jobId: 'job-a2', jobNumber: 'J-1002', customerId: 'customer-a', customerName: 'Same Grower' },
          { jobId: 'job-b', jobNumber: 'J-1003', customerId: 'customer-b', customerName: 'Same Grower' },
        ],
      }],
    });
    render(<FieldSeasonReports />);
    fireEvent.click(screen.getByRole('tab', { name: 'Blend' }));

    const sharedRow = await screen.findByRole('row', { name: /Same Grower \[J-1001\], Same Grower \[J-1003\]/ });
    expect(within(sharedRow).getByText('Same Grower [J-1001], Same Grower [J-1003]')).toBeInTheDocument();
  });

  it('bases the no-work highlight on the linked-work list', async () => {
    mocks.loadBlendReport.mockResolvedValue({
      status: 'available',
      skippedCount: 0,
      rows: [{ ...blendRows[1], linkedWorkCount: 1, linkedWork: [] }],
    });
    render(<FieldSeasonReports />);
    fireEvent.click(screen.getByRole('tab', { name: 'Blend' }));

    const unlinkedRow = await screen.findByRole('row', { name: /No work linked/ });
    expect(unlinkedRow).toHaveAttribute('data-no-work', 'true');
    expect(unlinkedRow).toHaveClass('bg-amber-50');
  });

  it('shows blend confirmation timestamps as Chicago calendar dates and times', async () => {
    mocks.loadBlendReport.mockResolvedValue({
      status: 'available',
      rows: [{ ...blendRows[0], confirmedAt: '2027-04-12T02:00:00Z' }],
      skippedCount: 0,
    });
    render(<FieldSeasonReports />);
    fireEvent.click(screen.getByRole('tab', { name: 'Blend' }));

    const row = await screen.findByRole('row', { name: /2027-04-11 21:00 · Rig 1/ });
    expect(within(row).getByText('2027-04-11 21:00')).toBeInTheDocument();
    expect(within(row).getByText('2027-04-11 21:00').closest('td')).toHaveAttribute('data-label', 'Date');
  });

  it('distinguishes same-day loads by local confirmation time on screen, in print, and in CSV', async () => {
    const rows = [
      { ...blendRows[0], loadId: 'load-first', loadInputId: 'input-first', confirmedAt: '2027-04-12T10:00:00Z' },
      { ...blendRows[0], loadId: 'load-second', loadInputId: 'input-second', confirmedAt: '2027-04-12T11:00:00Z' },
    ];
    const blobs: Blob[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      keepCsvBlob(blobs, blob);
      return `blob:confirmed-${blobs.length}`;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const print = vi.spyOn(window, 'print').mockImplementation(() => {});
    mocks.loadBlendReport.mockResolvedValue({ status: 'available', rows, skippedCount: 0 });
    render(<FieldSeasonReports />);
    fireEvent.click(screen.getByRole('tab', { name: 'Blend' }));

    const firstRow = await screen.findByRole('row', { name: /2027-04-12 05:00 · Rig 1/ });
    const secondRow = await screen.findByRole('row', { name: /2027-04-12 06:00 · Rig 1/ });
    expect(within(firstRow).getByText('2027-04-12 05:00')).toBeInTheDocument();
    expect(within(secondRow).getByText('2027-04-12 06:00')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Print' }));
    expect(print).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    await waitFor(() => expect(blobs).toHaveLength(1));
    const csv = await readBlob(blobs[0]);
    expect(csv).toContain('"2027-04-12","2027-04-12 05:00","Rig 1"');
    expect(csv).toContain('"2027-04-12","2027-04-12 06:00","Rig 1"');
  });

  it('prints and downloads the season and blend CSV contents', async () => {
    const blobs: Blob[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      keepCsvBlob(blobs, blob);
      return `blob:report-${blobs.length}`;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const print = vi.spyOn(window, 'print').mockImplementation(() => {});
    render(<FieldSeasonReports />);

    await screen.findByRole('row', { name: /Grower 1 · Field A/ });
    fireEvent.click(screen.getByRole('button', { name: 'Print' }));
    expect(print).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    await waitFor(() => expect(blobs).toHaveLength(1));
    const seasonCsv = await readBlob(blobs[0]);
    expect(seasonCsv).toContain('"Date","Grower","Field","Acres","Products in tank","Service","Billed by CRX"');
    expect(seasonCsv).toContain('"2027-04-12","Grower 1","Field A","49","X 12.4649 gal","Custom applicator · V","No"');

    fireEvent.click(screen.getByRole('tab', { name: 'Blend' }));
    await screen.findByRole('row', { name: /J-1001, J-1002/ });
    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    await waitFor(() => expect(blobs).toHaveLength(2));
    const blendCsv = await readBlob(blobs[1]);
    expect(blendCsv).toContain('"Date","Confirmed","Rig","Job(s)","Grower(s)","Product","Amount","Unit","Sourced from","Linked work count","Linked entries"');
    expect(blendCsv).toContain('"2027-04-12","2027-04-12 05:00","Rig 1","J-1001, J-1002","Grower 1, Grower 2","Z",10,"gal","Vendor V",2,"Field A (2027-04-11); Field not assigned yet (2027-04-12)"');
  });

  it('prints and names exports with the active report scope', async () => {
    const downloads: string[] = [];
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:report');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
      const anchor = document.querySelector<HTMLAnchorElement>('a[download]');
      if (anchor) downloads.push(anchor.download);
    });
    const season = computeSeason();
    render(<FieldSeasonReports />);

    await screen.findByRole('row', { name: /Grower 1 · Field A/ });
    expect(screen.getByText('Season acres report')).toBeInTheDocument();
    expect(screen.getByText(`Season ${season} · Application service: All services`)).toBeInTheDocument();

    const customServiceOption = screen.getByRole('option', { name: 'Custom applicator · V' });
    fireEvent.change(screen.getByLabelText('Application service'), { target: { value: customServiceOption.getAttribute('value') } });
    await waitFor(() => expect(mocks.loadSeasonAcresReport).toHaveBeenLastCalledWith(season, 'service-custom'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Download CSV' })).toBeEnabled());
    expect(screen.getByText(`Season ${season} · Application service: Custom applicator · V`)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    expect(downloads[0]).toMatch(new RegExp(`^season-acres-${season}-custom-applicator-v_\\d{4}-\\d{2}-\\d{2}\\.csv$`));

    fireEvent.click(screen.getByRole('tab', { name: 'Blend' }));
    await screen.findByRole('row', { name: /J-1001, J-1002/ });
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2027-04-01' } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2027-04-30' } });
    await waitFor(() => expect(mocks.loadBlendReport).toHaveBeenLastCalledWith(season, '2027-04-01', '2027-04-30'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Download CSV' })).toBeEnabled());
    expect(screen.getByText(`Season ${season} · Date range: 2027-04-01 to 2027-04-30`)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    expect(downloads[1]).toMatch(new RegExp(`^blend-report-${season}-from-2027-04-01-to-2027-04-30_\\d{4}-\\d{2}-\\d{2}\\.csv$`));
  });
});
