import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import FieldSeasonReports from './FieldSeasonReports';
import { computeSeason } from '../utils/season';

const { rpc, exportToCSV, phone } = vi.hoisted(() => ({ rpc: vi.fn(), exportToCSV: vi.fn(), phone: { on: false } }));
vi.mock('../lib/db', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/db')>()), supabaseUntyped: { rpc } }));
vi.mock('../lib/csvExport', () => ({ exportToCSV }));
vi.mock('../hooks/useIsPhone', async (importOriginal) => ({ ...(await importOriginal<typeof import('../hooks/useIsPhone')>()), useIsPhone: () => phone.on }));

const blend = (over = {}) => ({
  load_id: 'l1', load_date: '2026-10-05', vehicle_name: 'Rig 1', jobs: [{ job_number: 'JOB-1', grower_id: 'g1', grower_name: 'Grower One' }],
  work: [], product_name: 'Herbicide A', amount: 10.12345, unit: 'gal', sourced_from: '(customer)', customer_supplied: true, ...over,
});
type AcresLine = { acres: number; grower_id: string | null; grower_name: string; outside_vendor_id: string | null; outside_vendor_name: string | null };
const service = { application_service_id: 's1', application_service_name: 'Ground', outside_vendor_id: null, outside_vendor_name: null };
const acres = (over: Partial<AcresLine> & { record_id?: string; billed_by_crx?: boolean } = {}) => ({
  source: 'crew', record_id: 'r1', record_number: null, application_date: '2026-10-05', job_number: 'JOB-1', grower_id: 'g1', grower_name: 'Grower One', field_name: 'North', note: null,
  acres: 40, products: [], ...service, billed_by_crx: true, ...over,
});
const held = (over = {}) => ({
  record_id: 'r9', record_number: null, application_date: '2026-10-05', job_id: 'j9', job_number: 'JOB-9', customer_name: 'Grower Nine', field_name: 'North', note: null, acres: 25,
  reason: 'job_open', may_repeat: false, completed_acres_in_totals: 0, ...service, ...over,
});
/** What the database adds up from the rows. */
const totalsOf = (rows: AcresLine[]) => {
  const sum = (list: { acres: number }[]) => list.reduce((total, row) => total + row.acres, 0);
  const names = (list: typeof rows) => [...new Set(list.map((r) => r.grower_name))].sort();
  const known = rows.filter((r) => r.grower_id !== null);
  const unknown = rows.filter((r) => r.grower_id === null);
  return {
    acres: sum(rows),
    totals_by_grower: names(known).map((n) => ({ grower_id: known.find((r) => r.grower_name === n)!.grower_id, grower_name: n, acres: sum(known.filter((r) => r.grower_name === n)) })),
    payer_not_known: names(unknown).map((n) => ({ reason: n, acres: sum(unknown.filter((r) => r.grower_name === n)) })),
  };
};
const seasonAnswer = (rows: AcresLine[], notIn: { held?: unknown[]; blend_only?: unknown[] } = {}) => ({
  rows, held: [], blend_only: [], ...notIn, ...totalsOf(rows),
  totals_by_service: [...new Set(rows.map((r) => r.outside_vendor_id))].map((vendor) => {
    const own = rows.filter((r) => r.outside_vendor_id === vendor);
    return { ...service, outside_vendor_id: vendor, outside_vendor_name: own[0].outside_vendor_name, ...totalsOf(own) };
  }),
});
const answer = (rows: unknown[]) => rpc.mockImplementation((name: string) => Promise.resolve({
  data: name === 'get_field_blend_report' ? { rows } : seasonAnswer([]), error: null }));
const answerAcres = (rows: AcresLine[], notIn: { held?: unknown[]; blend_only?: unknown[] } = {}) =>
  rpc.mockResolvedValue({ data: seasonAnswer(rows, notIn), error: null });
const openBlend = () => { render(<FieldSeasonReports />); fireEvent.click(screen.getByRole('tab', { name: 'Blend report' })); };
const SUMMARY = '1 product line from 1 load; 1 load has no spraying logged';

beforeEach(() => { rpc.mockReset(); exportToCSV.mockReset(); phone.on = false; });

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
    expect(columns).toHaveLength(15);
    expect(filename).toBe(`season_acres_season_${computeSeason()}_ground_air_co`);

    // The service stays picked in a season it has no acres in, and on the other tab and back.
    answerAcres([acres()]);
    fireEvent.click(screen.getByRole('button', { name: new RegExp(String(computeSeason())) }));
    fireEvent.click(await screen.findByRole('option', { name: String(computeSeason() - 1) }));
    expect(await screen.findByText('No finished acres for this service in this season')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Ground · Air Co/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Ground · Air Co (none this season)' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Blend report' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Season acres' }));
    expect(await screen.findByText('No finished acres for this service in this season')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Ground · Air Co/ })).toBeInTheDocument();
  });

  it('shows acres that are not in the totals on screen, in print and in the CSV, even when nothing counts yet', async () => {
    answerAcres([], { held: [held(), held({ job_id: 'j8', job_number: 'JOB-8', reason: 'no_field', field_name: null, completed_acres_in_totals: 55, acres: 60 })] });
    render(<FieldSeasonReports />);
    expect(await screen.findByText('25.00 acres are waiting and are not in the totals.')).toBeInTheDocument();
    expect(screen.getByText('No finished acres for this season')).toBeInTheDocument();
    expect(screen.getByText(/^Figures read \d/)).toBeInTheDocument();
    expect(document.querySelector('#acres-acres-by-service')).toHaveTextContent('Report total0.00 ac');
    fireEvent(window, new Event('beforeprint'));
    const print = document.querySelector('.crx-print-report');
    expect(print).toHaveTextContent('Report total0.00 ac');
    expect(print).toHaveTextContent('Job not finished25.00 ac');
    expect(print).toHaveTextContent('JOB-9 · Grower Nine · North · 10/05/2026 · Ground25.00 ac');
    expect(print).toHaveTextContent('Beside Complete Job acres60.00 ac');
    expect(print).toHaveTextContent('60.00 acres may already be in the totals another way. The records do not say.');
    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    expect(exportToCSV.mock.calls[0][0].slice(0, 3)).toEqual([
      { date: 'Report total', total: '0' },
      expect.objectContaining({ date: 'Not in totals: job not finished', job: 'JOB-9', waiting: '25' }),
      expect.objectContaining({ date: 'Not in totals: beside complete job acres', job: 'JOB-8', maybe: '60', completed: '55' }),
    ]);
  });

  it('keeps acres nobody is known to pay for out of every grower total, on screen, in print and in the CSV', async () => {
    answerAcres([acres(), acres({ record_id: 'r2', grower_id: null, grower_name: 'Crew-added field: check who pays', acres: 17 })]);
    render(<FieldSeasonReports />);
    await screen.findByText('57.00 acres on 2 lines');
    expect(document.querySelector('#acres-acres-by-service')).toHaveTextContent('Ground57.00 acReport total57.00 ac');
    fireEvent(window, new Event('beforeprint'));
    const growers = document.querySelectorAll('#acres-acres-by-grower dl, #print-acres-acres-by-grower dl');
    const unknown = document.querySelectorAll('#acres-check-who-pays, #print-acres-check-who-pays');
    expect([growers.length, unknown.length]).toEqual([2, 2]); // the screen and the print copy
    const ids = [...document.querySelectorAll('[id]')].map((el) => el.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
    growers.forEach((list) => expect(list).toHaveTextContent(/^Grower One40.00 ac$/));
    unknown.forEach((card) => expect(card).toHaveTextContent("in no grower's total.Crew-added field: check who pays17.00 ac"));
    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    expect(exportToCSV.mock.calls[0][0].slice(2, 6)).toEqual([
      { date: 'Service total', service: 'Ground', total: '57' }, { date: 'Grower total', grower: 'Grower One', total: '40' },
      { date: 'In no grower total', field: 'Crew-added field: check who pays', total: '17' }, { date: 'Report total', total: '57' },
    ]);
  });

  it('says the product amounts are the spray record\'s, on screen, on a phone, in print and in the CSV', async () => {
    const note = 'Product amounts are the ones on the spray record, which can differ from the tank amounts on the job when the gallons per acre do not match the tank.';
    const label = 'Product on the spray record (whole pass)';
    answerAcres([{ ...acres(), products: [{ product_name: 'Herbicide A', quantity: 5.2, unit: 'gal', customer_supplied: false }] } as AcresLine]);
    phone.on = true;
    const { unmount } = render(<FieldSeasonReports />);
    expect(await screen.findByText(`${label}: Herbicide A 5.2 gal`)).toBeInTheDocument();
    unmount();
    phone.on = false;
    render(<FieldSeasonReports />);
    expect(await screen.findByRole('columnheader', { name: label })).toBeInTheDocument();
    expect(screen.getByText(note)).toBeInTheDocument();
    fireEvent(window, new Event('beforeprint'));
    const print = document.querySelector('.crx-print-report');
    expect(print).toHaveTextContent(label);
    expect(print).toHaveTextContent(note);
    fireEvent(window, new Event('afterprint'));
    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    const [lines, columns] = exportToCSV.mock.calls[0];
    expect(columns).toContainEqual({ key: 'products', header: label });
    expect(lines).toContainEqual({ date: note });
  });

  it('prints the database totals, never its own sum of the rows', async () => {
    const report = seasonAnswer([acres()]);
    rpc.mockResolvedValue({ data: { ...report, acres: 41, totals_by_grower: [{ ...report.totals_by_grower[0], acres: 42 }], totals_by_service: [{ ...report.totals_by_service[0], acres: 43 }] }, error: null });
    render(<FieldSeasonReports />);
    expect(await screen.findByText('41.00 acres on 1 line')).toBeInTheDocument();
    expect(document.querySelector('#acres-acres-by-grower')).toHaveTextContent('Grower One42.00 ac');
    expect(document.querySelector('#acres-acres-by-service')).toHaveTextContent('Ground43.00 ac');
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
    // The page opens on Season acres, so only the blend read fails: a one-time failure would be used up there.
    answer([]);
    render(<FieldSeasonReports />);
    await screen.findByText('No finished acres for this season');
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'connection lost' } });
    fireEvent.click(screen.getByRole('tab', { name: 'Blend report' }));
    expect(await screen.findByText('Blend report could not be loaded')).toBeInTheDocument();
    expect(rpc).toHaveBeenLastCalledWith('get_field_blend_report', expect.anything());
    await expect(rpc.mock.results.at(-1)!.value).resolves.toMatchObject({ error: { message: 'connection lost' } });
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
