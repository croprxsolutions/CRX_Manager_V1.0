import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';

// Mason, 2026-12-25: "Warn them". What the source job's spray record holds stands beside the boxes; a different number is said, and
// saved as typed. Smith's field was planned at 40 acres and sprayed on 30; Jones had 10 sprayed. 10 gallons were planned, 8 sprayed.
interface Rec { product_data: unknown; application_record_fields: Array<{ field_id: string; acres: string }> }
const H = vi.hoisted(() => ({ toast: vi.fn(), save: vi.fn(), record: vi.fn(), asked: vi.fn(), sentry: vi.fn() }));
vi.mock('../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../lib/db')>('../lib/db');
  const from = (table: string) => {
    const all: Record<string, unknown[]> = {
      fields: [{ id: 'field-1', field_name: 'Home quarter' }, { id: 'field-2', field_name: 'Creek field' }],
      customers: [{ id: 'c1', farm_name: 'Smith' }, { id: 'c2', farm_name: 'Jones' }],
      jobs: ['1', '2'].map((n) => ({ id: `job-${n}`, job_number: `JOB-${n}`, job_date: '2026-06-01', status: 'completed', customer: { farm_name: 'Smith' } })),
      application_services: [{ id: 'svc-1', name: 'Ground' }],
      products: [
        { id: 'p1', product_name: 'Invented Max', product_form: 'liquid', inventory_unit: 'Gal', unit_size: 'Gal' },
        { id: 'p2', product_name: 'Other Stuff', product_form: 'liquid', inventory_unit: 'Gal', unit_size: 'Gal' }],
      unit_conversions: [['oz', 1], ['Pt', 16], ['Gal', 128]].map(([unit, factor_oz]) => ({ id: unit, unit, factor_oz, unit_type: 'liquid', notes: null })),
      field_app_billing_lines: [{ created_at: 't' }],
      invoices_postable: [{ id: 'i1', invoice_number: 'INV-1', customer_id: 'c1', status: 'draft', deleted_at: null, updated_at: 't', invoice_group_id: 'g1' }],
    };
    const q: Record<string, unknown> = {
      then: async (ok: (v: unknown) => unknown) => ok({ data: all[table] ?? [], error: null }),
      maybeSingle: () => (table === 'application_records' ? H.record() : Promise.resolve({ data: { setting_value: 'true' }, error: null })),
    };
    for (const name of ['select', 'eq', 'is', 'not', 'in', 'or', 'order', 'limit', 'ilike', 'range', 'abortSignal']) {
      q[name] = (...args: unknown[]) => { if (table === 'application_records') H.asked(name, ...args); return q; };
    }
    return q;
  };
  const vector = [{ customer_id: 'c1', micro_pct: 80_000_000 }, { customer_id: 'c2', micro_pct: 20_000_000 }];
  const rpc = (name: string, args: unknown) => (name === 'resolve_line_split_vector' ? Promise.resolve({ data: vector, error: null })
    : name === 'save_field_app_split_invoice' ? { abortSignal: () => H.save(args) } : Promise.resolve({ data: [], error: null }));
  return { ...actual, supabase: { from, rpc }, supabaseUntyped: { from, rpc } };
});
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: H.sentry } }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'user-1', role: 'sales_rep' }, isSignedInAs: () => true }) }));

import FieldAppSplitInvoiceEditor from './FieldAppSplitInvoiceEditor';

const RECORD: Rec = {
  application_record_fields: [{ field_id: 'field-1', acres: '30.00' }, { field_id: 'field-2', acres: '10' }],
  product_data: [{ product_id: 'p1', quantity: 8, planned_quantity: 10, unit: 'Gal', customer_supplied: false }, { product_id: 'p2', quantity: 3, unit: 'Gal', customer_supplied: true }],
};
const WARNING = 'Not the same as what was sprayed. You can still save.';
const pick = async (box: string, text: string, option: RegExp) => {
  const input = (await screen.findAllByRole('combobox', { name: box })).at(-1)!;
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: text } });
  fireEvent.click(await screen.findByRole('option', { name: option }));
};
const type = (box: HTMLElement, value: string) => fireEvent.change(box, { target: { value } });
const acres = () => screen.getAllByLabelText(/Applied acres/);
const open = async (job = '1') => {
  render(<MemoryRouter><FieldAppSplitInvoiceEditor /></MemoryRouter>);
  if (job) await pick('Source job', 'JOB', new RegExp(`JOB-${job}`));
  for (const name of ['Home quarter', 'Creek field']) {
    await pick('Add a field', name.slice(0, 5), new RegExp(name));
    fireEvent.click(screen.getByRole('button', { name: /^Add$/ }));
  }
};
/** Smith's planned 40 typed, one line of each kind, saved. Returns what was sent. */
const fillAndSave = async () => {
  type(acres()[0], '40');
  type(acres()[1], '10');
  fireEvent.click(screen.getByRole('button', { name: /Resolve default split/ }));
  await screen.findByText('Billing Members (default split)');
  fireEvent.click(screen.getByRole('button', { name: 'Service' }));
  type(screen.getByLabelText('Application service'), 'svc-1');
  type(screen.getByLabelText('Total acres (optional)'), '50');
  fireEvent.click(screen.getByRole('button', { name: 'Chemical' }));
  await pick('Product', 'Inv', /Invented Max/);
  type(screen.getByLabelText('Total quantity'), '10');
  await waitFor(() => expect(within(screen.getByLabelText(/^Rate unit for/)).queryByRole('option', { name: 'Gal' })).not.toBeNull());
  type(screen.getByLabelText(/^Rate unit for/), 'Gal');
  const said = screen.queryByText(WARNING)?.parentElement;
  const warned = said ? within(said).getAllByRole('listitem').map((li) => li.textContent) : [];
  H.save.mockResolvedValueOnce({ data: { billing_set_id: 'set-1', invoice_group_id: 'g1' }, error: null });
  fireEvent.click(screen.getByRole('button', { name: /save draft/i }));
  await waitFor(() => expect(H.save).toHaveBeenCalledTimes(1));
  return { warned, sent: H.save.mock.calls[0][0] };
};
const SENT = {
  p_source_job_id: 'job-1',
  p_fields: [{ field_id: 'field-1', applied_acres: 40 }, { field_id: 'field-2', applied_acres: 10 }],
  p_lines: [{ line_kind: 'service', application_service_id: 'svc-1', source_acres: 50 }, { line_kind: 'chemical', product_id: 'p1', source_quantity: 10, rate_unit: 'Gal' }],
};

beforeEach(() => {
  for (const mock of Object.values(H)) mock.mockReset();
  H.record.mockResolvedValue({ data: RECORD, error: null });
});

it('Smith and Jones: 40 typed for 30 sprayed is said with both numbers, and is saved as typed', async () => {
  await open();
  await screen.findByText('Sprayed: 30 acres');
  expect(screen.getByText('Sprayed: 10 acres')).toBeInTheDocument();
  expect(screen.queryByText(WARNING)).not.toBeInTheDocument(); // nothing typed yet
  const { warned, sent } = await fillAndSave();
  expect(screen.getByText('Sprayed: 40 acres')).toBeInTheDocument();
  expect(screen.getByText('Sprayed: 8 Gal')).toBeInTheDocument();
  expect(warned).toEqual(['Home quarter: 40 acres typed, 30 sprayed.', 'Ground: 50 acres typed, 40 sprayed.', 'Invented Max: 10 Gal typed, 8 Gal sprayed.']);
  expect(sent).toMatchObject(SENT);
  // The job-level record that kept its acres, the oldest one: the one Transfer to Invoice bills from.
  expect(H.asked.mock.calls.filter(([name]) => name !== 'select')).toEqual([['eq', 'source_type', 'job'], ['eq', 'source_id', 'job-1'],
    ['is', 'job_applied_record_id', null], ['not', 'sprayed_revision', 'is', null], ['order', 'created_at'], ['order', 'id'], ['limit', 1]]);
}, 15_000);

it.each([
  ['the record kept no acres', () => Promise.resolve({ data: null, error: null }), 0],
  ['the read fails', () => Promise.resolve({ data: null, error: { message: 'no' } }), 1],
  ['the read has no answer yet', () => new Promise(() => undefined), 0],
])('shows and says nothing, and sends the same save, when %s', async (_why, answer, reported) => {
  H.record.mockImplementation(answer);
  await open();
  const { warned, sent } = await fillAndSave();
  expect(screen.queryByText(/^Sprayed:/)).not.toBeInTheDocument();
  expect(warned).toEqual([]);
  expect(sent).toMatchObject(SENT);
  expect(H.sentry).toHaveBeenCalledTimes(reported);
}, 15_000);

it('without a source job nothing is read, shown or said', async () => {
  await open('');
  type(acres()[0], '40');
  expect(H.record).not.toHaveBeenCalled();
  expect(screen.queryByText(/^Sprayed:/)).not.toBeInTheDocument();
  expect(screen.queryByText(WARNING)).not.toBeInTheDocument();
});

it('a field recorded at 0 acres is said with what to do, and not that it can be saved', async () => {
  H.record.mockResolvedValue({ data: { ...RECORD, application_record_fields: [{ field_id: 'field-1', acres: '30' }, { field_id: 'field-2', acres: '0' }] }, error: null });
  await open();
  await screen.findByText('Sprayed: 0 acres');
  type(acres()[0], '30');
  type(acres()[1], '0');
  expect(screen.getByRole('listitem')).toHaveTextContent('Creek field: 0 sprayed. Remove this field; it is not billed.');
  fireEvent.click(screen.getByRole('button', { name: /save draft/i }));
  expect(H.toast).toHaveBeenLastCalledWith('error', 'The spray record has 0 acres for Creek field, so it is not billed. Remove the field.');
  type(acres()[1], '40');
  expect(screen.getByText('Check this against what was sprayed.')).toBeInTheDocument();
  expect(screen.getByRole('listitem')).toHaveTextContent('Creek field: 40 acres typed, 0 sprayed. Remove this field; it is not billed.');
  fireEvent.click(screen.getAllByRole('button', { name: 'Remove field' })[1]);
  expect(screen.queryByText(/what was sprayed/)).not.toBeInTheDocument();
});

it('another job shows its own numbers, never the first one\'s late answer', async () => {
  let late: () => void = () => undefined;
  H.record.mockImplementationOnce(() => new Promise((ok) => { late = () => ok({ data: RECORD, error: null }); }));
  H.record.mockResolvedValueOnce({ data: { product_data: [], application_record_fields: [{ field_id: 'field-1', acres: '12.5' }] }, error: null });
  await open();
  fireEvent.click(screen.getByRole('button', { name: /clear/i }));
  await pick('Source job', 'JOB', /JOB-2/);
  await screen.findByText('Sprayed: 12.5 acres');
  late();
  await waitFor(() => expect(H.record).toHaveBeenCalledTimes(2));
  expect(screen.queryByText('Sprayed: 30 acres')).not.toBeInTheDocument();
});

it('a record too long to read whole says so, and does not say it can simply be saved', async () => {
  H.record.mockResolvedValue({ data: { product_data: [], application_record_fields: Array.from({ length: 1000 }, (_, i) => ({ field_id: `far-${i}`, acres: '1' })) }, error: null });
  await open();
  type(acres()[0], '40');
  expect(await screen.findByText('Check this against what was sprayed.')).toBeInTheDocument();
  expect(screen.getByRole('listitem')).toHaveTextContent('some of them may not be compared here');
});
