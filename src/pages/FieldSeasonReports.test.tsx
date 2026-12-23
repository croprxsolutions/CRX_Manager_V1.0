import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import FieldSeasonReports from './FieldSeasonReports';

const { rpc, exportToCSV, loadUncountedJobs } = vi.hoisted(() => ({ rpc: vi.fn(), exportToCSV: vi.fn(), loadUncountedJobs: vi.fn() }));
vi.mock('../lib/db', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/db')>()), supabaseUntyped: { rpc } }));
vi.mock('../lib/fieldSeasonAcresChecks', () => ({ loadUncountedJobs, withSavedPayers: async (rows: unknown) => rows }));
vi.mock('../lib/csvExport', () => ({ exportToCSV }));

const acres = (over = {}) => ({
  record_id: 'r1', record_field_id: 'f1', application_date: '2026-10-05', job_id: 'j1', job_number: 'JOB-1', grower_id: 'g1', grower_name: 'Grower One', field_name: 'North', note: null,
  acres: 40, products: [], application_service_id: 's1', application_service_name: 'Ground', outside_vendor_id: null, outside_vendor_name: null,
  billed_by_crx: true, ...over,
});
const blend = (over = {}) => ({
  load_id: 'l1', load_date: '2026-10-05', vehicle_name: 'Rig 1', jobs: [{ job_number: 'JOB-1', grower_id: 'g1', grower_name: 'Grower One' }],
  work: [], product_name: 'Herbicide A', amount: 10, unit: 'gal', sourced_from: '(customer)', customer_supplied: true, ...over,
});
const answer = (acresRows: unknown[], blendRows: unknown[] = []) => rpc.mockImplementation((name: string) =>
  Promise.resolve({ data: { rows: name === 'get_field_season_acres_report' ? acresRows : blendRows }, error: null }));

beforeEach(() => { rpc.mockReset(); exportToCSV.mockReset(); loadUncountedJobs.mockReset().mockResolvedValue([]); });

describe('FieldSeasonReports', () => {
  it('totals acres by service and grower, filters by service, and exports exactly what is shown', async () => {
    answer([acres(), acres({ record_id: 'r2', acres: 12.5, outside_vendor_id: 'v1', outside_vendor_name: 'Air Co', billed_by_crx: false })]);
    render(<FieldSeasonReports />);
    expect(await screen.findByText('52.50 acres on 2 lines')).toBeInTheDocument();
    expect(screen.getAllByText('No tank record').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: /All services/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Ground · Air Co' }));
    expect(await screen.findByText('12.50 acres on 1 line')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    const [lines, columns] = exportToCSV.mock.calls[0];
    expect(lines.slice(0, 3)).toEqual([
      expect.objectContaining({ job: 'JOB-1', acres: '12.5', service: 'Ground · Air Co', billed: 'No' }), { date: 'Total', acres: '12.5' }, {},
    ]);
    expect(lines[3]).toEqual({ date: 'How to read these numbers' });
    expect(columns).toHaveLength(9);
  });

  it('shows acres the report leaves out on screen, in print and in the CSV, even when nothing was counted', async () => {
    answer([]);
    loadUncountedJobs.mockResolvedValue([{ job_number: 'JOB-9', grower_name: 'Grower One', acres: 40, application_service_id: 's1',
      application_service_name: 'Ground', outside_vendor_id: null, outside_vendor_name: null }]);
    render(<FieldSeasonReports />);
    expect(await screen.findByText('40.00 acres on 1 finished job are not in this report.')).toBeInTheDocument();
    fireEvent(window, new Event('beforeprint'));
    expect(document.querySelector('.crx-print-report')).toHaveTextContent('JOB-9 · Grower One · Ground');
    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    expect(exportToCSV.mock.calls[0][0][1]).toMatchObject({ date: 'Not in the total', job: 'JOB-9', acres: '40' });
  });

  it('marks customer-supplied product and loads nobody has sprayed from', async () => {
    answer([], [blend()]);
    render(<FieldSeasonReports />);
    expect(await screen.findByText('No sprayed acres for this season')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download CSV' })).toBeDisabled();
    fireEvent.click(screen.getByRole('tab', { name: 'Blend report' }));
    expect(await screen.findByText('1 product line from 1 load; 1 load has no spraying logged')).toBeInTheDocument();
    const table = within(screen.getByRole('table'));
    expect(table.getByText('Customer supplied')).toBeInTheDocument();
    expect(table.getByText('No spraying logged')).toBeInTheDocument();
  });

  it('shows a failed read as a failure with a retry, never as an empty report', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'connection lost' } });
    render(<FieldSeasonReports />);
    expect(await screen.findByText('Season acres could not be loaded')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Print' })).toBeDisabled();
    answer([acres()]);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('40.00 acres on 1 line')).toBeInTheDocument();
  });

  it('tells a refused login what it needs', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'INSUFFICIENT_ROLE' } });
    render(<FieldSeasonReports />);
    expect(await screen.findByText("Your login can't see this report")).toBeInTheDocument();
  });

  it('builds the print copy only while printing', async () => {
    answer([acres()]);
    render(<FieldSeasonReports />);
    await screen.findByText('40.00 acres on 1 line');
    expect(document.querySelector('.crx-print-report')).toBeNull();
    fireEvent(window, new Event('beforeprint'));
    expect(document.querySelector('.crx-print-report')).toHaveTextContent('All services · 40.00 acres on 1 line');
    fireEvent(window, new Event('afterprint'));
    await waitFor(() => expect(document.querySelector('.crx-print-report')).toBeNull());
  });
});
