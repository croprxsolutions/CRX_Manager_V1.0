import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';

// #3269: a job covers two fields and Creek field was filed at 0 acres. What each way of entering it says, up to the save.
const H = vi.hoisted(() => ({ toast: vi.fn(), save: vi.fn(), resolve: vi.fn(), names: vi.fn() }));
vi.mock('../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../lib/db')>('../lib/db');
  const from = (table: string) => {
    const all: Record<string, unknown[]> = {
      fields: [{ id: 'field-1', field_name: 'Home quarter' }, { id: 'field-2', field_name: 'Creek field' }, { id: 'field-3', field_name: 'Third field' },
        { id: 'field-4', field_name: 'Twin', customer: { farm_name: 'Smith Farms' } }, { id: 'field-5', field_name: 'Twin', customer: { farm_name: 'Jones Farms' } }],
      customers: [{ id: 'c1', farm_name: 'Smith' }, { id: 'c2', farm_name: 'Jones' }, { id: 'c3', farm_name: 'Third' }],
      jobs: ['1', '2'].map((n) => ({ id: `job-${n}`, job_number: `JOB-${n}`, job_date: '2026-06-01', status: 'completed', customer: { farm_name: 'Seed Farm' } })),
      application_services: [{ id: 'svc-1', name: 'Ground' }],
      field_app_billing_lines: [{ created_at: 't' }],
      invoices_postable: [{ id: 'i1', invoice_number: 'INV-1', customer_id: 'c1', status: 'draft', deleted_at: null, updated_at: 't', invoice_group_id: 'g1' }],
    };
    const rows = all[table] ?? [];
    const q: Record<string, unknown> = {
      then: async (ok: (v: unknown) => unknown) => ok({ data: (table === 'customers' && (await H.names())) || rows, error: null }),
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
const OWNER: Record<string, string> = { 'field-1': 'c1', 'field-2': 'c2', 'field-3': 'c3' };
const vector = ({ p_field_ids: ids, p_applied_acres_map: map }: { p_field_ids: string[]; p_applied_acres_map: Record<string, number> }) => {
  const total = ids.reduce((sum, id) => sum + map[id], 0);
  return { data: ids.map((id) => ({ customer_id: OWNER[id], micro_pct: Math.round((map[id] / total) * 100_000_000) })), error: null };
};
const resolveSplit = () => fireEvent.click(screen.getByRole('button', { name: /Resolve default split/ }));
const OUT_OF_DATE = 'The source job, fields or acres changed, so the default split is out of date. Press Resolve default split again.';
const CHANGED = 'The split changed, so this line is on the default percents. If you agreed on other percents, type them again, and check the prices.';
const setUp = async () => {
  render(<MemoryRouter><FieldAppSplitInvoiceEditor /></MemoryRouter>);
  await pick('Source job', 'JOB', /JOB-1/);
  for (const name of ['Home quarter', 'Creek field']) {
    await pick('Add a field', name.slice(0, 5), new RegExp(name));
    fireEvent.click(screen.getByRole('button', { name: /^Add$/ }));
  }
  fireEvent.change(acres()[0], { target: { value: '30' } });
  fireEvent.change(acres()[1], { target: { value: '40' } });
  resolveSplit();
  await screen.findByText('Billing Members (default split)');
  await waitFor(() => expect(screen.getAllByText('Jones')).not.toHaveLength(0));
};
const pickJob2 = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Clear source job' }));
  await pick('Source job', 'JOB', /JOB-2/);
};
/** What the next press of Resolve gives. */
const willResolveTo = (...split: Array<[string, number]>) =>
  H.resolve.mockResolvedValueOnce({ data: split.map(([customer_id, pct]) => ({ customer_id, micro_pct: pct * 1_000_000 })), error: null });
const removeCreek = () => fireEvent.click(screen.getAllByRole('button', { name: 'Remove field' })[1]);
const flatFee = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Flat fee' }));
  fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Spraying' } });
  fireEvent.change(screen.getByLabelText('Amount ($)'), { target: { value: '100.01' } });
};
const percents = () => screen.getAllByRole('spinbutton').filter((b) => b.getAttribute('max') === '100') as HTMLInputElement[];

beforeEach(() => {
  H.toast.mockReset(); H.save.mockReset(); H.resolve.mockReset(); H.names.mockReset();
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
  expect(screen.queryByText('Jones')).not.toBeInTheDocument();
  await pressSave(); // the split shown before is out of date
  expect(H.toast).toHaveBeenLastCalledWith('error', 'Resolve the default split before saving.');
  resolveSplit();
  await screen.findByText('100.0000%');
  H.save.mockResolvedValueOnce(SAVED);
  await pressSave();
  await waitFor(() => expect(H.save).toHaveBeenCalledTimes(2));
  const sent = H.save.mock.calls[1][0];
  expect(sent).toMatchObject({ p_source_job_id: 'job-1', p_fields: [{ field_id: 'field-1', applied_acres: 30 }] });
  expect(sent.p_lines).toEqual([{ line_kind: 'flat_fee', description: 'Spraying', source_flat_cents: 10001 }]);
});

it('a line split by hand is no longer one when a single grower is left: no share or reason is sent', async () => {
  await setUp();
  flatFee();
  for (const [i, value] of ['50', '50'].entries()) fireEvent.change(percents()[i], { target: { value } });
  fireEvent.change(screen.getByPlaceholderText('Reason for custom split (optional)'), { target: { value: 'Agreed half and half' } });
  removeCreek();
  resolveSplit();
  await screen.findByText('100.0000%');
  expect(percents().map((b) => b.value)).toEqual(['100']);
  H.save.mockResolvedValueOnce(SAVED);
  await pressSave();
  await waitFor(() => expect(H.save).toHaveBeenCalledTimes(1));
  expect(H.save.mock.calls[0][0].p_lines).toEqual([{ line_kind: 'flat_fee', description: 'Spraying', source_flat_cents: 10001 }]);
});

it('the grower left keeps a price typed for them, and what is sent holds only them', async () => {
  await setUp();
  fireEvent.click(screen.getByRole('button', { name: 'Service' }));
  fireEvent.change(screen.getByLabelText('Application service'), { target: { value: 'svc-1' } });
  fireEvent.click(screen.getAllByLabelText('price override')[0]);
  fireEvent.change(screen.getByPlaceholderText('$ / unit'), { target: { value: '7.25' } });
  removeCreek();
  resolveSplit();
  await screen.findByText('100.0000%');
  H.save.mockResolvedValueOnce(SAVED);
  await pressSave();
  await waitFor(() => expect(H.save).toHaveBeenCalledTimes(1));
  expect(H.save.mock.calls[0][0].p_lines[0].shares).toEqual([{ customer_id: 'c1', micro_pct: 100_000_000, split_mode: 'custom', price_mode: 'override', override_unit_price_cents: 725 }]);
});

it('typed percents go when the split changes, also between growers nobody edited, and the line says so', async () => {
  willResolveTo(['c1', 40], ['c2', 30], ['c3', 20], ['c4', 10]);
  await setUp();
  flatFee();
  const note = () => screen.queryByText(CHANGED);
  for (const [i, value] of ['45', '25'].entries()) fireEvent.change(percents()[i], { target: { value } });
  fireEvent.change(screen.getByPlaceholderText('Reason for custom split (optional)'), { target: { value: 'Agreed' } });
  fireEvent.change(acres()[1], { target: { value: '41' } });
  willResolveTo(['c1', 40], ['c2', 30], ['c3', 10], ['c4', 20]);
  resolveSplit();
  await waitFor(() => expect(percents().map((b) => b.value)).toEqual(['40', '30', '10', '20']));
  expect(note()).toBeInTheDocument();
  H.save.mockResolvedValueOnce(SAVED);
  await pressSave();
  await waitFor(() => expect(H.save).toHaveBeenCalledTimes(1));
  expect(H.save.mock.calls[0][0].p_lines).toEqual([{ line_kind: 'flat_fee', description: 'Spraying', source_flat_cents: 10001 }]); // the default split
  fireEvent.change(percents()[0], { target: { value: '45' } });
  expect(note()).not.toBeInTheDocument();
  expect(screen.getByPlaceholderText('Reason for custom split (optional)')).toHaveValue('');
});

it('Resolve that gives the same split again keeps what was typed, also on a line added while it was out of date', async () => {
  await setUp();
  flatFee();
  const typed = () => percents().map((b) => b.value);
  for (const [i, value] of ['45', '55'].entries()) fireEvent.change(percents()[i], { target: { value } });
  fireEvent.change(screen.getByPlaceholderText('Reason for custom split (optional)'), { target: { value: 'Agreed' } });
  resolveSplit();
  await waitFor(() => expect(typed()).toEqual(['45', '55']));
  for (const value of ['41', '40']) fireEvent.change(acres()[1], { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Service' }));
  resolveSplit();
  await waitFor(() => expect(typed()).toEqual(['45', '55', '42.857143', '57.142857']));
  expect(screen.getByPlaceholderText('Reason for custom split (optional)')).toHaveValue('Agreed');
  expect(screen.queryByText(CHANGED)).not.toBeInTheDocument();
});

it('typed percents that were the default ones are still said to have gone', async () => {
  willResolveTo(['c1', 60], ['c2', 40]);
  await setUp();
  flatFee();
  for (const value of ['61', '60']) fireEvent.change(percents()[0], { target: { value } });
  fireEvent.change(screen.getByPlaceholderText('Reason for custom split (optional)'), { target: { value: 'Agreed' } });
  fireEvent.click(screen.getByRole('button', { name: 'Flat fee' })); // nothing typed on its split
  willResolveTo(['c1', 70], ['c2', 30]);
  resolveSplit();
  await waitFor(() => expect(percents().map((b) => b.value)).toEqual(['70', '30', '70', '30']));
  expect(screen.getAllByText(CHANGED)).toHaveLength(1);
});

it('growers that come back in another order get their own percent and price, and the line says the split changed', async () => {
  willResolveTo(['c1', 60], ['c2', 40]);
  await setUp();
  fireEvent.click(screen.getByRole('button', { name: 'Service' }));
  fireEvent.change(screen.getByLabelText('Application service'), { target: { value: 'svc-1' } });
  for (const [i, value] of ['40', '60'].entries()) fireEvent.change(percents()[i], { target: { value } });
  fireEvent.click(screen.getAllByLabelText('price override')[0]);
  fireEvent.change(screen.getByPlaceholderText('$ / unit'), { target: { value: '7.25' } });
  willResolveTo(['c2', 40], ['c1', 60]); // the same split
  resolveSplit();
  await waitFor(() => expect(screen.getAllByText(/^\d+\.\d{4}%$/).map((p) => p.textContent)).toEqual(['40.0000%', '60.0000%'])); // Jones first now
  expect(percents().map((b) => b.value)).toEqual(['40', '60']);
  expect(screen.queryByText(CHANGED)).not.toBeInTheDocument();
  willResolveTo(['c2', 25], ['c1', 75]);
  resolveSplit();
  expect(await screen.findByText(CHANGED)).toBeInTheDocument();
  H.save.mockResolvedValueOnce(SAVED);
  await pressSave();
  await waitFor(() => expect(H.save).toHaveBeenCalledTimes(1));
  expect(H.save.mock.calls[0][0].p_lines[0].shares).toEqual([
    { customer_id: 'c2', micro_pct: 25_000_000, split_mode: 'custom', price_mode: 'default' },
    { customer_id: 'c1', micro_pct: 75_000_000, split_mode: 'custom', price_mode: 'override', override_unit_price_cents: 725 },
  ]);
});

it('the note about the changed split goes when the line is reset, not when a price is typed', async () => {
  await setUp();
  fireEvent.click(screen.getByRole('button', { name: 'Service' }));
  fireEvent.change(percents()[0], { target: { value: '50' } });
  fireEvent.change(acres()[1], { target: { value: '10' } });
  resolveSplit();
  expect(await screen.findByText(CHANGED)).toBeInTheDocument();
  fireEvent.click(screen.getAllByLabelText('price override')[0]);
  expect(screen.getByText(CHANGED)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Reset to default' }));
  expect(screen.queryByText(CHANGED)).not.toBeInTheDocument();
});

it('acres typed on a service line have to be typed again once a field is taken off, with or without a job', async () => {
  await setUp();
  fireEvent.click(screen.getByRole('button', { name: 'Clear source job' }));
  fireEvent.click(screen.getByRole('button', { name: 'Service' }));
  fireEvent.change(screen.getByLabelText('Application service'), { target: { value: 'svc-1' } });
  const box = screen.getByLabelText('Total acres (optional)') as HTMLInputElement;
  fireEvent.change(box, { target: { value: '25' } });
  removeCreek();
  expect(screen.getByRole('status')).toHaveTextContent('25 acres were typed here before Creek field was removed. Enter the acres again.');
  expect(box.value).toBe('');
  resolveSplit();
  await screen.findByText('100.0000%');
  await pressSave();
  expect(H.toast).toHaveBeenLastCalledWith('error', 'A field was removed after the acres on a service line were typed. Enter the acres again.');
  expect(H.save).not.toHaveBeenCalled();
  // One key typed and erased again is still no answer.
  fireEvent.change(box, { target: { value: '1' } });
  expect(screen.queryByText(/acres were typed here/)).not.toBeInTheDocument();
  fireEvent.change(box, { target: { value: '' } });
  expect(screen.getByText(/acres were typed here/)).toBeInTheDocument();
  await pressSave();
  expect(H.save).not.toHaveBeenCalled();
  fireEvent.change(box, { target: { value: '25' } });
  expect(screen.queryByText(/acres were typed here/)).not.toBeInTheDocument();
  H.save.mockResolvedValueOnce(SAVED);
  await pressSave();
  await waitFor(() => expect(H.save).toHaveBeenCalledTimes(1));
  expect(H.save.mock.calls[0][0].p_lines).toEqual([{ line_kind: 'service', application_service_id: 'svc-1', source_acres: 25 }]);
});

it('a fee or quantity typed for all the fields stays, and says the growers left pay all of it', async () => {
  await setUp();
  flatFee();
  fireEvent.click(screen.getByRole('button', { name: 'Chemical' }));
  fireEvent.change(screen.getByLabelText('Total quantity'), { target: { value: '7' } });
  fireEvent.click(screen.getByRole('button', { name: 'Flat fee' })); // nothing typed on this one
  removeCreek();
  const notes = () => screen.queryAllByText('This was typed before Creek field was removed. The growers left now pay all of it.');
  expect(notes()).toHaveLength(2);
  expect(screen.getByLabelText('Total quantity')).toHaveValue(7);
  fireEvent.change(screen.getByLabelText('Total quantity'), { target: { value: '3' } });
  fireEvent.change(screen.getAllByLabelText('Amount ($)')[0], { target: { value: '60' } });
  expect(notes()).toHaveLength(0);
});

const CHANGES: Array<[string, () => void | Promise<void>]> = [
  ['a field is taken off', () => removeCreek()],
  ['acres change', () => { fireEvent.change(acres()[1], { target: { value: '41' } }); }],
  ['another source job is picked', () => pickJob2()],
  ['the source job is taken off', () => { fireEvent.click(screen.getByRole('button', { name: 'Clear source job' })); }],
  ['a field is added', async () => {
    await pick('Add a field', 'Third', /Third field/);
    fireEvent.click(screen.getByRole('button', { name: /^Add$/ }));
  }],
];
it.each(CHANGES)('the split shown is out of date once %s, and only the answer to the last press of Resolve counts', async (_what, change) => {
  await setUp();
  const replies: Array<{ ok: (v: unknown) => void; no: (e: Error) => void }> = [];
  H.resolve.mockImplementation(() => new Promise((ok, no) => { replies.push({ ok, no }); }));
  const members = () => screen.queryByText('Billing Members (default split)');
  const resolveButton = () => screen.getByRole('button', { name: /Resolve default split/ });
  resolveSplit(); // answered late
  await change();
  expect(members()).not.toBeInTheDocument();
  expect(screen.getByText(OUT_OF_DATE)).toBeInTheDocument();
  resolveSplit(); // refused late
  fireEvent.change(acres()[0], { target: { value: '29' } });
  resolveSplit();
  expect(replies).toHaveLength(3);
  H.toast.mockReset();
  await act(async () => { replies[0].ok({ data: [{ customer_id: 'c1', micro_pct: 100_000_000 }], error: null }); replies[1].no(new Error('late')); });
  expect(members()).not.toBeInTheDocument();
  expect(H.toast).not.toHaveBeenCalled();
  for (const button of [resolveButton(), screen.getByRole('button', { name: /save draft/i })]) expect(button).toBeDisabled(); // still waiting for the last one
  await act(async () => { replies[2].ok({ data: [{ customer_id: 'c1', micro_pct: 70_000_000 }, { customer_id: 'c2', micro_pct: 30_000_000 }], error: null }); });
  expect(members()).toBeInTheDocument();
  expect(screen.getByText('70.0000%')).toBeInTheDocument();
  expect(resolveButton()).toBeEnabled();
  expect(screen.getByRole('button', { name: /save draft/i })).toBeEnabled();
});

it('acres changed and changed back need Resolve again', async () => {
  await setUp();
  flatFee();
  for (const value of ['41', '40']) fireEvent.change(acres()[1], { target: { value } });
  expect(screen.queryByText('Billing Members (default split)')).not.toBeInTheDocument();
  await pressSave();
  expect(H.toast).toHaveBeenLastCalledWith('error', 'Resolve the default split before saving.');
  expect(H.save).not.toHaveBeenCalled();
});

it('another job picked while its split is awaited: with a price typed, only the split of the new job is sent', async () => {
  let late: (v: unknown) => void = () => undefined;
  willResolveTo(['c1', 70], ['c2', 30]);
  await setUp();
  fireEvent.click(screen.getByRole('button', { name: 'Service' }));
  fireEvent.change(screen.getByLabelText('Application service'), { target: { value: 'svc-1' } });
  fireEvent.click(screen.getAllByLabelText('price override')[0]);
  fireEvent.change(screen.getByPlaceholderText('$ / unit'), { target: { value: '7.25' } });
  H.resolve.mockImplementationOnce(() => new Promise((ok) => { late = ok; }));
  resolveSplit();
  await pickJob2();
  await act(async () => { late({ data: [{ customer_id: 'c1', micro_pct: 70_000_000 }, { customer_id: 'c2', micro_pct: 30_000_000 }], error: null }); });
  await pressSave();
  expect(H.toast).toHaveBeenLastCalledWith('error', 'Resolve the default split before saving.');
  expect(H.save).not.toHaveBeenCalled();
  willResolveTo(['c1', 50], ['c2', 50]);
  resolveSplit();
  await waitFor(() => expect(screen.getAllByText('50.0000%')).toHaveLength(2));
  expect(H.resolve.mock.lastCall![0]).toMatchObject({ p_source_job_id: 'job-2' });
  expect(screen.getByText(CHANGED)).toBeInTheDocument(); // a price was typed
  H.save.mockResolvedValueOnce(SAVED);
  await pressSave();
  await waitFor(() => expect(H.save).toHaveBeenCalledTimes(1));
  expect(H.save.mock.calls[0][0]).toMatchObject({ p_source_job_id: 'job-2' });
  expect(H.save.mock.calls[0][0].p_lines[0].shares).toEqual([
    { customer_id: 'c1', micro_pct: 50_000_000, split_mode: 'custom', price_mode: 'override', override_unit_price_cents: 725 },
    { customer_id: 'c2', micro_pct: 50_000_000, split_mode: 'custom', price_mode: 'default' },
  ]);
});

it('names read for an earlier press of Resolve do not replace newer ones', async () => {
  await setUp();
  let old: (v: unknown) => void = () => undefined;
  H.names.mockImplementationOnce(() => new Promise((ok) => { old = ok; }));
  resolveSplit();
  await waitFor(() => expect(H.names).toHaveBeenCalledTimes(2));
  H.names.mockResolvedValueOnce([{ id: 'c1', farm_name: 'Smith' }, { id: 'c2', farm_name: 'Jones and Sons' }]);
  resolveSplit();
  await screen.findByText('Jones and Sons');
  await act(async () => { old([{ id: 'c1', farm_name: 'Smith' }, { id: 'c2', farm_name: 'Jones' }]); });
  expect(screen.getByText('Jones and Sons')).toBeInTheDocument();
});

it('two fields of the same name are told apart by their farm', async () => {
  await setUp();
  for (const farm of ['Smith', 'Jones']) {
    await pick('Add a field', 'Twin', new RegExp(`Twin.*${farm} Farms`));
    fireEvent.click(screen.getByRole('button', { name: /^Add$/ }));
  }
  expect(screen.getByText('Smith Farms')).toBeInTheDocument();
  expect(screen.getByText('Jones Farms')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Flat fee' }));
  fireEvent.change(screen.getByLabelText('Amount ($)'), { target: { value: '5' } });
  fireEvent.click(screen.getAllByRole('button', { name: 'Remove field' })[3]);
  expect(screen.getByText('This was typed before Twin (Jones Farms) was removed. The growers left now pay all of it.')).toBeInTheDocument();
});

it('an open search list closes when Save starts', async () => {
  await setUp();
  flatFee();
  const input = screen.getByRole('combobox', { name: 'Add a field' });
  act(() => input.focus());
  fireEvent.change(input, { target: { value: 'Third' } });
  await screen.findByRole('option', { name: /Third field/ });
  H.save.mockImplementationOnce(() => new Promise(() => undefined));
  fireEvent.click(screen.getByRole('button', { name: /save draft/i }));
  await waitFor(() => expect(H.save).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole('option', { name: /Third field/ })).not.toBeInTheDocument();
});

it('two fields taken off one after the other, then resolved, show the split of what is left', async () => {
  await setUp();
  await pick('Add a field', 'Third', /Third field/);
  fireEvent.click(screen.getByRole('button', { name: /^Add$/ }));
  fireEvent.change(acres()[2], { target: { value: '5' } });
  resolveSplit();
  await waitFor(() => expect(screen.getAllByText(/^\d+\.\d{4}%$/)).toHaveLength(3));
  for (const i of [2, 1]) fireEvent.click(screen.getAllByRole('button', { name: 'Remove field' })[i]);
  expect(screen.getByText(OUT_OF_DATE)).toBeInTheDocument();
  resolveSplit();
  await screen.findByText('100.0000%');
});

it('a failed resolve says so once and can be tried again', async () => {
  await setUp();
  removeCreek();
  H.toast.mockReset();
  H.resolve.mockResolvedValueOnce({ data: null, error: { message: 'Failed to fetch' } });
  resolveSplit();
  await waitFor(() => expect(H.toast).toHaveBeenCalledTimes(1));
  expect(H.toast).toHaveBeenCalledWith('error', expect.any(String));
  resolveSplit();
  await screen.findByText('100.0000%');
});

it('nothing that changes the split can be used while a save runs', async () => {
  await setUp();
  flatFee();
  let done: (v: unknown) => void = () => undefined;
  H.save.mockImplementationOnce(() => new Promise((ok) => { done = ok; }));
  const buttons = () => [...screen.getAllByRole('button', { name: 'Remove field' }), ...acres(), ...percents(), screen.getByLabelText('Amount ($)'),
    ...['Add', 'Resolve default split', 'Chemical', 'Service', 'Flat fee', 'Remove line', 'Clear source job'].map((name) => screen.getByRole('button', { name })),
    screen.getByRole('combobox', { name: 'Add a field' })];
  for (const one of buttons()) expect(one).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: /save draft/i }));
  await waitFor(() => expect(H.save).toHaveBeenCalledTimes(1));
  for (const one of buttons()) expect(one).toBeDisabled();
  await act(async () => { done(SAVED); });
  await waitFor(() => { for (const one of buttons()) expect(one).toBeEnabled(); });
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
