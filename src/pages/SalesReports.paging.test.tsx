/**
 * SalesReports.paging.test.tsx — Goal 4: the sales report reads every line.
 *
 * get_sales_detail_report returns one row per order line, and the server silently cuts
 * a function's rows off at 1,000, so the report's totals used to stop there. The fake
 * server below behaves like PostgREST: no reply holds more than 1,000 rows, `.range()`
 * returns that slice, and `{ count: 'exact' }` gets the count of every row.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

type Row = Record<string, unknown>;

const H = vi.hoisted(() => ({
  auth: { role: 'sales_rep' as 'admin' | 'sales_rep' },
  tables: {} as Record<string, Row[]>,
  functions: {} as Record<string, Row[]>,
  failPage: null as { source: string; from: number } | null,
  totalThrows: false,
  // While set, report-function reads wait for it, like a slow network.
  hold: null as Promise<void> | null,
  // The columns each read sorted on, by table or function.
  orders: {} as Record<string, string[]>,
  summaryCalls: [] as Record<string, unknown>[],
  toast: vi.fn(),
}));

const SERVER_ROW_CAP = 1000;

function serverRead(source: string, all: Row[]): Record<string, unknown> {
  let countRequested = false;
  let range: [number, number] | null = null;
  const b: Record<string, unknown> = {};
  const self = () => b;
  for (const m of ['eq', 'not', 'in']) b[m] = self;
  b.limit = (size: number) => { range = [0, size - 1]; return b; };
  const sorted: string[] = [];
  H.orders[source] = sorted;
  b.order = (column: string) => { sorted.push(column); return b; };
  b.select = (_columns: string, options?: { count?: string }) => { countRequested = Boolean(options?.count); return b; };
  b.range = (from: number, to: number) => { range = [from, to]; return b; };
  const settle = () => {
    if (source === 'sales_order_total' && H.totalThrows) throw new Error('Network unavailable');
    if (H.failPage?.source === source && (range?.[0] ?? 0) >= H.failPage.from) {
      return { data: null, error: { message: 'connection reset' }, count: null };
    }
    const [from, to] = range ?? [0, Infinity];
    return { data: all.slice(from, to + 1).slice(0, SERVER_ROW_CAP), error: null, count: countRequested ? all.length : null };
  };
  b.then = (onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) =>
    (source.startsWith('get_') && H.hold ? H.hold : Promise.resolve()).then(settle).then(onFulfilled, onRejected);
  return b;
}

vi.mock('../lib/db', () => ({
  supabase: {
    from: (table: string) => serverRead(table, H.tables[table] ?? []),
    rpc: (name: string, args: Record<string, unknown>, options?: { count?: string }) => {
      const isSummary = name === 'get_sales_summary_report';
      if (isSummary) H.summaryCalls.push(args);
      const source = isSummary && args.p_group_by === 'total' ? 'sales_order_total' : name;
      const grouping = isSummary && args.p_group_by !== 'total' ? `${name}:${args.p_group_by}` : source;
      const fixtures = args.p_product_id ? H.functions[`${grouping}:${args.p_product_id}`] : undefined;
      const read = serverRead(source, fixtures ?? H.functions[grouping] ?? []);
      return (read.select as (c: string, o?: { count?: string }) => unknown)('*', options);
    },
  },
  assertRpcResult: <T,>(data: T) => data,
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => H.auth }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));
vi.mock('../components/products/ProductSearchPicker', () => ({
  default: ({ onSelect }: { onSelect: (product: Row) => void }) => (
    <button type="button" onClick={() => onSelect({ id: 'p1', product_name: 'Roundup' })}>Select Roundup</button>
  ),
}));
vi.mock('../lib/csvExport', () => ({ exportToCSV: vi.fn(), fmtCSV: vi.fn(), fmtDateCSV: vi.fn() }));
// Drawing 1,500 real table rows is slow; the table only reports the rows it was given.
vi.mock('../components/ui/DataTable', () => ({
  default: ({ data }: { data: Row[] }) => (
    <p data-testid="table-rows" data-order-counts={data.map((row) => row.order_count).filter(Boolean).join(',')}>
      {data.length}
    </p>
  ),
}));

import SalesReports from './SalesReports';

const TOTAL = 1500;

const line = (i: number): Row => ({
  order_date: '2026-10-01', order_number: `ORD-${i}`, customer_name: 'Big Farm', customer_id: 'c1',
  product_name: 'Roundup', product_id: 'p1', sku: 'R1', category: 'Herbicide', quantity: 1, unit: 'GL',
  unit_price: 10, total_price: 10, cost: null, profit: null, margin_pct: null, sales_rep_name: 'Rep', invoice_number: null, season: 2027,
});

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  H.auth.role = 'sales_rep';
  H.failPage = null;
  H.hold = null;
  H.totalThrows = false;
  H.orders = {};
  H.summaryCalls = [];
  H.tables = {
    // 1,500 active customers: the customer filter used to list only the first 1,000.
    customers: Array.from({ length: TOTAL }, (_, i) => ({ id: `c${i}`, farm_name: `Farm ${String(i).padStart(4, '0')}` })),
    profile_public_view: [{ id: 'rep-1', full_name: 'Pat Rep' }],
    products: [{ id: 'p1', category: 'Herbicide' }],
  };
  H.functions = { get_sales_detail_report: Array.from({ length: TOTAL }, (_, i) => line(i)) };
});
afterEach(() => { cleanup(); });

const card = (label: string) => screen.getByText(label).parentElement!;

describe('Sales Reports past the 1,000-row server cap', () => {
  it('totals all 1,500 order lines, not the first 1,000', async () => {
    render(<MemoryRouter><SalesReports /></MemoryRouter>);

    await waitFor(() => expect(screen.getByTestId('table-rows')).toHaveTextContent(String(TOTAL)));
    // 1,500 lines at $10.00: a read stopped at 1,000 would show $10,000.00 and 1,000 orders.
    expect(card('Total Revenue')).toHaveTextContent('$15,000');
    expect(card('Orders')).toHaveTextContent('1,500');
  });

  it('sorts the paged report on every column it returns, so pages cannot shift between calls', async () => {
    render(<MemoryRouter><SalesReports /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId('table-rows')).toHaveTextContent(String(TOTAL)));

    const sortedOn = H.orders.get_sales_detail_report;
    expect(sortedOn.slice(0, 3)).toEqual(['order_date', 'customer_name', 'product_name']);
    expect([...sortedOn].sort()).toEqual(Object.keys(line(0)).sort());
  });

  it('cannot export while a report is still loading', async () => {
    let release = () => {};
    H.hold = new Promise<void>((r) => { release = r; });
    render(<MemoryRouter><SalesReports /></MemoryRouter>);

    await waitFor(() => expect(screen.getByRole('button', { name: 'CSV' })).toBeDisabled());
    expect(screen.getByRole('button', { name: 'PDF' })).toBeDisabled();
    release();
    await waitFor(() => expect(screen.getByRole('button', { name: 'CSV' })).toBeEnabled());
    expect(screen.getByTestId('table-rows')).toHaveTextContent(String(TOTAL));
  });

  it('shows an error and no totals, not the first 1,000 lines, when a later page fails', async () => {
    H.failPage = { source: 'get_sales_detail_report', from: 1 };
    render(<MemoryRouter><SalesReports /></MemoryRouter>);

    expect(await screen.findByRole('alert')).toHaveTextContent('could not be loaded completely');
    expect(screen.queryByText('Total Revenue')).not.toBeInTheDocument();
    expect(screen.queryByTestId('table-rows')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'CSV' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'PDF' })).toBeDisabled();
  });

  it('counts an order once across tabs and leaves the count on each group row', async () => {
    H.functions.get_sales_detail_report = [
      { ...line(1), total_price: 13.5, quantity: 2.25 },
      { ...line(1), product_id: 'p2', product_name: 'Atrazine' },
    ];
    const roundup = { group_id: 'p1', group_key: 'Roundup', order_count: 1, total_revenue: 13.5, total_quantity: 2.25 };
    const total = { group_key: 'All orders', order_count: 1, total_revenue: 23.5, total_quantity: 3.25 };
    H.functions['get_sales_summary_report:product'] = [
      roundup,
      { group_id: 'p2', group_key: 'Atrazine', order_count: 1, total_revenue: 10, total_quantity: 1 },
    ];
    H.functions['get_sales_summary_report:customer'] = [{ ...total, group_id: 'c1', group_key: 'Big Farm' }];
    H.functions['get_sales_summary_report:month'] = [{ ...total, group_key: '2026-10' }];
    H.functions['get_sales_summary_report:sales_rep'] = [{ ...total, group_id: 'rep-1', group_key: 'Pat Rep' }];
    H.functions.sales_order_total = [total];
    H.functions['get_sales_summary_report:product:p1'] = [roundup];
    H.functions['sales_order_total:p1'] = [{ ...total, total_revenue: 13.5, total_quantity: 2.25 }];
    render(<MemoryRouter><SalesReports /></MemoryRouter>);

    await waitFor(() => expect(card('Orders')).toHaveTextContent(/^Orders1$/));
    fireEvent.change(screen.getByLabelText('Start Date'), { target: { value: '2026-10-01' } });
    fireEvent.change(screen.getByLabelText('End Date'), { target: { value: '2026-10-31' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Customer' }), { target: { value: 'Farm 0001' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Farm 0001' }));
    fireEvent.change(screen.getByLabelText('Sales Rep'), { target: { value: 'rep-1' } });
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'Herbicide' } });
    const season = screen.getByLabelText('Season') as HTMLSelectElement;
    const seasonValue = season.options[1].value;
    fireEvent.change(season, { target: { value: seasonValue } });
    const filters = {
      p_start_date: '2026-10-01', p_end_date: '2026-10-31',
      p_customer_ids: ['c1'], p_sales_rep_id: 'rep-1', p_category: 'Herbicide', p_season: Number(seasonValue),
    };
    for (const [tab, grouping] of [
      ['By Product', 'product'], ['By Customer', 'customer'],
      ['By Month', 'month'], ['By Sales Rep', 'sales_rep'],
    ]) {
      fireEvent.click(screen.getByRole('button', { name: tab }));
      await waitFor(() => expect(card('Orders')).toHaveTextContent(/^Orders1$/));
      expect(screen.getByTestId('table-rows')).toHaveAttribute('data-order-counts', grouping === 'product' ? '1,1' : '1');
      expect(card('Total Revenue')).toHaveTextContent('$24');
      expect(card('Units Sold')).toHaveTextContent('3.25');
      expect(H.summaryCalls.slice(-2)).toEqual([
        { p_group_by: grouping, ...filters },
        { p_group_by: 'total', ...filters },
      ]);
    }

    fireEvent.click(screen.getByRole('button', { name: 'By Product' }));
    fireEvent.click(screen.getByRole('button', { name: 'Select Roundup' }));
    await waitFor(() => expect(card('Total Revenue')).toHaveTextContent('$14'));
    expect(screen.getByTestId('table-rows')).toHaveAttribute('data-order-counts', '1');
    expect(H.summaryCalls.slice(-2)).toEqual([
      { p_group_by: 'product', ...filters, p_product_id: 'p1' },
      { p_group_by: 'total', ...filters, p_product_id: 'p1' },
    ]);
  });

  it('shows zero Orders and Revenue when both grouped reads return no rows', async () => {
    H.functions['get_sales_summary_report:product'] = [];
    H.functions.sales_order_total = [];
    render(<MemoryRouter initialEntries={['/?tab=by_product']}><SalesReports /></MemoryRouter>);

    await waitFor(() => expect(card('Orders')).toHaveTextContent(/^Orders0$/));
    expect(card('Total Revenue')).toHaveTextContent('$0');
    expect(card('Units Sold')).toHaveTextContent(/^Units Sold0$/);
  });

  it('keeps the order count and revenue when the total quantity is null', async () => {
    const group = { group_key: 'Roundup', order_count: 1, total_revenue: 10, total_quantity: null };
    H.functions['get_sales_summary_report:product'] = [group];
    H.functions.sales_order_total = [{ ...group, group_key: 'All orders' }];
    render(<MemoryRouter initialEntries={['/?tab=by_product']}><SalesReports /></MemoryRouter>);

    await waitFor(() => expect(card('Orders')).toHaveTextContent(/^Orders1$/));
    expect(card('Total Revenue')).toHaveTextContent('$10');
    expect(card('Units Sold')).toHaveTextContent('—');
  });

  it.each(['legacy rows', 'no row with grouped sales', 'throw'] as const)(
    'keeps the grouped report usable when the Orders lookup returns %s',
    async (failure) => {
      const groups = Array.from({ length: 10 }, (_, i) => ({
        group_id: `p${i}`, group_key: `Product ${i}`, order_count: 1, total_revenue: 0.05, total_quantity: 0.0025,
      }));
      H.functions['get_sales_summary_report:product'] = groups;
      if (failure === 'legacy rows') H.functions.sales_order_total = groups;
      if (failure === 'throw') H.totalThrows = true;
      render(<MemoryRouter initialEntries={['/?tab=by_product']}><SalesReports /></MemoryRouter>);

      await waitFor(() => expect(card('Orders')).toHaveTextContent('Unavailable'));
      expect(screen.getByTestId('table-rows')).toHaveTextContent('10');
      // Ten five-cent groups total $0.50, displayed as $1. Float addition rounds this example down to $0.
      expect(card('Total Revenue')).toHaveTextContent('$1');
      expect(card('Units Sold')).toHaveTextContent('0.03');
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'CSV' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'PDF' })).toBeEnabled();
    },
  );

  it.each(['detail', 'by_product'])('sums profit in whole cents on %s and hides margin for invalid revenue', async (tab) => {
    H.auth.role = 'admin';
    H.functions.get_sales_detail_report = Array.from({ length: 10 }, (_, i) => ({ ...line(i), total_price: 0.1, profit: 0.05 }));
    H.functions['get_sales_summary_report:product'] = Array.from({ length: 10 }, (_, i) => ({
      group_key: `Product ${i}`, total_revenue: 0.1, total_profit: 0.05,
    }));
    const { unmount } = render(<MemoryRouter initialEntries={[`/?tab=${tab}`]}><SalesReports /></MemoryRouter>);

    await waitFor(() => expect(card('Total Profit')).toHaveTextContent('$1'));
    expect(card('Total Profit')).toHaveTextContent('50% margin');

    unmount();
    H.functions.get_sales_detail_report[0].total_price = 'NaN';
    H.functions['get_sales_summary_report:product'][0].total_revenue = 'NaN';
    render(<MemoryRouter initialEntries={[`/?tab=${tab}`]}><SalesReports /></MemoryRouter>);

    await waitFor(() => expect(card('Total Profit')).toHaveTextContent(/^Total Profit\$1—$/));
    expect(card('Total Revenue')).toHaveTextContent('—');
  });
});
