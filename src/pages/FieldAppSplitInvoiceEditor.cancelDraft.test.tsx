import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => ({ role: 'admin', tables: {} as Record<string, unknown[] | null>, rpc: vi.fn(), toast: vi.fn(), check: vi.fn(), signOut: () => {} }));

vi.mock('../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../lib/db')>('../lib/db');
  const from = (table: string) => {
    const rows = table in H.tables ? H.tables[table] : [];
    const q: Record<string, unknown> = {
      then: (resolve: (v: unknown) => unknown) => resolve({ data: rows, error: null }),
      maybeSingle: () => Promise.resolve({ data: rows?.[0] ?? null, error: null }),
    };
    for (const name of ['select', 'eq', 'is', 'not', 'in', 'or', 'order', 'limit']) q[name] = () => q;
    return q;
  };
  const rpc = (...args: unknown[]) => { const reply = Promise.resolve(H.rpc(...args)); return Object.assign(reply, { abortSignal: () => reply }); };
  return { ...actual, supabase: { from, rpc, auth: { onAuthStateChange: (cb: (event: string, session: null) => void) => { H.signOut = () => cb('SIGNED_OUT', null); return { data: { subscription: { unsubscribe: () => {} } } }; } } }, supabaseUntyped: { from, rpc } };
});
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));
vi.mock('../lib/splitGroupPostChecks', () => ({ checkSplitGroupBeforePost: H.check }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'user-1', role: H.role } }) }));

import FieldAppSplitInvoiceEditor from './FieldAppSplitInvoiceEditor';

const child = { id: 'si1', invoice_number: 'INV-3001', customer_id: 'c1', total_amount_cents: 4000, send_disposition: 'normal', status: 'draft', deleted_at: null, invoice_group_id: 'g1', invoice_post_version: 'v1' };
const removed = { ...child, id: 'si2', invoice_number: 'INV-3002', deleted_at: '2026-12-22' };
const open = (invoices: unknown[]) => {
  H.tables.invoices_postable = invoices;
  render(
    <MemoryRouter initialEntries={['/split-billing/set1']}>
      <Link to="/split-billing/new">New split</Link>
      <Link to="/split-billing/set2">Other split</Link>
      <Routes>
        <Route path="/split-billing/new" element={<FieldAppSplitInvoiceEditor />} />
        <Route path="/split-billing/:id" element={<FieldAppSplitInvoiceEditor />} />
      </Routes>
    </MemoryRouter>,
  );
};
const cancelButton = () => screen.queryByRole('button', { name: 'Cancel draft' });
const post = () => screen.queryByRole('button', { name: /^Post/ });

beforeEach(() => {
  H.role = 'admin';
  H.rpc.mockReset();
  H.check.mockReset().mockResolvedValue({ ok: true, warning: '' });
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

it('a posted, voided and then deleted split does not read as cancelled, and offers no Post', async () => {
  open([{ ...removed, status: 'voided' }]);
  expect(await screen.findByText('Split Billing — Voided')).toBeInTheDocument();
  expect(screen.queryByText(/was cancelled/)).not.toBeInTheDocument();
  expect(post()).not.toBeInTheDocument();
  expect(cancelButton()).not.toBeInTheDocument();
});

it('Cancel draft is off while the split is posting, and gone once posted even if the page cannot refresh', async () => {
  let answer!: (v: unknown) => void;
  H.rpc.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  open([child]);
  await waitFor(() => expect(post()).toBeEnabled());
  fireEvent.click(post()!);
  fireEvent.click(await within(await screen.findByRole('alertdialog')).findByRole('button', { name: 'Post' }));
  await waitFor(() => expect(H.rpc).toHaveBeenCalledWith('post_invoice_group', expect.anything()));
  expect(cancelButton()).toBeDisabled();
  H.tables.invoices_postable = null;
  await act(async () => { answer({ data: { success: true }, error: null }); });
  expect(await screen.findByText('Split Billing — Posted')).toBeInTheDocument();
  expect(cancelButton()).not.toBeInTheDocument();
});

it('Post is off while a cancel is running', async () => {
  let answer!: (v: unknown) => void;
  H.rpc.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  open([child]);
  await waitFor(() => expect(post()).toBeEnabled());
  fireEvent.click(cancelButton()!);
  const dialog = within(screen.getByRole('dialog'));
  fireEvent.change(dialog.getByLabelText(/Reason/), { target: { value: 'Wrong field' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Cancel draft' }));
  await waitFor(() => expect(H.rpc).toHaveBeenCalled());
  expect(screen.getByRole('button', { name: 'Post', hidden: true })).toBeDisabled();
  await act(async () => { answer({ data: null, error: { code: 'P0001', message: 'RATE_LIMITED: wait' } }); });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Post', hidden: true })).toBeEnabled());
});

it('a new split opened from a saved draft has no Cancel draft', async () => {
  open([child]);
  await waitFor(() => expect(cancelButton()).toBeEnabled());
  fireEvent.click(screen.getByText('New split'));
  expect(await screen.findByText('Split Billing — New')).toBeInTheDocument();
  expect(cancelButton()).not.toBeInTheDocument();
});

it('moves keyboard focus to the heading after a cancel', async () => {
  open([child]);
  await waitFor(() => expect(cancelButton()).toBeEnabled());
  cancelButton()!.focus();
  fireEvent.click(cancelButton()!);
  const dialog = within(screen.getByRole('dialog'));
  fireEvent.change(dialog.getByLabelText(/Reason/), { target: { value: 'Wrong field' } });
  H.rpc.mockImplementation(() => {
    H.tables.invoices_postable = [{ ...child, deleted_at: '2026-12-22' }];
    return Promise.resolve({ data: { reason: 'Wrong field' }, error: null });
  });
  fireEvent.click(dialog.getByRole('button', { name: 'Cancel draft' }));
  await waitFor(() => expect(screen.getByRole('heading', { name: 'Split Billing — Cancelled' })).toHaveFocus());
});

it.each([
  ['a success', { data: { success: true }, error: null }, ['success', 'Invoice group posted (INV-3001).']],
  ['a refusal', { data: null, error: { code: 'P0001', message: 'INVOICE_CHANGED_SINCE_LOADED: reload it' } }, ['error', expect.stringMatching(/^Split INV-3001: /)]],
])('a Post answered after moving to another split leaves that one alone: %s', async (_name, reply, toast) => {
  let answer!: (v: unknown) => void;
  H.rpc.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  open([child]);
  await waitFor(() => expect(post()).toBeEnabled());
  fireEvent.click(post()!);
  fireEvent.click(await within(await screen.findByRole('alertdialog')).findByRole('button', { name: 'Post' }));
  await waitFor(() => expect(H.rpc).toHaveBeenCalled());
  H.tables.field_app_billing_sets = [{ id: 'set2', invoice_group_id: 'g2', source_job_id: null }];
  H.tables.invoices_postable = [{ ...child, id: 'si9', invoice_number: 'INV-3009', invoice_group_id: 'g2' }];
  fireEvent.click(screen.getByText('Other split'));
  expect(await screen.findByText('INV-3009')).toBeInTheDocument();
  await waitFor(() => expect(post()).toBeEnabled());
  await act(async () => { answer(reply); });
  await waitFor(() => expect(H.toast).toHaveBeenCalledWith(...toast));
  expect(screen.getByText('Split Billing — Saved Draft')).toBeInTheDocument();
  expect(screen.getByText('INV-3009')).toBeInTheDocument();
  expect(post()).toBeEnabled();
});

it('a customer whose name cannot be read does not reload the split over and over', async () => {
  H.tables.customers = [];
  open([child]);
  await waitFor(() => expect(post()).toBeEnabled());
  await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 50); }); });
  expect(post()).toBeEnabled();
  expect(screen.getByText('INV-3001')).toBeInTheDocument();
});

it('after a refused Post whose re-read is cut short, Cancel draft still sends the versions of what is on screen', async () => {
  H.rpc.mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'INVOICE_CHANGED_SINCE_LOADED: reload it' } });
  open([child]);
  await waitFor(() => expect(post()).toBeEnabled());
  H.tables.invoices_postable = [{ ...child, invoice_post_version: 'v2' }];
  H.tables.invoice_line_shares = null;
  fireEvent.click(post()!);
  fireEvent.click(await within(await screen.findByRole('alertdialog')).findByRole('button', { name: 'Post' }));
  await waitFor(() => expect(cancelButton()).toBeEnabled());
  fireEvent.click(cancelButton()!);
  const dialog = within(screen.getByRole('dialog'));
  fireEvent.change(dialog.getByLabelText(/Reason/), { target: { value: 'Wrong field' } });
  H.rpc.mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'INVOICE_CHANGED_SINCE_LOADED: reload it' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Cancel draft' }));
  await waitFor(() => expect(H.rpc).toHaveBeenCalledWith('cancel_field_app_split_draft', expect.objectContaining({ p_expected_versions: { si1: 'v1' } })));
});

it.each([
  ['a success', { data: { success: true }, error: null }],
  ['a refusal', { data: null, error: { code: 'P0001', message: 'INVOICE_CHANGED_SINCE_LOADED: reload it' } }],
])('a Post answered after signing out names no invoice: %s', async (_name, reply) => {
  let answer!: (v: unknown) => void;
  H.rpc.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  open([child]);
  await waitFor(() => expect(post()).toBeEnabled());
  H.toast.mockClear();
  fireEvent.click(post()!);
  fireEvent.click(await within(await screen.findByRole('alertdialog')).findByRole('button', { name: 'Post' }));
  await waitFor(() => expect(H.rpc).toHaveBeenCalled());
  act(() => H.signOut());
  await act(async () => { answer(reply); });
  expect(H.toast).not.toHaveBeenCalled();
});

it('a Post check that finishes after moving to another split says nothing there', async () => {
  let answer!: (v: unknown) => void;
  H.check.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  open([child]);
  await waitFor(() => expect(post()).toBeEnabled());
  H.toast.mockClear();
  fireEvent.click(post()!);
  H.tables.field_app_billing_sets = [{ id: 'set2', invoice_group_id: 'g2', source_job_id: null }];
  H.tables.invoices_postable = [{ ...child, id: 'si9', invoice_number: 'INV-3009', invoice_group_id: 'g2' }];
  fireEvent.click(screen.getByText('Other split'));
  await act(async () => { answer({ ok: false, message: 'About the first split' }); });
  await waitFor(() => expect(post()).toBeEnabled());
  expect(H.toast).not.toHaveBeenCalled();
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
});
