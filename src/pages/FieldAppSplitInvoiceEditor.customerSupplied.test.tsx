import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';

// A product the customer supplied for the job is listed at $0 on a split, as on Create Invoice (Mason, 2026-11-22). The page says so beside the line.
const H = vi.hoisted(() => ({ toast: vi.fn(), save: vi.fn(), sprayed: [] as unknown[], shares: [] as unknown[] }));
vi.mock('../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../lib/db')>('../lib/db');
  const from = (table: string) => {
    const all: Record<string, () => unknown[]> = {
      fields: () => [{ id: 'field-1', field_name: 'Home quarter' }],
      customers: () => [{ id: 'c1', farm_name: 'Smith' }],
      jobs: () => [{ id: 'job-1', job_number: 'JOB-1', job_date: '2026-06-01', status: 'completed', customer: { farm_name: 'Smith' } }],
      products: () => [{ id: 'p1', product_name: 'Invented Max', product_form: 'liquid', inventory_unit: 'Gal', unit_size: 'Gal' }],
      unit_conversions: () => ['Gal', 'qt'].map((unit) => ({ id: unit, unit, factor_oz: unit === 'qt' ? 32 : 128, unit_type: 'liquid', notes: null })),
      invoices_postable: () => [{ id: 'i1', invoice_number: 'INV-1', customer_id: 'c1', total_amount_cents: 0, status: 'draft', deleted_at: null, invoice_group_id: 'g1', send_disposition: 'suppressed_zero_total' }],
      invoice_items: () => [{ id: 'it1', invoice_id: 'i1', description: 'Invented Max (customer supplied)', product_id: null, unit_size: 'Gal' }],
      invoice_line_shares: () => H.shares,
    };
    const record = { product_data: H.sprayed, application_record_fields: [{ field_id: 'field-1', acres: '40' }] };
    const q: Record<string, unknown> = {
      then: async (ok: (v: unknown) => unknown) => ok({ data: all[table]?.() ?? [], error: null }),
      maybeSingle: () => Promise.resolve({ data: table === 'application_records' ? record : { setting_value: 'true' }, error: null }),
    };
    for (const name of ['select', 'eq', 'is', 'not', 'in', 'or', 'order', 'limit', 'ilike', 'range', 'abortSignal']) q[name] = () => q;
    return q;
  };
  const rpc = (name: string, args: unknown) => (name === 'save_field_app_split_invoice' ? { abortSignal: () => H.save(args) }
    : Promise.resolve({ data: name === 'resolve_line_split_vector' ? [{ customer_id: 'c1', micro_pct: 100_000_000 }] : [], error: null }));
  return { ...actual, supabase: { from, rpc }, supabaseUntyped: { from, rpc } };
});
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'user-1', role: 'sales_rep' }, isSignedInAs: () => true }) }));

import FieldAppSplitInvoiceEditor from './FieldAppSplitInvoiceEditor';

const ours = { product_id: 'p1', quantity: 6, unit: 'gal', customer_supplied: false }, theirs = { product_id: 'p1', quantity: 4, unit: 'gal', customer_supplied: true };
const PRICE = /^Set on save, for each farm/;
const pick = async (box: string, text: string, option: RegExp) => {
  const input = (await screen.findAllByRole('combobox', { name: box })).at(-1)!;
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: text } });
  fireEvent.click(await screen.findByRole('option', { name: option }));
};
const type = (box: HTMLElement, value: string) => fireEvent.change(box, { target: { value } });
const open = async () => {
  render(<MemoryRouter><FieldAppSplitInvoiceEditor /></MemoryRouter>);
  await pick('Source job', 'JOB', /JOB-1/);
  await pick('Add a field', 'Home', /Home quarter/);
  fireEvent.click(screen.getByRole('button', { name: /^Add$/ }));
  type(screen.getByLabelText(/Applied acres/), '40');
  fireEvent.click(screen.getByRole('button', { name: /Resolve default split/ }));
  await screen.findByText('Billing Members (default split)');
  fireEvent.click(screen.getByRole('button', { name: 'Chemical' }));
  await pick('Product', 'Inv', /Invented Max/);
  type(screen.getByLabelText('Total quantity'), '4');
  const unit = screen.getByLabelText(/^Rate unit for/);
  await waitFor(() => expect(within(unit).queryByRole('option', { name: 'Gal' })).not.toBeNull());
  type(unit, 'Gal');
};

beforeEach(() => { H.toast.mockReset(); H.save.mockReset(); });

it('says that the customer supplied it and it is $0, before the save and on the result', async () => {
  H.sprayed = [theirs];
  H.shares = [{ invoice_item_id: 'it1', customer_id: 'c1', unit_price_cents: 0, amount_cents: 0, price_mode: 'default', base_price_source: 'manual' }];
  H.save.mockResolvedValue({ data: { billing_set_id: 'set-1', invoice_group_id: 'g1' }, error: null });
  await open();
  expect(screen.getByText('The customer supplied 4 Gal of this product for this job. It is listed at $0, whatever price is typed.')).toBeInTheDocument();
  expect(screen.queryByText(PRICE)).not.toBeInTheDocument();
  expect(screen.queryByText(/^Sprayed: .* Gal$/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /save draft/i }));
  expect(await screen.findByText('Invented Max (customer supplied)')).toBeInTheDocument();
  expect(screen.queryByText(/^typed,/)).not.toBeInTheDocument();
}, 15_000);

it('partly ours: says what to enter, in the unit of the line, and shows the refusal in words', async () => {
  H.sprayed = [ours, theirs];
  const said = "The customer supplied 4 gal of the Invented Max on this job, and 6 gal was ours. Enter no more than 6 gal on this split, then save again. The customer's own is not billed.";
  H.save.mockResolvedValue({ data: null, error: { code: '22023', message: `SPLIT_CUSTOMER_SUPPLIED: ${said}` } });
  await open();
  expect(screen.getByText('The customer supplied 4 Gal of this product for this job. Enter only what was ours; theirs is not billed.')).toBeInTheDocument();
  expect(screen.getByText('Sprayed: 6 Gal')).toBeInTheDocument();
  expect(screen.getByText(PRICE)).toBeInTheDocument();
  type(screen.getByLabelText(/^Rate unit for/), 'qt');
  expect(screen.getByText(/^The customer supplied 16 qt of this product/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /save draft/i }));
  await waitFor(() => expect(H.toast).toHaveBeenCalledWith('error', `Nothing was saved. ${said}`));
}, 15_000);

it('partly ours in units that do not add up: still asks for ours only, never says it is all $0', async () => {
  H.sprayed = [ours, { ...ours, unit: 'lb' }, theirs];
  await open();
  expect(screen.getByText('The customer supplied 4 Gal of this product for this job. Enter only what was ours; theirs is not billed.')).toBeInTheDocument();
  expect(screen.getByText(PRICE)).toBeInTheDocument();
}, 15_000);

it('a typed $0 is no mistake on the customer\'s own, and still is one on ours', async () => {
  const typeZero = () => {
    fireEvent.click(screen.getByLabelText('Override price'));
    type(screen.getByLabelText(/^Unit price/), '0');
    fireEvent.click(screen.getByRole('button', { name: /save draft/i }));
  };
  H.save.mockResolvedValue({ data: { billing_set_id: 'set-1', invoice_group_id: 'g1' }, error: null });
  H.sprayed = [ours, theirs];
  await open();
  typeZero();
  await waitFor(() => expect(H.toast).toHaveBeenCalledWith('error', 'A chemical line has Override price on but no valid positive unit price.'));
  expect(H.save).not.toHaveBeenCalled();
  cleanup();
  H.sprayed = [theirs];
  await open();
  typeZero();
  await waitFor(() => expect(H.save).toHaveBeenCalledTimes(1));
}, 20_000);

it('the customer\'s own in units that do not add up: still says it is $0', async () => {
  H.sprayed = [theirs, { ...theirs, unit: 'lb' }];
  await open();
  expect(screen.getByText('The customer supplied this product for this job. It is listed at $0, whatever price is typed.')).toBeInTheDocument();
  expect(screen.queryByText(PRICE)).not.toBeInTheDocument();
}, 15_000);

it('ours alone says nothing about the customer', async () => {
  H.sprayed = [ours];
  await open();
  expect(screen.queryByText(/The customer supplied/)).not.toBeInTheDocument();
  expect(screen.getByText(PRICE)).toBeInTheDocument();
}, 15_000);
