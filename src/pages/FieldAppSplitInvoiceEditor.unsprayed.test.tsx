import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';

// #3269: a job covers two fields and Creek field was filed at 0 acres. What each way of entering it says, up to the save.
const H = vi.hoisted(() => ({ toast: vi.fn(), save: vi.fn(), resolve: vi.fn() }));
vi.mock('../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../lib/db')>('../lib/db');
  const from = (table: string) => {
    const all: Record<string, unknown[]> = {
      fields: [{ id: 'field-1', field_name: 'Home quarter' }, { id: 'field-2', field_name: 'Creek field' }],
      customers: [{ id: 'c1', farm_name: 'Smith' }, { id: 'c2', farm_name: 'Jones' }],
      jobs: [{ id: 'job-1', job_number: 'JOB-1', job_date: '2026-06-01', status: 'completed', customer: { farm_name: 'Seed Farm' } }],
      application_services: [{ id: 'svc-1', name: 'Ground' }],
      field_app_billing_lines: [{ created_at: 't' }],
      invoices_postable: [{ id: 'i1', invoice_number: 'INV-1', customer_id: 'c1', status: 'draft', deleted_at: null, updated_at: 't', invoice_group_id: 'g1' }],
    };
    const rows = all[table] ?? [];
    const q: Record<string, unknown> = {
      then: async (ok: (v: unknown) => unknown) => ok({ data: rows, error: null }),
      maybeSingle: () => Promise.resolve({ data: { setting_value: 'true' }, error: null }),
    };
    for (const name of ['select', 'eq', 'is', 'not', 'in', 'or', 'order', 'limit', 'ilike', 'range', 'abortSignal']) q[name] = () => q;
    return q;
  };
  const rpc = (name: string, args: unknown) => (name === 'resolve_line_split_vector' ? H.resolve(args) : { abortSignal: () => H.save(args) });
  return { ...actual, supabase: { from, rpc }, supabaseUntyped: { from, rpc } };
});
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'user-1', role: 'admin' }, isSignedInAs: () => true }) }));

import FieldAppSplitInvoiceEditor, { splitBackendError } from './FieldAppSplitInvoiceEditor';

const REFUSAL = "SPLIT_FIELD_NOT_SPRAYED: this job's spray record has 0 acres for Creek field, so it is not billed. Remove it from the split, then save again. Nothing was saved.";
const SAID = "This job's spray record has 0 acres for Creek field, so it is not billed. Remove it from the split, then save again. Nothing was saved.";
const SAVED = { data: { billing_set_id: 'set-1', invoice_group_id: 'g1' }, error: null };
const pick = async (box: string, text: string, option: RegExp) => {
  const input = await screen.findByRole('combobox', { name: box });
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: text } });
  fireEvent.click(await screen.findByRole('option', { name: option }));
};
const acres = () => screen.getAllByLabelText(/Applied acres/);
const pressSave = async () => {
  const button = screen.getByRole('button', { name: /save draft/i });
  fireEvent.click(button);
  await waitFor(() => expect(button).toBeEnabled());
};

// 30 acres are Smith's (field-1) and 40 are Jones's (field-2).
const OWNER: Record<string, string> = { 'field-1': 'c1', 'field-2': 'c2' };
const vector = ({ p_field_ids: ids, p_applied_acres_map: map }: { p_field_ids: string[]; p_applied_acres_map: Record<string, number> }) => {
  const total = ids.reduce((sum, id) => sum + map[id], 0);
  return { data: ids.map((id) => ({ customer_id: OWNER[id], micro_pct: Math.round((map[id] / total) * 100_000_000) })), error: null };
};
const setUp = async () => {
  render(<MemoryRouter><FieldAppSplitInvoiceEditor /></MemoryRouter>);
  await pick('Source job', 'JOB', /JOB-1/);
  for (const name of ['Home quarter', 'Creek field']) {
    await pick('Add a field', name.slice(0, 5), new RegExp(name));
    fireEvent.click(screen.getByRole('button', { name: /^Add$/ }));
  }
  fireEvent.change(acres()[0], { target: { value: '30' } });
  fireEvent.change(acres()[1], { target: { value: '40' } });
  fireEvent.click(screen.getByRole('button', { name: /Resolve default split/ }));
  await screen.findByText('Billing Members (default split)');
  await waitFor(() => expect(screen.getAllByText('Jones')).not.toHaveLength(0));
};
const removeCreek = () => fireEvent.click(screen.getAllByRole('button', { name: 'Remove field' })[1]);
const flatFee = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Flat fee' }));
  fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Spraying' } });
  fireEvent.change(screen.getByLabelText('Amount ($)'), { target: { value: '100.01' } });
};
const percents = () => screen.getAllByRole('spinbutton').filter((b) => b.getAttribute('max') === '100') as HTMLInputElement[];

beforeEach(() => {
  H.toast.mockReset(); H.save.mockReset(); H.resolve.mockReset();
  H.resolve.mockImplementation(async (args: Parameters<typeof vector>[0]) => vector(args));
});

it('leads to leaving the field off, with 0 typed and with acres typed, and then saves the others', async () => {
  await setUp();
  flatFee();

  H.save.mockResolvedValueOnce({ data: null, error: { message: REFUSAL, code: '22023' } });
  await pressSave();
  expect(H.toast).toHaveBeenLastCalledWith('error', SAID);

  fireEvent.change(acres()[1], { target: { value: '0' } });
  await pressSave();
  expect(H.toast).toHaveBeenLastCalledWith('error', 'Field "Creek field" has no applied acres. Enter acres greater than zero, or remove the field.');
  expect(H.save).toHaveBeenCalledTimes(1);

  removeCreek();
  await screen.findByText('100.0000%');
  expect(screen.queryByText('Jones')).not.toBeInTheDocument();
  H.save.mockResolvedValueOnce(SAVED);
  await pressSave();
  await waitFor(() => expect(H.save).toHaveBeenCalledTimes(2));
  const sent = H.save.mock.calls[1][0];
  expect(sent).toMatchObject({ p_source_job_id: 'job-1', p_fields: [{ field_id: 'field-1', applied_acres: 30 }] });
  expect(sent.p_lines).toEqual([{ line_kind: 'flat_fee', description: 'Spraying', source_flat_cents: 10001 }]);
});

it('a line split by hand follows the growers left, and what is sent holds only them', async () => {
  await setUp();
  flatFee();
  fireEvent.change(percents()[0], { target: { value: '50' } });
  fireEvent.change(percents()[1], { target: { value: '50' } });
  removeCreek();
  await screen.findByText('100.0000%');
  expect(percents().map((b) => b.value)).toEqual(['100']);
  H.save.mockResolvedValueOnce(SAVED);
  await pressSave();
  await waitFor(() => expect(H.save).toHaveBeenCalledTimes(1));
  expect(H.save.mock.calls[0][0].p_lines[0].shares).toEqual([{ customer_id: 'c1', micro_pct: 100_000_000, split_mode: 'custom', price_mode: 'default' }]);
});

it('a grower added after a line was split by hand comes in, and the total is said before the save', async () => {
  await setUp();
  flatFee();
  removeCreek();
  await screen.findByText('100.0000%');
  for (const value of ['60', '100']) fireEvent.change(percents()[0], { target: { value } }); // split by hand, still 100%
  await pick('Add a field', 'Creek', /Creek field/);
  fireEvent.click(screen.getByRole('button', { name: /^Add$/ }));
  fireEvent.change(acres()[1], { target: { value: '40' } });
  fireEvent.click(screen.getByRole('button', { name: /Resolve default split/ }));
  await waitFor(() => expect(percents()).toHaveLength(2));
  await pressSave();
  expect(H.toast).toHaveBeenLastCalledWith('error', expect.stringContaining('they must total 100%'));
  expect(H.save).not.toHaveBeenCalled();
});

it('acres typed on a service line do not outlive the field taken off', async () => {
  await setUp();
  fireEvent.click(screen.getByRole('button', { name: 'Service' }));
  fireEvent.change(screen.getByLabelText('Application service'), { target: { value: 'svc-1' } });
  const box = screen.getByLabelText('Total acres (optional)') as HTMLInputElement;
  fireEvent.change(box, { target: { value: '70' } });
  removeCreek();
  expect(screen.getByRole('status')).toHaveTextContent('70 acres were typed here before Creek field was removed. Left blank, this line bills all the acres above.');
  expect(box.value).toBe('');
  await screen.findByText('100.0000%');
  H.save.mockResolvedValueOnce(SAVED);
  await pressSave();
  await waitFor(() => expect(H.save).toHaveBeenCalledTimes(1));
  expect(H.save.mock.calls[0][0].p_lines).toEqual([{ line_kind: 'service', application_service_id: 'svc-1' }]);
  // Typed again, they are sent, and the note goes.
  fireEvent.change(box, { target: { value: '25' } });
  expect(screen.queryByText(/acres were typed here/)).not.toBeInTheDocument();
});

it('an answer for the fields before the removal is not used', async () => {
  await setUp();
  flatFee();
  let late: (v: unknown) => void = () => undefined;
  H.resolve.mockImplementationOnce((args: Parameters<typeof vector>[0]) => new Promise((ok) => { late = () => ok(vector(args)); }));
  fireEvent.click(screen.getByRole('button', { name: /Resolve default split/ }));
  removeCreek();
  await screen.findByText('100.0000%');
  await act(async () => { late(undefined); });
  expect(screen.queryByText('Jones')).not.toBeInTheDocument();
  expect(screen.getByText('100.0000%')).toBeInTheDocument();
});

it('says every refusal about the job in plain words', () => {
  expect(splitBackendError(new Error('SPLIT_JOB_FIELDS_INCOMPLETE: this job also has Could not find. Add it, then save again.'))).toBe('This job also has Could not find. Add it, then save again.');
  expect(splitBackendError(new Error("JOB_CHANGED_AFTER_COMPLETION: this job's chemicals changed."))).toBe("This job's chemicals changed.");
  expect(splitBackendError(new Error('NOTHING_SPRAYED: every field has 0 acres.'))).toBe('Every field has 0 acres.');
  expect(splitBackendError(new Error('SPLIT_LINE_MEMBER_MISMATCH: line 1 customers do not equal the billing-set members')))
    .toBe('The growers on a line no longer match the fields on this split. Press Resolve default split, check the lines, then save again. Nothing was saved.');
});

it('a field name never makes the refusal read as a missing backend', () => {
  expect(splitBackendError(new Error(REFUSAL.replace('Creek field', 'Could not find')))).toContain('0 acres for Could not find');
});
