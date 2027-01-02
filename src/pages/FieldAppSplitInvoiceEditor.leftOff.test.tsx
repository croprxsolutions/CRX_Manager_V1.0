import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';

// Mason, 2027-01-01: a product or the spraying charge left off a job's split is asked about before the save, and staff can still save.
// A typed price says that it is for every farm.
const H = vi.hoisted(() => ({ toast: vi.fn(), save: vi.fn(), shares: [] as unknown[] }));
vi.mock('../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../lib/db')>('../lib/db');
  const from = (table: string) => {
    const all: Record<string, () => unknown[]> = {
      fields: () => [{ id: 'field-1', field_name: 'Home quarter' }],
      customers: () => [{ id: 'c1', farm_name: 'Smith' }, { id: 'c2', farm_name: 'Jones' }],
      jobs: () => ['1', '2'].map((n) => ({ id: `job-${n}`, job_number: `JOB-${n}`, job_date: '2026-06-01', status: 'completed', customer: { farm_name: 'Smith' } })),
      application_services: () => [{ id: 'svc-1', name: 'Ground' }],
      products: () => [
        { id: 'p1', product_name: 'Invented Max', product_form: 'liquid', inventory_unit: 'Gal', unit_size: 'Gal' },
        { id: 'p2', product_name: 'Other Stuff', product_form: 'liquid', inventory_unit: 'Gal', unit_size: 'Gal' }],
      unit_conversions: () => [{ id: 'Gal', unit: 'Gal', factor_oz: 128, unit_type: 'liquid', notes: null }],
      invoices_postable: () => ['1', '2'].map((n) => ({ id: `i${n}`, invoice_number: `INV-${n}`, customer_id: `c${n}`, total_amount_cents: 100, status: 'draft', deleted_at: null, invoice_group_id: 'g1', send_disposition: 'normal' })),
      invoice_items: () => ['1', '2'].map((n) => ({ id: `it${n}`, invoice_id: `i${n}`, description: 'Invented Max', product_id: 'p1', unit_size: 'Gal' })),
      invoice_line_shares: () => H.shares,
    };
    const q: Record<string, unknown> = {
      then: async (ok: (v: unknown) => unknown) => ok({ data: all[table]?.() ?? [], error: null }),
      maybeSingle: () => Promise.resolve({ data: table === 'application_records' ? null : { setting_value: 'true' }, error: null }),
    };
    for (const name of ['select', 'eq', 'is', 'not', 'in', 'or', 'order', 'limit', 'ilike', 'range', 'abortSignal']) q[name] = () => q;
    return q;
  };
  const vector = [{ customer_id: 'c1', micro_pct: 60_000_000 }, { customer_id: 'c2', micro_pct: 40_000_000 }];
  const rpc = (name: string, args: unknown) => (name === 'save_field_app_split_invoice' ? { abortSignal: () => H.save(args) }
    : Promise.resolve({ data: name === 'resolve_line_split_vector' ? vector : [], error: null }));
  return { ...actual, supabase: { from, rpc }, supabaseUntyped: { from, rpc } };
});
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'user-1', role: 'sales_rep' }, isSignedInAs: () => true }) }));

import FieldAppSplitInvoiceEditor from './FieldAppSplitInvoiceEditor';

const P2 = 'p2:10gal', GROUND = 'service:svc-1';
const SAVED = { data: { billing_set_id: 'set-1', invoice_group_id: 'g1' }, error: null };
const refusal = (said: string, keys: string[]) => ({ data: null, error: { code: 'P0001', hint: null, details: JSON.stringify(keys), message: `SPLIT_LEFT_OFF: Not on this split: ${said}. Saving closes the job, so it can't be billed later.` } });
const share = (n: number, cents: number, more = {}) => ({ invoice_item_id: `it${n}`, customer_id: `c${n}`, unit_price_cents: cents, amount_cents: 100, price_mode: 'default', base_price_source: 'tier', ...more });
const pick = async (box: string, text: string, option: RegExp) => {
  const input = (await screen.findAllByRole('combobox', { name: box })).at(-1)!;
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: text } });
  fireEvent.click(await screen.findByRole('option', { name: option }));
};
const type = (box: HTMLElement, value: string) => fireEvent.change(box, { target: { value } });
const addProduct = async (text: string, option: RegExp) => {
  fireEvent.click(screen.getByRole('button', { name: 'Chemical' }));
  await pick('Product', text, option);
  type(screen.getAllByLabelText('Total quantity').at(-1)!, '10');
  const unit = () => screen.getAllByLabelText(/^Rate unit for/).at(-1)!;
  await waitFor(() => expect(within(unit()).queryByRole('option', { name: 'Gal' })).not.toBeNull());
  type(unit(), 'Gal');
};
const save = () => fireEvent.click(screen.getByRole('button', { name: /(save|re-save) draft/i }));
const sentOk = (n: number) => H.save.mock.calls[n][0].p_invoice.left_off_ok;
const TITLE = 'Save without billing all of this job?';
const open = async () => {
  render(<MemoryRouter><FieldAppSplitInvoiceEditor /></MemoryRouter>);
  await pick('Source job', 'JOB', /JOB-1/);
  await pick('Add a field', 'Home', /Home quarter/);
  fireEvent.click(screen.getByRole('button', { name: /^Add$/ }));
  type(screen.getByLabelText(/Applied acres/), '40');
  fireEvent.click(screen.getByRole('button', { name: /Resolve default split/ }));
  await screen.findByText('Billing Members (default split)');
  await addProduct('Inv', /Invented Max/);
};

beforeEach(() => { H.toast.mockReset(); H.save.mockReset(); H.shares = [share(1, 3000), share(2, 2400)]; });

it('asks about what is left off; Go back saves nothing, Save anyway sends the answer', async () => {
  await open();
  H.save.mockResolvedValue(refusal('Other Stuff (10 gal)', [P2]));
  save();
  const box = await screen.findByRole('alertdialog', { name: TITLE });
  expect(box).toHaveTextContent("Not on this split: Other Stuff (10 gal). Saving closes the job, so it can't be billed later. If it should be billed, go back and add it to this split.");
  expect(sentOk(0)).toBeUndefined();
  expect(H.toast).not.toHaveBeenCalledWith('error', expect.anything());
  fireEvent.click(within(box).getByRole('button', { name: 'Go back' }));
  await waitFor(() => expect(screen.queryByText(TITLE)).not.toBeInTheDocument());
  expect(H.save).toHaveBeenCalledTimes(1);

  save();
  await screen.findByText(TITLE);
  expect(sentOk(1)).toBeUndefined(); // going back was no answer
  H.save.mockResolvedValue(SAVED);
  fireEvent.click(screen.getByRole('button', { name: 'Save anyway' }));
  await waitFor(() => expect(H.toast).toHaveBeenCalledWith('success', 'Draft split invoice saved.'));
  expect(sentOk(2)).toEqual([P2]);
}, 15_000);

it('the answer holds for the next save, not once the product is back on a line, and more left off is asked again', async () => {
  await open();
  H.save.mockResolvedValueOnce(refusal('Other Stuff (10 gal)', [P2])).mockResolvedValueOnce(refusal('Other Stuff (10 gal), the spraying charge (Ground)', [P2, GROUND])).mockResolvedValue(SAVED);
  save();
  fireEvent.click(await screen.findByRole('button', { name: 'Save anyway' }));
  await screen.findByText(/the spraying charge \(Ground\)/);
  fireEvent.click(screen.getByRole('button', { name: 'Save anyway' }));
  await waitFor(() => expect(H.save).toHaveBeenCalledTimes(3));
  expect(sentOk(2)).toEqual([P2, GROUND]);
  await screen.findByRole('button', { name: /re-save draft/i });
  await addProduct('Oth', /Other Stuff/);
  save();
  await waitFor(() => expect(H.save).toHaveBeenCalledTimes(4));
  expect(sentOk(3)).toEqual([GROUND]);
  await waitFor(() => expect(H.toast.mock.calls.filter(([, text]) => text === 'Draft split invoice saved.')).toHaveLength(2));
  fireEvent.click(screen.getAllByRole('button', { name: 'Remove line' })[1]);
  save();
  await waitFor(() => expect(H.save).toHaveBeenCalledTimes(5));
  expect(sentOk(4)).toEqual([GROUND]);
}, 15_000);

it('a refused save that put the product back does not end the answer', async () => {
  await open();
  H.save.mockResolvedValueOnce(refusal('Other Stuff (10 gal)', [P2])).mockResolvedValueOnce(SAVED).mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'FIELD_APP_UNIT_UNCONVERTIBLE: no' } }).mockResolvedValue(SAVED);
  save();
  fireEvent.click(await screen.findByRole('button', { name: 'Save anyway' }));
  await screen.findByRole('button', { name: /re-save draft/i });
  await addProduct('Oth', /Other Stuff/);
  save();
  await waitFor(() => expect(H.save).toHaveBeenCalledTimes(3));
  expect(sentOk(2)).toBeUndefined();
  await waitFor(() => expect(H.toast).toHaveBeenCalledWith('error', expect.anything()));
  await waitFor(() => expect(screen.getAllByRole('button', { name: 'Remove line' })[1]).toBeEnabled());
  fireEvent.click(screen.getAllByRole('button', { name: 'Remove line' })[1]);
  save();
  await waitFor(() => expect(H.save).toHaveBeenCalledTimes(4));
  expect(sentOk(3)).toEqual([P2]);
}, 15_000);

it('a new split made in place of a cancelled one is not compared with it', async () => {
  await open();
  H.save.mockResolvedValueOnce(SAVED).mockResolvedValue({ data: { billing_set_id: 'set-2', invoice_group_id: 'g1' }, error: null });
  save();
  await screen.findByText('$24.00');
  H.shares = [share(1, 3100), share(2, 2500)];
  save();
  await screen.findByText('$25.00');
  await waitFor(() => expect(H.toast.mock.calls.filter(([, text]) => text === 'Draft split invoice saved.')).toHaveLength(2));
  expect(H.toast).not.toHaveBeenCalledWith('warning', expect.anything(), expect.anything());
}, 15_000);

it('the answer is for its own job', async () => {
  await open();
  H.save.mockResolvedValueOnce(refusal('Other Stuff (10 gal)', [P2])).mockResolvedValue({ data: null, error: { code: 'P0001', message: 'FIELD_APP_UNIT_UNCONVERTIBLE: no' } });
  save();
  fireEvent.click(await screen.findByRole('button', { name: 'Save anyway' }));
  await waitFor(() => expect(H.save).toHaveBeenCalledTimes(2));
  expect(sentOk(1)).toEqual([P2]);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Clear source job' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Clear source job' }));
  await pick('Source job', 'JOB', /JOB-2/);
  fireEvent.click(screen.getByRole('button', { name: /Resolve default split/ }));
  await screen.findByText('Billing Members (default split)');
  save();
  await waitFor(() => expect(H.save).toHaveBeenCalledTimes(3));
  expect(sentOk(2)).toBeUndefined();
}, 15_000);

it('a refusal that does not say what would answer it is shown in words, and nothing can be saved past it', async () => {
  await open();
  H.save.mockResolvedValue({ data: null, error: { ...refusal('Other Stuff (10 gal)', []).error, details: null } });
  save();
  await waitFor(() => expect(H.toast).toHaveBeenCalledWith('error', "Nothing was saved. Not on this split: Other Stuff (10 gal). Saving closes the job, so it can't be billed later."));
  expect(screen.queryByText(TITLE)).not.toBeInTheDocument();
}, 15_000);

it('a typed price says it is for every farm, in the box, on the result and when a save changed it', async () => {
  await open();
  expect(screen.getByText('Set on save, for each farm: its own Firm quote, else its price level, at the prices of the day the job was sprayed.')).toBeInTheDocument();
  H.save.mockResolvedValue(SAVED);
  save();
  await screen.findByText('$24.00');
  expect(screen.queryByText(/^typed,/)).not.toBeInTheDocument();
  expect(H.toast).not.toHaveBeenCalledWith('warning', expect.anything(), expect.anything());

  fireEvent.click(screen.getByLabelText('Override price'));
  expect(screen.getByText(/^For every farm on this split without its own price below, instead of its Firm quote or price level\./)).toBeInTheDocument();
  type(screen.getByLabelText(/^Unit price/), '22.50');
  H.shares = [share(1, 2250, { base_price_source: 'manual' }), share(2, 2250, { base_price_source: 'manual' })];
  save();
  await waitFor(() => expect(H.toast).toHaveBeenCalledWith('warning', 'Invoice INV-1, INV-2: a typed price is for every farm on the invoice. Invented Max for Smith was $30.00 per Gal and is now $22.50 per Gal; Invented Max for Jones was $24.00 per Gal and is now $22.50 per Gal. Check this before you post.', { sticky: true }));
  expect(screen.getAllByText('typed, for every farm')).toHaveLength(2);

  H.shares = [share(1, 3000), share(2, 2000, { price_mode: 'override' })];
  save();
  await screen.findByText('typed, for this farm');
}, 15_000);

it('a price typed for every farm is reported also when one farm has its own, and when that own price ends', async () => {
  await open();
  H.save.mockResolvedValue(SAVED);
  save();
  await screen.findByText('$24.00');
  H.shares = [share(1, 2250, { base_price_source: 'manual' }), share(2, 2000, { base_price_source: 'manual', price_mode: 'override' })];
  save();
  await waitFor(() => expect(H.toast).toHaveBeenCalledWith('warning', 'Invoice INV-1, INV-2: a typed price is for every farm on the invoice. Invented Max for Smith was $30.00 per Gal and is now $22.50 per Gal. Check this before you post.', { sticky: true }));
  H.shares = [share(1, 2250, { base_price_source: 'manual' }), share(2, 2400)];
  save();
  await waitFor(() => expect(H.toast).toHaveBeenCalledWith('warning', expect.stringContaining('Invented Max for Jones was $20.00 per Gal and is now $24.00 per Gal.'), { sticky: true }));
}, 15_000);
