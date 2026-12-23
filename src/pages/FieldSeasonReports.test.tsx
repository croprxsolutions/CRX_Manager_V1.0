import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import FieldSeasonReports from './FieldSeasonReports';
import { computeSeason } from '../utils/season';

const { rpc, exportToCSV } = vi.hoisted(() => ({ rpc: vi.fn(), exportToCSV: vi.fn() }));
vi.mock('../lib/db', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/db')>()), supabaseUntyped: { rpc } }));
vi.mock('../lib/csvExport', () => ({ exportToCSV }));

const blend = (over = {}) => ({
  load_id: 'l1', load_date: '2026-10-05', vehicle_name: 'Rig 1', jobs: [{ job_number: 'JOB-1', grower_id: 'g1', grower_name: 'Grower One' }],
  work: [], product_name: 'Herbicide A', amount: 10.12345, unit: 'gal', sourced_from: '(customer)', customer_supplied: true, ...over,
});
const answer = (rows: unknown[]) => rpc.mockResolvedValue({ data: { rows }, error: null });
const SUMMARY = '1 product line from 1 load; 1 load has no spraying logged';

beforeEach(() => { rpc.mockReset(); exportToCSV.mockReset(); });

describe('FieldSeasonReports', () => {
  it('marks customer-supplied product and loads nobody has sprayed from, and exports exactly what is shown', async () => {
    answer([blend()]);
    render(<FieldSeasonReports />);
    expect(await screen.findByText(SUMMARY)).toBeInTheDocument();
    const table = within(screen.getByRole('table'));
    expect(table.getByText('Customer supplied')).toBeInTheDocument();
    expect(table.getByText('No spraying logged from this load')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    const [lines, columns, filename] = exportToCSV.mock.calls[0];
    expect(lines.slice(0, 4)).toEqual([
      expect.objectContaining({ jobs: 'JOB-1', product: 'Herbicide A', amount: '10.12345', source: 'Customer supplied', work: 'No spraying logged from this load' }), {},
      { date: expect.stringMatching(new RegExp(`^Blend report · Season ${computeSeason()} · All dates · Figures read \\d`)) }, { date: 'How to read these numbers' },
    ]);
    expect(columns).toHaveLength(10);
    expect(filename).toBe(`blend_report_season_${computeSeason()}_all_dates`);
  });

  it('reads the season that is picked, and an empty one offers no print or download', async () => {
    answer([]);
    render(<FieldSeasonReports />);
    expect(await screen.findByText('No field loads found')).toBeInTheDocument();
    expect(screen.getByText(/A product corrected to zero is not listed/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Print' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Download CSV' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: new RegExp(String(computeSeason())) }));
    fireEvent.click(await screen.findByRole('option', { name: String(computeSeason() - 1) }));
    await waitFor(() => expect(rpc).toHaveBeenLastCalledWith('get_field_blend_report', { p_season: computeSeason() - 1, p_from: null, p_to: null }));
  });

  it('shows a failed read as a failure with a retry, never as an empty report', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'connection lost' } });
    render(<FieldSeasonReports />);
    expect(await screen.findByText('Blend report could not be loaded')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Print' })).toBeDisabled();
    answer([blend()]);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(SUMMARY)).toBeInTheDocument();
  });

  it('tells a refused login what it needs', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'INSUFFICIENT_ROLE' } });
    render(<FieldSeasonReports />);
    expect(await screen.findByText("Your login can't see this report")).toBeInTheDocument();
  });

  it('builds the print copy only while printing', async () => {
    answer([blend()]);
    render(<FieldSeasonReports />);
    await screen.findByText(SUMMARY);
    expect(document.querySelector('.crx-print-report')).toBeNull();
    fireEvent(window, new Event('beforeprint'));
    expect(document.querySelector('.crx-print-report')).toHaveTextContent(`All dates · ${SUMMARY}`);
    fireEvent(window, new Event('afterprint'));
    await waitFor(() => expect(document.querySelector('.crx-print-report')).toBeNull());
  });
});
