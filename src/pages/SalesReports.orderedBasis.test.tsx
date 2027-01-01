/**
 * Sales Reports counts what was ordered: no line is tied to one invoice, and units are never added together.
 * Real table and real CSV; the PDF is read through the columns and rows it is given. All names are made up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReportPdfOptions } from '../lib/reportPdf';

type Row = Record<string, unknown>;
const H = vi.hoisted(() => ({
  auth: { role: 'admin' as 'admin' | 'sales_rep', deniedPages: [] as string[] },
  lines: [] as Record<string, unknown>[],
  linesFail: false,
  report: null as unknown,
  toast: vi.fn(),
  pdf: vi.fn(),
}));

vi.mock('../lib/db', () => {
  const read = (rows: Row[], error: { message: string } | null = null) => {
    const b: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'in', 'not', 'order', 'range', 'abortSignal']) b[m] = () => b;
    b.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: error ? null : rows, error, count: rows.length }).then(ok);
    return b;
  };
  return {
    supabase: {
      from: (table: string) => read(table === 'customers' ? [{ id: 'c1', farm_name: 'North Farm' }] : []),
      rpc: (name: string) => {
        if (name === 'get_sales_report_with_total') return Promise.resolve({ data: H.report, error: null });
        if (name === 'get_sales_detail_report') return read(H.lines, H.linesFail ? { message: 'timed out' } : null);
        return Promise.resolve({ data: [], error: null });
      },
    },
    assertRpcResult: <T,>(data: T) => data,
  };
});
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => H.auth }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));
vi.mock('../components/products/ProductSearchPicker', () => ({ default: () => null }));
vi.mock('../lib/reportPdf', async (original) => ({ ...(await original<typeof import('../lib/reportPdf')>()), downloadReportPdf: H.pdf }));

import SalesReports from './SalesReports';

const costOf = (price: number) => ({ cost: 0, profit: price, margin_pct: 100 });
const line = (over: Row): Row => ({
  order_date: '2027-03-01', order_number: 'ORD-80', customer_name: 'North Farm', customer_id: 'c1', product_name: 'Product A', product_id: 'p1',
  sku: 'A', category: 'Herbicide', quantity: 80, unit: 'gal', unit_price: 8.19, total_price: 655.2, ...costOf(655.2),
  sales_rep_name: 'Rep One', invoice_number: 'INV-60', season: 2027, ...over,
});

let csv = '';
const open = (tab = 'detail') => render(<MemoryRouter initialEntries={[`/sales-reports?tab=${tab}`]}><SalesReports /></MemoryRouter>);
const ready = () => waitFor(() => expect(screen.getByRole('button', { name: 'CSV' })).toBeEnabled());
const downloads = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'CSV' }));
  fireEvent.click(screen.getByRole('button', { name: 'PDF' }));
  await waitFor(() => expect(H.pdf).toHaveBeenCalled());
  const pdf = H.pdf.mock.calls[0][0] as ReportPdfOptions;
  const cells = pdf.data.map((row) => pdf.columns.map((c) => (c.format ? c.format(row[c.key]) : String(row[c.key] ?? ''))));
  return { pdfText: [pdf.title, pdf.subtitle, pdf.footerNote, ...pdf.columns.map((c) => c.header), ...cells.flat()].join(' | ') };
};
const unitsCard = () => screen.getByText('Units Ordered', { selector: 'p' }).parentElement;

beforeEach(() => {
  vi.clearAllMocks();
  csv = '';
  H.auth.role = 'admin';
  H.auth.deniedPages = [];
  H.linesFail = false;
  // jsdom has no object URLs; keep the text of the file the real export builds.
  vi.stubGlobal('Blob', class { constructor(parts: string[]) { csv = parts.join(''); } });
  URL.createObjectURL = () => 'blob:test';
  URL.revokeObjectURL = () => {};
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('Sales Detail is ordered activity', () => {
  // 80 gal at $8.19, delivered 60 then 20: the report's invoice is whichever bill is newest.
  it.each([['partly delivered', 'INV-60'], ['fully delivered', 'INV-20']])('%s: shows the order, never one invoice, for the whole line', async (_name, invoice) => {
    H.lines = [line({ invoice_number: invoice })];
    open();
    await ready();
    const headers = screen.getAllByRole('columnheader').map((h) => h.textContent);
    expect(headers).toEqual(expect.arrayContaining(['Order #', 'Ordered Qty', 'Ordered Total']));
    expect(screen.getByRole('cell', { name: 'ORD-80' })).toBeVisible();
    expect(screen.getAllByRole('cell', { name: '$655.20' })[0]).toBeVisible();
    expect(screen.getByText(/whether or not it has been delivered or billed/)).toBeVisible();
    expect(screen.getByRole('link', { name: 'Chemical History' })).toHaveAttribute('href', '/reports?report=chemical_history');

    const { pdfText } = await downloads();
    expect(pdfText).toContain('Ordered amounts');
    for (const output of [document.body.textContent, csv, pdfText]) {
      expect(output).toContain('ORD-80');
      expect(output).not.toMatch(/Invoice #|INV-/);
    }
    expect(csv.split('\n')[0]).toContain('"Ordered Qty","Unit","Unit Price","Ordered Total"');

    // Nothing unseen can match a search either.
    fireEvent.change(screen.getByPlaceholderText('Search sales...'), { target: { value: invoice } });
    expect(screen.getByText('No sales match your search')).toBeVisible();
  });

  it('shows each payer of a shared sale their own share: 12 and 8 of 20 gal', async () => {
    H.lines = [
      line({ quantity: 12, total_price: 98.28, ...costOf(98.28) }),
      line({ customer_name: 'South Farm', customer_id: 'c2', quantity: 8, total_price: 65.52, ...costOf(65.52) }),
    ];
    open();
    await ready();
    const row = (name: string) => within(screen.getByRole('cell', { name }).closest('tr')!);
    expect(row('North Farm').getByRole('cell', { name: '12' })).toBeVisible();
    expect(row('South Farm').getByRole('cell', { name: '8' })).toBeVisible();
    expect(unitsCard()).toHaveTextContent('20 gal');
  });

  it('Customer View keeps the same basis, with no cost and no link to staff reports, on screen or in a download', async () => {
    H.lines = [line({})];
    open();
    await ready();
    fireEvent.click(screen.getByRole('button', { name: /Customer View/ }));
    fireEvent.change(screen.getByLabelText('Customer'), { target: { value: 'North' } });
    fireEvent.click(await screen.findByRole('button', { name: 'North Farm' }));
    await ready();
    expect(screen.getByText(/Your invoices show what has been billed/)).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Chemical History' })).not.toBeInTheDocument();
    const { pdfText } = await downloads();
    for (const output of [csv, pdfText]) expect(output).not.toMatch(/Cost|Profit|Margin|Invoice #|INV-|Rep One/);
    expect(screen.queryByRole('columnheader', { name: /Cost|Profit|Margin/ })).not.toBeInTheDocument();
  });

  it('says what the report does with discounts and a sale split by field, and that a rep sees only some invoices', async () => {
    H.auth.role = 'sales_rep';
    H.lines = [line({ cost: null, profit: null, margin_pct: null })];
    open();
    await ready();
    expect(screen.getByText(/less any standing discount on its invoices/)).toHaveTextContent(
      /split by percent shows each payer.s share; a sale split by field shows in full under its main customer\..*lists only customers whose commission split includes you/);
  });

  it('cannot switch to Customer View while a staff PDF is being made', async () => {
    H.lines = [line({})];
    let finish = () => {};
    H.pdf.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
    open();
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'PDF' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Customer View/ })).toBeDisabled());
    finish();
    await waitFor(() => expect(screen.getByRole('button', { name: /Customer View/ })).toBeEnabled());
  });

  it('does not link a sales rep to Reports when Page Access hides it', async () => {
    H.auth.role = 'sales_rep';
    H.auth.deniedPages = ['reports'];
    H.lines = [line({ cost: null, profit: null, margin_pct: null })];
    open();
    await ready();
    expect(screen.queryByRole('link', { name: 'Chemical History' })).not.toBeInTheDocument();
  });
});

describe('units are never added together', () => {
  const mixed = () => {
    H.lines = [
      line({ quantity: 88, total_price: 720.72, ...costOf(720.72) }),
      line({ product_name: 'Product B', product_id: 'p2', quantity: 50, unit: 'lb', unit_price: 2, total_price: 100, ...costOf(100) }),
    ];
    H.report = {
      order_total: 1,
      groups: [{ group_key: 'North Farm', group_id: 'c1', total_quantity: 138, total_revenue: 820.72, total_cost: 0, total_profit: 820.72, margin_pct: 100, order_count: 1, line_count: 2 }],
    };
  };

  it('a customer with 88 gal and 50 lb shows both on the card, the row, the CSV and the PDF', async () => {
    mixed();
    open('by_customer');
    await ready();
    expect(unitsCard()).toHaveTextContent('88 gal · 50 lb');
    expect(screen.getByRole('cell', { name: '88 gal · 50 lb' })).toBeVisible();
    expect(screen.getByText('Total Ordered Revenue').parentElement).toHaveTextContent('$820.72');
    const { pdfText } = await downloads();
    expect(csv).toContain('"88 gal; 50 lb"');
    expect(pdfText).toContain('88 gal · 50 lb');
    for (const output of [document.body.textContent, csv, pdfText]) expect(output).not.toContain('138');
  });

  it('follows the search box on Sales Detail', async () => {
    mixed();
    open();
    await ready();
    expect(unitsCard()).toHaveTextContent('88 gal · 50 lb');
    fireEvent.change(screen.getByPlaceholderText('Search sales...'), { target: { value: 'Product B' } });
    expect(unitsCard()).toHaveTextContent(/^Units Ordered50 lb$/);
  });

  it('keeps the grouped report and its money when its units cannot be read', async () => {
    mixed();
    H.linesFail = true;
    open('by_customer');
    await ready();
    expect(screen.getByText('Total Ordered Revenue').parentElement).toHaveTextContent('$820.72');
    expect(unitsCard()).toHaveTextContent('Unavailable');
    expect(document.body.textContent).not.toContain('138');
  });
});
