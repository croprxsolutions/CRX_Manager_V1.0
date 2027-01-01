import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { exportToCSV } from '../lib/csvExport';
import { pagedRpcReply } from '../test-utils/inMemoryQuery';
import FieldProfitability from './FieldProfitability';

const { mockRpc, mockToast, mockExport } = vi.hoisted(() => ({
  mockRpc: vi.fn(),
  mockToast: vi.fn(),
  mockExport: vi.fn<typeof exportToCSV>(),
}));

vi.mock('../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../lib/db')>('../lib/db');
  return { ...actual, supabase: { rpc: mockRpc } };
});
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));
vi.mock('../lib/csvExport', () => ({ exportToCSV: mockExport }));

const bravo = {
  field_id: 'field-bravo', field_name: 'Bravo', customer_id: 'customer-a10', customer_name: 'Farm A10', season: '2027',
  total_acres_applied: '10', revenue_cents: '100026', cost_cents: '97001', margin_cents: '3025', margin_per_acre_cents: '302',
};
const delta = {
  field_id: 'field-delta', field_name: 'Delta', customer_id: 'customer-a2', customer_name: 'Farm A2', season: '2028',
  total_acres_applied: '2', revenue_cents: '909', cost_cents: '2505', margin_cents: '-1596', margin_per_acre_cents: '-798',
};
const charlie = {
  field_id: 'field-charlie', field_name: 'Charlie', customer_id: 'customer-b1', customer_name: 'Farm B1', season: '2025',
  total_acres_applied: '8', revenue_cents: '2201', cost_cents: '2001', margin_cents: '200', margin_per_acre_cents: '25',
};
const alpha = {
  field_id: 'field-alpha', field_name: 'Alpha', customer_id: 'customer-b10', customer_name: 'Farm B10', season: '2026',
  total_acres_applied: '1', revenue_cents: '2003', cost_cents: '905', margin_cents: '1098', margin_per_acre_cents: '1098',
};
const unassigned = {
  ...delta, field_id: null, field_name: '(unassigned field)', total_acres_applied: '0',
  revenue_cents: '5000', cost_cents: '3000', margin_cents: '2000', margin_per_acre_cents: '0',
};

async function renderReport(rows: (typeof bravo | typeof unassigned)[] = [charlie, bravo, alpha, delta]) {
  mockRpc.mockImplementation((name: string, { p_season }: { p_season?: string }) => {
    if (name !== 'get_field_profitability') throw new Error(`Unexpected RPC: ${name}`);
    const data = p_season === undefined ? rows : rows.filter((row) => row.season === p_season);
    return pagedRpcReply({ data, error: null });
  });
  render(<FieldProfitability />);
  fireEvent.change(screen.getByLabelText('Season'), { target: { value: 'all' } });
  return screen.findByRole('table');
}

function totalCells() {
  return within(screen.getByRole('row', { name: /^Totals / })).getAllByRole('cell');
}

function fieldOrder(table: HTMLElement) {
  return within(table).getAllByRole('row').slice(1, -1)
    .map((row) => within(row).getAllByRole('cell')[1].textContent);
}

describe('Field Profitability', () => {
  beforeEach(() => vi.clearAllMocks());

  it('sums RPC string amounts in whole cents for each money total', async () => {
    await renderReport();

    expect(totalCells().slice(1, 5).map((cell) => cell.textContent))
      .toEqual(['21', '$1,051.39', '$1,024.12', '$27.27']);
  });

  // Matches the report SQL, which also truncates toward zero (TRUNC) per field.
  it('truncates the total margin per acre to whole cents', async () => {
    await renderReport();

    // 2,727 cents over 21 acres is 129.857… cents per acre.
    expect(totalCells()[5]).toHaveTextContent(/^\$1\.29$/);
  });

  it('includes unassigned money in the footer totals and excludes it from margin per acre', async () => {
    await renderReport([delta, charlie, unassigned]);

    expect(totalCells().slice(1).map((cell) => cell.textContent))
      .toEqual(['10', '$81.10', '$75.06', '$6.04', '-$1.39']);
  });

  it('keeps assigned-only footer totals and truncates a negative margin per acre toward zero', async () => {
    await renderReport([charlie, { ...delta, total_acres_applied: '0', margin_per_acre_cents: '0' }]);

    // -1,396 cents over 8 acres is -174.5 cents per acre.
    expect(totalCells().slice(1).map((cell) => cell.textContent))
      .toEqual(['8', '$31.10', '$45.06', '-$13.96', '-$1.74']);
  });

  it('says why a row does not divide out and the total can be higher than every row', async () => {
    // 300 and 400 cents per acre on 2 acres each, beside 1,000 and 200 cents of margin on chemical-only bills.
    await renderReport([
      { ...bravo, total_acres_applied: '2', margin_cents: '1600', margin_per_acre_cents: '300' },
      { ...alpha, total_acres_applied: '2', margin_cents: '1000', margin_per_acre_cents: '400' },
    ]);

    expect(screen.getByRole('row', { name: /Farm A10 Bravo/ })).toHaveTextContent(/\$16\.00\$3\.00$/);
    expect(totalCells()[5].textContent).toBe('$6.50');
    expect(screen.getByText('A row\'s margin per acre leaves out bills that show no acres on that field, such as chemical only. The total divides all field margin by all acres.')).toBeInTheDocument();
  });

  it('does not show that line without a table', async () => {
    mockRpc.mockImplementation(() => pagedRpcReply({ data: [], error: null }));
    render(<FieldProfitability />);

    expect(await screen.findByText('No field profitability data')).toBeInTheDocument();
    expect(screen.queryByText(/margin per acre leaves out/)).not.toBeInTheDocument();
  });

  it('shows zero without a minus sign when a loss is less than one cent per acre', async () => {
    await renderReport([{ ...delta, revenue_cents: '2504', margin_cents: '-1', margin_per_acre_cents: '0' }]);

    expect(totalCells()[4].textContent).toBe('-$0.01');
    expect(totalCells()[5].textContent).toBe('$0.00');
  });

  it('shows zero margin per acre when the total acreage is zero', async () => {
    await renderReport([{ ...bravo, total_acres_applied: '0', margin_per_acre_cents: '0' }]);

    expect(totalCells()[1]).toHaveTextContent(/^0$/);
    expect(totalCells()[4]).toHaveTextContent(/^\$30\.25$/);
    expect(totalCells()[5]).toHaveTextContent(/^\$0\.00$/);
  });

  // Expected dollars are worked out by hand from the exact acres.
  it.each([
    { name: '40.10 + 50.20 acres is exactly 90.30 (#3406)', acres: ['40.10', '50.20'], margin: '90300', total: '90.3', perAcre: '$10.00' },
    { name: 'the same acres at a loss', acres: ['40.10', '50.20'], margin: '-90300', total: '90.3', perAcre: '-$10.00' },
    { name: 'one cent short of the exact division', acres: ['40.10', '50.20'], margin: '90299', total: '90.3', perAcre: '$9.99' },
    { name: 'a 100-acre split sent as repeating decimals', acres: ['66.66666666666667', '33.333333333333336'], margin: '100000', total: '100', perAcre: '$10.00' },
  ])('divides by the exact acreage total: $name', async ({ acres, margin, total, perAcre }) => {
    await renderReport(acres.map((value, index) => ({
      ...bravo,
      field_id: `field-${index}`,
      total_acres_applied: value,
      margin_cents: index === 0 ? margin : '0',
    })));

    expect(totalCells()[1].textContent).toBe(total);
    expect(totalCells()[5].textContent).toBe(perAcre);
  });

  it('shows negative margin and margin per acre in red in the row and totals', async () => {
    await renderReport([delta]);

    const row = screen.getByRole('row', { name: /Farm A2 Delta/ });
    const rowCells = within(row).getAllByRole('cell');
    expect(rowCells[6].textContent).toBe('-$15.96');
    expect(rowCells[7].textContent).toBe('-$7.98');
    for (const cell of [rowCells[6], rowCells[7], totalCells()[4], totalCells()[5]]) {
      expect(cell).toHaveClass('text-red-600');
    }
  });

  it.each([
    { column: 'Customer', ascending: ['Delta', 'Bravo', 'Charlie', 'Alpha'] },
    { column: 'Field', ascending: ['Alpha', 'Bravo', 'Charlie', 'Delta'] },
    { column: 'Season', ascending: ['Charlie', 'Alpha', 'Bravo', 'Delta'] },
    { column: 'Acres Applied', ascending: ['Alpha', 'Delta', 'Charlie', 'Bravo'] },
    { column: 'Revenue', ascending: ['Delta', 'Alpha', 'Charlie', 'Bravo'] },
    { column: 'Cost', ascending: ['Alpha', 'Charlie', 'Delta', 'Bravo'] },
    { column: 'Margin', ascending: ['Delta', 'Charlie', 'Alpha', 'Bravo'] },
    { column: 'Margin / Acre', ascending: ['Delta', 'Charlie', 'Bravo', 'Alpha'] },
  ])('sorts $column in both directions', async ({ column, ascending }) => {
    const table = await renderReport();
    const header = within(table).getByRole('button', { name: column });

    expect(fieldOrder(table)).toEqual(['Bravo', 'Alpha', 'Charlie', 'Delta']);
    fireEvent.click(header);
    expect(fieldOrder(table)).toEqual(ascending);
    fireEvent.click(header);
    expect(fieldOrder(table)).toEqual([...ascending].reverse());
  });

  it('sorts negative margins and fractional acres as numbers, not text', async () => {
    const echo = { ...charlie, field_id: 'field-echo', field_name: 'Echo', total_acres_applied: '0.8', margin_cents: '-500' };
    const foxtrot = { ...charlie, field_id: 'field-foxtrot', field_name: 'Foxtrot', total_acres_applied: '0.75', margin_cents: '-1000' };
    const table = await renderReport([echo, foxtrot]);

    fireEvent.click(within(table).getByRole('button', { name: 'Margin' }));
    expect(fieldOrder(table)).toEqual(['Foxtrot', 'Echo']);
    fireEvent.click(within(table).getByRole('button', { name: 'Acres Applied' }));
    expect(fieldOrder(table)).toEqual(['Foxtrot', 'Echo']);
  });

  it('passes normalized cents and USD column formatters to the CSV exporter', async () => {
    await renderReport([delta, bravo]);
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));

    expect(mockExport).toHaveBeenCalledTimes(1);
    const [rows, columns, filename] = mockExport.mock.calls[0];
    expect(filename).toBe('field_profitability_all_seasons');
    expect(columns.map(({ header }) => header)).toEqual([
      'Customer', 'Field', 'Season', 'Acres Applied', 'Revenue', 'Cost', 'Margin', 'Margin per Acre',
    ]);
    expect(rows[0]).toEqual({
      ...bravo,
      total_acres_applied: 10,
      revenue_cents: 100026,
      cost_cents: 97001,
      margin_cents: 3025,
      margin_per_acre_cents: 302,
    });
    expect(rows.map((row) => columns.map(({ key, format }) => format ? format(row[key], row) : row[key])))
      .toEqual([
        ['Farm A10', 'Bravo', '2027', 10, '$1,000.26', '$970.01', '$30.25', '$3.02'],
        ['Farm A2', 'Delta', '2028', 2, '$9.09', '$25.05', '-$15.96', '-$7.98'],
      ]);
  });
});
