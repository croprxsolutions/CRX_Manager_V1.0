import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import NewOrder from './NewOrder';

// The picker shows each product's SKU, but typing that SKU found nothing (2027 season simulation).
const H = vi.hoisted(() => {
  const product = (id: string, product_name: string, sku: string | null, manufacturer: string | null) =>
    ({ id, product_name, sku, manufacturer, unit_size: 'Gal', inventory_unit: 'Gal', is_active: true, tier1_price: 5, tier2_price: 5, tier3_price: 5 });
  return {
    // One object for every render: a new one each time would restart the product load forever.
    toast: { toast: vi.fn() },
    products: [
      product('p-1', 'Test Glyphosate', 'BULK-0008', 'Sample Maker'),
      product('p-2', 'Test Atrazine', 'JUG-0011', 'Other Maker'),
      product('p-3', 'Test Oil', null, null),
      product('p-4', 'Test Blank Code', '', 'Sample Maker'),
    ],
  };
});
vi.mock('../lib/db', async (importOriginal) => {
  const query = (rows: unknown[]): unknown => new Proxy(function () {}, {
    get: (_t, p) => (p === 'then' ? (r: (v: unknown) => unknown) => r({ data: rows, error: null, count: rows.length })
      : p === 'single' || p === 'maybeSingle' ? () => Promise.resolve({ data: null, error: null }) : () => query(rows)),
    apply: () => query(rows),
  });
  const supabase = { from: (table: string) => query(table === 'products' ? H.products : []), rpc: () => query([]) };
  return { ...(await importOriginal<Record<string, unknown>>()), supabase, supabaseUntyped: supabase, assertRpcResult: (d: unknown) => d };
});
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'u1', role: 'admin', full_name: 'Admin' } }) }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => H.toast }));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn(), addBreadcrumb: vi.fn() } }));

const ALL = ['Test Glyphosate', 'Test Atrazine', 'Test Oil', 'Test Blank Code'];

describe('New Order product picker search', () => {
  it.each([
    ['the exact SKU', 'BULK-0008', ['Test Glyphosate']],
    ['any letter case', 'bulk-0008', ['Test Glyphosate']],
    ['spaces around a pasted SKU', '  BULK-0008 ', ['Test Glyphosate']],
    ['part of a SKU', '001', ['Test Atrazine']],
    ['the name', 'test oil', ['Test Oil']],
    ['the manufacturer', 'sample maker', ['Test Glyphosate', 'Test Blank Code']],
    ['only spaces', '   ', ALL],
    ['a SKU that does not exist', 'BULK-9999', []],
  ])('finds by %s', async (_what, typed, expected) => {
    render(<MemoryRouter initialEntries={['/orders/new']}><NewOrder /></MemoryRouter>);
    // A click while the products are still loading is refused, so click until the picker opens.
    const dialog = within(await waitFor(() => {
      fireEvent.click(screen.getAllByRole('button', { name: /select product/i })[0]);
      return screen.getByRole('dialog');
    }));
    await dialog.findByText('SKU: BULK-0008');
    fireEvent.change(dialog.getByPlaceholderText('Search products...'), { target: { value: typed } });
    expect(ALL.filter((name) => dialog.queryByText(name))).toEqual(expected);
    expect(dialog.queryByText('No products found') !== null).toBe(expected.length === 0);
  });
});
