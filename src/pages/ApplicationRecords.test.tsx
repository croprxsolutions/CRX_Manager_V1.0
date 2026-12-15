import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { buildInMemoryQuery } from '../test-utils/inMemoryQuery';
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
  fireEvent.click(exportButton());
  expect(exportToCSV).toHaveBeenCalledWith([expect.objectContaining({ record_number: 'Record B' })], expect.any(Array), 'application_records');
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
  fireEvent.click(exportButton());
  expect(exportToCSV).toHaveBeenCalledWith([expect.objectContaining({ record_number: 'Record B' })], expect.any(Array), 'application_records');
});
