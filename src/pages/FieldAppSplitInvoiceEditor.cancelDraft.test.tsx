import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => ({ role: 'admin', tables: {} as Record<string, unknown[]> }));

vi.mock('../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../lib/db')>('../lib/db');
  const from = (table: string) => {
    const rows = H.tables[table] ?? [];
    const q: Record<string, unknown> = {
      then: (resolve: (v: unknown) => unknown) => resolve({ data: rows, error: null }),
      maybeSingle: () => Promise.resolve({ data: rows[0] ?? null, error: null }),
    };
    for (const name of ['select', 'eq', 'is', 'not', 'in', 'or', 'order', 'limit']) q[name] = () => q;
    return q;
  };
  return { ...actual, supabase: { from, rpc: vi.fn() }, supabaseUntyped: { from, rpc: vi.fn() } };
});
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'user-1', role: H.role } }) }));

import FieldAppSplitInvoiceEditor from './FieldAppSplitInvoiceEditor';

const child = { id: 'si1', invoice_number: 'INV-3001', customer_id: 'c1', total_amount_cents: 4000, send_disposition: 'normal', status: 'draft', deleted_at: null, invoice_group_id: 'g1', invoice_post_version: 'v1' };
const removed = { ...child, id: 'si2', invoice_number: 'INV-3002', deleted_at: '2026-12-22' };
const open = (invoices: unknown[]) => {
  H.tables.invoices_postable = invoices;
  render(
    <MemoryRouter initialEntries={['/split-billing/set1']}>
      <Routes><Route path="/split-billing/:id" element={<FieldAppSplitInvoiceEditor />} /></Routes>
    </MemoryRouter>,
  );
};
const cancelButton = () => screen.queryByRole('button', { name: 'Cancel draft' });
const post = () => screen.queryByRole('button', { name: /^Post/ });

beforeEach(() => {
  H.role = 'admin';
  H.tables = {
    app_settings: [{ setting_value: 'true' }],
    field_app_billing_sets: [{ id: 'set1', invoice_group_id: 'g1', source_job_id: null }],
    customers: [{ id: 'c1', farm_name: 'Big Farm' }],
    invoice_items: [{ id: 'li1', invoice_id: 'si1', description: 'Atrazine 4L' }],
    invoice_line_shares: [{ invoice_item_id: 'li1', customer_id: 'c1', unit_price_cents: 4000, amount_cents: 4000 }],
  };
});

it.each([['admin', 1], ['sales_rep', 0], ['office', 0]])('a saved draft shows %s the right number of Cancel draft buttons', async (role, buttons) => {
  H.role = role;
  open([child]);
  await waitFor(() => expect(post()).toBeEnabled());
  expect(screen.queryAllByRole('button', { name: 'Cancel draft' })).toHaveLength(buttons);
});

it('a posted split has no Cancel draft', async () => {
  open([{ ...child, status: 'posted' }]);
  expect(await screen.findByText('Split Billing — Posted')).toBeInTheDocument();
  expect(cancelButton()).not.toBeInTheDocument();
});

it('a cancelled split names its invoices and offers no Post or Cancel draft', async () => {
  open([removed]);
  expect(await screen.findByText('Split Billing — Cancelled')).toBeInTheDocument();
  expect(screen.getByText(/Cancelled: INV-3002/)).toBeInTheDocument();
  expect(post()).not.toBeInTheDocument();
  expect(cancelButton()).not.toBeInTheDocument();
});

it('a split with one invoice removed cannot be posted but can be cancelled', async () => {
  open([child, removed]);
  await waitFor(() => expect(cancelButton()).toBeEnabled());
  expect(post()).toBeDisabled();
  expect(screen.queryByText('INV-3002')).not.toBeInTheDocument();
});
