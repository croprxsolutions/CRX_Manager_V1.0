/** Chemical History, Purchases: the real unit price with its cents, on screen and in the CSV. Made-up data. */
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const H = vi.hoisted(() => ({ auth: { role: 'admin', profile: { id: 'a1', role: 'admin' }, deniedPages: [] as string[] }, purchases: [] as unknown[], toast: vi.fn() }));
vi.mock('../lib/db', () => {
  const read = (rows: unknown[]) => {
    const b: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'in', 'not', 'is', 'gte', 'lte', 'limit', 'order', 'range', 'abortSignal']) b[m] = () => b;
    b.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: rows, error: null, count: rows.length }).then(ok);
    return b;
  };
  return {
    supabase: { from: () => read([]), rpc: (name: string) => read(name === 'get_chemical_history' ? H.purchases : []) },
    assertRpcResult: <T,>(data: T) => data,
    sanitizeError: String,
  };
});
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => H.auth }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));
vi.mock('../components/reports/ChemicalSaleHistory', () => ({ default: () => <p>billed sales view</p> }));
vi.mock('../components/products/ProductSearchPicker', () => ({
  default: ({ onSelect }: { onSelect: (p: { id: string; product_name: string }) => void }) => (
    <button type="button" onClick={() => onSelect({ id: 'p1', product_name: 'Product A' })}>pick product</button>),
}));
import Reports from './Reports';

const purchase = (unit_price: number | null, quantity: number, total_amount: number | null) => ({
  transaction_date: '2027-02-01', transaction_type: 'Purchase', reference_number: `PO-${quantity}`, customer_name: 'Vendor One', quantity, unit: 'gal', unit_price, total_amount, notes: null,
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('opens from the Sales Reports link and shows 25 gal at $7.20 for $180.00, with the CSV rounded like the screen', async () => {
  let csv = '';
  vi.stubGlobal('Blob', class { constructor(parts: string[]) { csv = parts.join(''); } });
  URL.createObjectURL = () => 'blob:test';
  URL.revokeObjectURL = () => {};
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  // The database holds unit costs in whole cents today; the finer price only proves the format never drops digits.
  H.purchases = [purchase(7.2, 25, 180), purchase(7.1255, 100, 712.55), purchase(7.21, 0.5, 3.605), purchase(null, 9, null)];

  render(<MemoryRouter initialEntries={['/reports?report=chemical_history']}><Reports /></MemoryRouter>);
  expect(await screen.findByText('billed sales view')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Purchases' }));
  fireEvent.click(screen.getByRole('button', { name: 'pick product' }));

  const cells = async (ref: string) => [...(await screen.findByText(ref)).closest('tr')!.children].map((c) => c.textContent).slice(-3);
  expect(await cells('PO-25')).toEqual(['25 gal', '$7.20', '$180.00']);
  expect(await cells('PO-100')).toEqual(['100 gal', '$7.1255', '$712.55']);
  // A price withheld from this login stays blank, never $0.00.
  expect(await cells('PO-9')).toEqual(['9 gal', '—', '—']);

  const button = screen.getByRole('button', { name: /Export CSV/ });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  expect(csv).toContain('25,"gal","$7.20","$180.00"');
  expect(csv).toContain('100,"gal","$7.1255","$712.55"');
  expect(await cells('PO-0.5')).toEqual(['0.5 gal', '$7.21', '$3.61']);
  expect(csv).toContain('0.5,"gal","$7.21","$3.61"');
  expect(csv).toContain('9,"gal","",""');
});
