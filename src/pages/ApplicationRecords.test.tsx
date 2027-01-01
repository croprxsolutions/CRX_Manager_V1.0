import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildInMemoryQuery } from '../test-utils/inMemoryQuery';
import { correctionStatusColumn } from '../lib/beingCorrected';
import ApplicationRecords from './ApplicationRecords';

const { from, toast, exportToCSV } = vi.hoisted(() => ({ from: vi.fn(), toast: vi.fn(), exportToCSV: vi.fn() }));

vi.mock('../lib/db', () => ({ supabase: { from } }));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../lib/csvExport', () => ({ exportToCSV, fmtDateCSV: vi.fn() }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ role: 'applicator' }) }));
vi.mock('../components/LotsEditorModal', () => ({ default: () => null }));

const records = ['a', 'b'].map((id) => ({
  id,
  customer_id: id,
  customer: { farm_name: `Farm ${id.toUpperCase()}` },
  record_number: `Record ${id.toUpperCase()}`,
  application_date: '2026-11-02',
  applicator_name: 'Sam',
}));

const customers = records.map((record) => ({ id: record.customer_id, ...record.customer, is_active: true }));

type Reply = { data: typeof records | null; error: { message: string } | null; count: number | null };

function delayNextRead() {
  let resolve!: (reply: Reply) => void;
  const pending = new Promise<Reply>((done) => { resolve = done; });
  from.mockImplementationOnce((table: string) => {
    expect(table).toBe('application_records');
    const query = buildInMemoryQuery(records);
    query.then = pending.then.bind(pending);
    return query;
  });
  return (reply: Reply) => act(() => { resolve(reply); });
}

const selectCustomer = (value: string) => fireEvent.change(screen.getByLabelText('Filter by customer'), { target: { value } });
const exportButton = () => screen.getByRole('button', { name: 'Export CSV' });

beforeEach(() => {
  vi.clearAllMocks();
  from.mockImplementation((table: string) => buildInMemoryQuery(table === 'customers_crew' ? customers : records));
});

afterEach(() => { from.mockReset(); });

it.each([
  ['2026-03-15T05:15:00Z', '2026-02-14', '2026-03-15'],
  ['2026-11-14T04:45:00Z', '2026-10-15', '2026-11-13'],
])('#4031 includes exactly 30 Chicago dates across clock changes at %s', async (now, start, end) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(new Date(now));
    const { container } = render(<ApplicationRecords />);
    await screen.findByText('Record A');
    fireEvent.click(screen.getByRole('button', { name: 'Last 30 Days' }));
    expect(Array.from(container.querySelectorAll<HTMLInputElement>('input[type=date]'), input => input.value))
      .toEqual([start, end]);
  } finally {
    vi.useRealTimers();
  }
});

it('clears the previous farm while loading and after failure, then exports only the selected farm after retry', async () => {
  render(<ApplicationRecords />);
  expect(exportButton()).toBeDisabled();
  await screen.findByRole('option', { name: 'Farm A' });
  selectCustomer('a');
  await screen.findByText('Record A');
  expect(exportButton()).toBeEnabled();

  const finish = delayNextRead();
  selectCustomer('b');
  expect(exportButton()).toBeDisabled();
  expect(screen.queryByText('Record A')).not.toBeInTheDocument();
  fireEvent.click(exportButton());
  expect(exportToCSV).not.toHaveBeenCalled();

  await finish({ data: null, error: { message: 'Read failed' }, count: null });
  expect(screen.getByRole('alert')).toHaveTextContent('This list could not be loaded');
  expect(screen.queryByText('Record A')).not.toBeInTheDocument();
  expect(exportButton()).toBeDisabled();

  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByText('Record B');
  await act(async () => { fireEvent.click(exportButton()); });
  expect(exportToCSV).toHaveBeenCalledWith([expect.objectContaining({ record_number: 'Record B' })], expect.any(Array), 'application_records_Farm-B');
});

it('ignores a preceding filter response that arrives after the selected farm loads', async () => {
  render(<ApplicationRecords />);
  await screen.findByRole('option', { name: 'Farm A' });

  const finish = delayNextRead();
  selectCustomer('a');
  selectCustomer('b');
  await screen.findByText('Record B');
  await finish({ data: [records[0]], error: null, count: 1 });

  expect(screen.queryByText('Record A')).not.toBeInTheDocument();
  await act(async () => { fireEvent.click(exportButton()); });
  expect(exportToCSV).toHaveBeenCalledWith([expect.objectContaining({ record_number: 'Record B' })], expect.any(Array), 'application_records_Farm-B');
});

it('reads the records again for an export, so a correction started since the list loaded is marked in the file and on screen', async () => {
  render(<ApplicationRecords />);
  await screen.findByText('Record A');
  expect(screen.queryByText('Being corrected')).not.toBeInTheDocument();

  const now = records.map((record) => ({ ...record, being_corrected: record.id === 'b' }));
  from.mockImplementation((table: string) => buildInMemoryQuery(table === 'customers_crew' ? customers : now));
  await act(async () => { fireEvent.click(exportButton()); });
  expect(exportToCSV).toHaveBeenCalledWith(
    expect.arrayContaining([expect.objectContaining({ record_number: 'Record B', being_corrected: true })]),
    expect.arrayContaining([correctionStatusColumn]), 'application_records');
  expect(screen.getByText('Being corrected').closest('tr')).toHaveTextContent('Record B');
});

it('exports nothing when the fresh read fails, and one file when Export is pressed twice', async () => {
  render(<ApplicationRecords />);
  await screen.findByText('Record A');
  const finish = delayNextRead();
  fireEvent.click(exportButton());
  fireEvent.click(exportButton());
  await finish({ data: records, error: null, count: records.length });
  await screen.findByText('Record A');
  expect(exportToCSV).toHaveBeenCalledOnce();

  exportToCSV.mockClear();
  const fail = delayNextRead();
  fireEvent.click(exportButton());
  await fail({ data: null, error: { message: 'Read failed' }, count: null });
  expect(exportToCSV).not.toHaveBeenCalled();
  expect(toast).toHaveBeenLastCalledWith('error', 'Failed to load application records');
});

it('keeps a field filed at 0 acres and its farm, and says so beside the name', async () => {
  const field = (field_name: string, farm: string) => ({ field_name, customer_id: farm, customer: { farm_name: `Farm ${farm.toUpperCase()}` } });
  const filed = (...acres: Array<number | null>) => acres.map((one, at) => ({ id: String(at), sort_order: at, acres: one, field: at === 0 ? field('North Eighty', 'a') : field('Olson East', 'b') }));
  const skipped = { ...records[0], customer: { farm_name: 'Farm A' }, application_record_fields: filed(75.1, 0) };
  const blankPlans = { ...records[0], id: 'z', record_number: 'Record Z', customer: { farm_name: 'Farm A' }, application_record_fields: filed(0, 0) };
  const unknown = { ...records[0], id: 'n', record_number: 'Record N', customer: { farm_name: 'Farm A' }, application_record_fields: filed(75.1, null) };
  from.mockImplementation((table: string) => buildInMemoryQuery(table === 'customers_crew' ? customers : [skipped, blankPlans, unknown]));
  render(<ApplicationRecords />);
  const row = async (number: string) => (await screen.findByText(number)).closest('tr');
  expect(await row('Record A')).toHaveTextContent('North Eighty, Olson East (0 ac)');
  expect(await row('Record Z')).toHaveTextContent('North Eighty (0 ac), Olson East (0 ac)');
  expect(await row('Record N')).toHaveTextContent('North Eighty, Olson East');
  expect(await row('Record N')).not.toHaveTextContent('0 ac');
  for (const number of ['Record A', 'Record Z', 'Record N']) expect(await row(number)).toHaveTextContent('Farm A, Farm B');
  await screen.findByRole('option', { name: 'Farm B' });
  selectCustomer('b');
  expect(await screen.findByText('Record A')).toBeInTheDocument();
  expect(screen.getByText('Record Z')).toBeInTheDocument();
});

it('offers an inactive farm too, so its records can still be found', async () => {
  from.mockImplementation((table: string) => buildInMemoryQuery(table === 'customers_crew' ? [customers[0], { ...customers[1], is_active: false }] : records));
  render(<ApplicationRecords />);
  await screen.findByRole('option', { name: 'Farm B (inactive)' });
  selectCustomer('b');
  expect(await screen.findByText('Record B')).toBeInTheDocument();
  expect(screen.queryByText('Record A')).not.toBeInTheDocument();
});

it('names every field and every farm of a record, finds it under each farm, and leaves the others out of one customer\'s file', async () => {
  const field = (field_name: string, farm: string) => ({ field_name, customer_id: farm, customer: { farm_name: `Farm ${farm.toUpperCase()}` } });
  const shared = {
    ...records[0], field: field('North Eighty', 'a'),
    application_record_fields: [
      { id: '3', sort_order: 2, field: field('Olson East', 'b') },
      { id: '1', sort_order: 0, field: field('North Eighty', 'a') },
      { id: '2', sort_order: 1, field: field('South Forty', 'a') },
      // A field this login may not read, and one whose owner's name it may not.
      { id: '4', sort_order: 3, field: null },
      { id: '5', sort_order: 4, field: { ...field('Far Side', 'x'), customer: null } },
    ],
  };
  const old = { ...records[1], id: 'c', customer_id: 'c', customer: null, record_number: 'Record C', field: field('Back Ten', 'c'), application_record_fields: [] };
  from.mockImplementation((table: string) => buildInMemoryQuery(table === 'customers_crew' ? customers : [shared, old]));
  render(<ApplicationRecords />);
  const row = async (number: string) => (await screen.findByText(number)).closest('tr');
  expect(await row('Record A')).toHaveTextContent('North Eighty, South Forty, Olson East, Far Side');
  expect(await row('Record A')).toHaveTextContent('Farm A, Farm B, another farm');
  expect(await row('Record C')).toHaveTextContent('Back Ten');
  expect(await row('Record C')).toHaveTextContent('Unknown');

  // The file of all customers is the office's: it reads as the screen does.
  const everyone = { customer_name: 'Farm A, Farm B, another farm', field_name: 'North Eighty, South Forty, Olson East, Far Side' };
  await act(async () => { fireEvent.click(exportButton()); });
  expect(exportToCSV).toHaveBeenLastCalledWith(expect.arrayContaining([expect.objectContaining(everyone)]), expect.arrayContaining([{ key: 'total_acres', header: 'Acres' }]), 'application_records');

  await screen.findByRole('option', { name: 'Farm B' });
  selectCustomer('b');
  await screen.findByText('Record A');
  expect(screen.queryByText('Record C')).not.toBeInTheDocument();
  await act(async () => { fireEvent.click(exportButton()); });
  expect(exportToCSV).toHaveBeenLastCalledWith([expect.objectContaining({ customer_name: 'Farm B', field_name: 'Olson East' })], expect.arrayContaining([{ key: 'total_acres', header: 'Acres (part, if shared)' }]), 'application_records_Farm-B');
  expect(await row('Record A')).toHaveTextContent(everyone.customer_name);

  await screen.findByText('Record A');
  const search = screen.getByPlaceholderText('Search records...');
  fireEvent.change(search, { target: { value: 'olson east' } });
  expect(await screen.findByText('Record A')).toBeInTheDocument();
});

it('puts one customer\'s own acres in that customer\'s file, and the whole record only where it is theirs', async () => {
  const field = (field_name: string, farm: string) => ({ field_name, customer_id: farm, customer: { farm_name: `Farm ${farm.toUpperCase()}` } });
  const filed = (...fields: Array<[string, string, number | null]>) => fields.map(([name, farm, acres], at) => ({ id: String(at), sort_order: at, acres, field: field(name, farm) }));
  const record = (id: string, customer: string, total_acres: number, ...fields: Array<[string, string, number | null]>) => ({
    ...records[0], id, record_number: `Record ${id}`, customer_id: customer, customer: { farm_name: `Farm ${customer.toUpperCase()}` }, total_acres, application_record_fields: filed(...fields),
  });
  from.mockImplementation((table: string) => buildInMemoryQuery(table === 'customers_crew' ? customers : [
    record('shared', 'b', 100.3, ['North', 'a', 40.1], ['East', 'b', 40], ['South', 'a', 20.2]),
    record('own', 'a', 60, ['North', 'a', 40], ['South', 'a', 20]),
    record('sold', 'a', 30, ['West', 'b', 30]),
    record('blank', 'a', 70, ['North', 'a', null], ['East', 'b', 70]),
    record('skipped', 'a', 70, ['North', 'a', 0], ['South', 'a', 30], ['East', 'b', 40]),
  ]));
  render(<ApplicationRecords />);
  await screen.findByRole('option', { name: 'Farm A' });
  selectCustomer('a');
  await screen.findByText('Record shared');
  expect(screen.getByText(/The CSV for one customer names only that customer/)).toBeInTheDocument();
  await act(async () => { fireEvent.click(exportButton()); });
  const rows = exportToCSV.mock.lastCall![0] as Array<Record<string, unknown>>;
  expect(Object.fromEntries(rows.map((r) => [r.id, [r.customer_name, r.field_name, r.total_acres]]))).toEqual({
    shared: ['Farm A', 'North, South', 60.3],
    own: ['Farm A', 'North, South', 60],
    sold: ['Farm A', 'West', 30],
    blank: ['Farm A', 'North', null],
    skipped: ['Farm A', 'North (0 ac), South', 30],
  });
});

describe('records of a job closed pass by pass, in one customer\'s file', () => {
  // Every pass is filed under the job's customer, Farm A, also on Farm B's field.
  const pass = (id: string, field_name: string, owner: string | null) => ({
    ...records[0], id, record_number: `Record ${id}`, source_type: 'job', source_id: 'job-1', job_applied_record_id: `pass-${id}`, total_acres: 25,
    application_record_fields: [{ id, sort_order: 0, acres: 25, field: owner && { field_name, customer_id: owner, customer: { farm_name: `Farm ${owner.toUpperCase()}` } } }],
  });
  const exportFor = async (rows: unknown[]) => {
    from.mockImplementation((table: string) => buildInMemoryQuery(table === 'customers_crew' ? customers : rows as never[]));
    render(<ApplicationRecords />);
    await screen.findByRole('option', { name: 'Farm A' });
    selectCustomer('a');
    await screen.findAllByText(/^Record /);
    await act(async () => { fireEvent.click(exportButton()); });
  };

  it('leaves out the passes on a field the customer does not own, or that this person may not read, and says how many', async () => {
    await exportFor([pass('own', 'North', 'a'), pass('theirs', 'East', 'b'), pass('hidden', 'West', null)]);
    const rows = exportToCSV.mock.lastCall![0] as Array<Record<string, unknown>>;
    expect(rows.map((r) => [r.id, r.customer_name, r.field_name])).toEqual([['own', 'Farm A', 'North']]);
    expect(screen.getByText('Record theirs')).toBeInTheDocument();
    expect(toast).toHaveBeenLastCalledWith('success', 'Application records exported, without 2 on fields this customer does not own');
  });

  it('exports nothing when that leaves no record', async () => {
    await exportFor([pass('theirs', 'East', 'b')]);
    expect(exportToCSV).not.toHaveBeenCalled();
    expect(toast).toHaveBeenLastCalledWith('info', expect.stringContaining('nothing to export'));
  });
});
