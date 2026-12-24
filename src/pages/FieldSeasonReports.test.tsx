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
const service = { application_service_id: 's1', application_service_name: 'Ground', outside_vendor_id: null, outside_vendor_name: null };
const acres = (over = {}) => ({
  source: 'crew', record_id: 'r1', application_date: '2026-10-05', job_number: 'JOB-1', grower_id: 'g1', grower_name: 'Grower One', field_name: 'North', note: null,
  acres: 40, products: [], ...service, billed_by_crx: true, ...over,
});
const held = (over = {}) => ({
  application_date: '2026-10-05', job_id: 'j9', job_number: 'JOB-9', customer_name: 'Grower Nine', field_name: 'North', note: null, acres: 25,
  reason: 'job_open', may_repeat: false, completed_acres_counted: false, ...service, ...over,
});
const answer = (rows: unknown[]) => rpc.mockImplementation((name: string) => Promise.resolve({
  data: name === 'get_field_blend_report' ? { rows } : { rows: [], held: [], blend_only: [] }, error: null }));
const answerAcres = (rows: unknown[], notIn: { held?: unknown[]; blend_only?: unknown[] } = {}) =>
  rpc.mockResolvedValue({ data: { rows, held: [], blend_only: [], ...notIn }, error: null });
const openBlend = () => { render(<FieldSeasonReports />); fireEvent.click(screen.getByRole('tab', { name: 'Blend report' })); };
const SUMMARY = '1 product line from 1 load; 1 load has no spraying logged';

beforeEach(() => { rpc.mockReset(); exportToCSV.mockReset(); });

describe('season acres', () => {
  it('totals acres by service and grower, filters by service, and exports exactly what is shown', async () => {
    answerAcres([acres(), acres({ record_id: 'r2', outside_vendor_id: 'v1', outside_vendor_name: 'Air Co', acres: 12.5, billed_by_crx: false })], { held: [held()] });
    render(<FieldSeasonReports />);
    expect(await screen.findByText('52.50 acres on 2 lines')).toBeInTheDocument();
    expect(screen.getByText('25.00 acres are waiting and are not in the totals.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /All services/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Ground · Air Co' }));
    expect(await screen.findByText('12.50 acres on 1 line')).toBeInTheDocument();
    expect(screen.queryByText('Not in the totals')).not.toBeInTheDocument(); // that pass was the other service
    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    const [lines, columns, filename] = exportToCSV.mock.calls[0];
    expect(lines.slice(0, 7)).toEqual([
      expect.objectContaining({ job: 'JOB-1', acres: '12.5', service: 'Ground · Air Co', billed: 'No' }),
      { date: 'Service total', service: 'Ground · Air Co', total: '12.5' }, { date: 'Grower total', grower: 'Grower One', total: '12.5' },
      { date: 'Report total', total: '12.5' }, {},
      { date: expect.stringMatching(new RegExp(`^Season acres · Season ${computeSeason()} · Ground · Air Co · Figures read \\d`)) }, { date: 'How to read these numbers' },
    ]);
    expect(columns).toHaveLength(11);
    expect(filename).toBe(`season_acres_season_${computeSeason()}_ground_air_co`);

    // The service stays picked in a season it has no acres in, and on the other tab and back.
    answerAcres([acres()]);
    fireEvent.click(screen.getByRole('button', { name: new RegExp(String(computeSeason())) }));
    fireEvent.click(await screen.findByRole('option', { name: String(computeSeason() - 1) }));
    expect(await screen.findByText('No finished acres for this service in this season')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Blend report' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Season acres' }));
    expect(await screen.findByText('No finished acres for this service in this season')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Ground · Air Co/ })).toBeInTheDocument();
  });

  it('shows acres that are not in the totals on screen, in print and in the CSV, even when nothing counts yet', async () => {
    answerAcres([], { held: [held(), held({ job_id: 'j8', job_number: 'JOB-8', reason: 'no_field', field_name: null, completed_acres_counted: true, acres: 60 })] });
    render(<FieldSeasonReports />);
    expect(await screen.findByText('25.00 acres are waiting and are not in the totals.')).toBeInTheDocument();
    expect(screen.getByText('No finished acres for this season')).toBeInTheDocument();
    fireEvent(window, new Event('beforeprint'));
    const print = document.querySelector('.crx-print-report');
    expect(print).toHaveTextContent('Job not finished25.00 ac');
    expect(print).toHaveTextContent('JOB-9 · Grower Nine · 1 pass25.00 ac');
    expect(print).toHaveTextContent('Already counted from Complete Job60.00 ac');
    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    expect(exportToCSV.mock.calls[0][0].slice(0, 3)).toEqual([
      { date: 'Report total', total: '0' },
      expect.objectContaining({ date: 'Not in totals: job not finished', job: 'JOB-9', missing: '25' }),
      expect.objectContaining({ date: 'Not in totals: already counted from complete job', job: 'JOB-8', missing: '' }),
    ]);
  });

  it('gives acres nobody is known to pay for a line of their own', async () => {
    answerAcres([acres(), acres({ record_id: 'r2', grower_id: null, grower_name: 'Crew-added field: check who pays', acres: 17 })]);
    render(<FieldSeasonReports />);
    await screen.findByText('57.00 acres on 2 lines');
    expect(document.querySelector('#acres-acres-by-grower')).toHaveTextContent('Crew-added field: check who pays17.00 acGrower One40.00 ac');
  });

  it('shows a failed read as a failure with a retry, never as an empty report', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'connection lost' } });
    render(<FieldSeasonReports />);
    expect(await screen.findByText('Season acres could not be loaded')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Print' })).toBeDisabled();
    answerAcres([acres()]);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('40.00 acres on 1 line')).toBeInTheDocument();
  });
});

describe('blend report', () => {
  it('marks customer-supplied product and loads nobody has sprayed from, and exports exactly what is shown', async () => {
    answer([blend()]);
    openBlend();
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
    openBlend();
    expect(await screen.findByText('No field loads found')).toBeInTheDocument();
    expect(screen.getByText(/A product corrected to zero is not listed, unless/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Print' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Download CSV' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: new RegExp(String(computeSeason())) }));
    fireEvent.click(await screen.findByRole('option', { name: String(computeSeason() - 1) }));
    await waitFor(() => expect(rpc).toHaveBeenLastCalledWith('get_field_blend_report', { p_season: computeSeason() - 1, p_from: null, p_to: null }));
  });

  it('shows a failed read as a failure with a retry, never as an empty report', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'connection lost' } });
    openBlend();
    expect(await screen.findByText('Blend report could not be loaded')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Print' })).toBeDisabled();
    answer([blend()]);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(SUMMARY)).toBeInTheDocument();
  });

  it('tells a refused login what it needs', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'INSUFFICIENT_ROLE' } });
    openBlend();
    expect(await screen.findByText("Your login can't see this report")).toBeInTheDocument();
  });

  it('builds the print copy only while printing', async () => {
    answer([blend()]);
    openBlend();
    await screen.findByText(SUMMARY);
    expect(document.querySelector('.crx-print-report')).toBeNull();
    fireEvent(window, new Event('beforeprint'));
    expect(document.querySelector('.crx-print-report')).toHaveTextContent(`All dates · ${SUMMARY}`);
    fireEvent(window, new Event('afterprint'));
    await waitFor(() => expect(document.querySelector('.crx-print-report')).toBeNull());
  });
});
