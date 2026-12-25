import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';

// #3269: a job covers two fields and Creek field was filed at 0 acres. What each way of entering it says, up to the save.
const H = vi.hoisted(() => ({ toast: vi.fn(), save: vi.fn() }));
vi.mock('../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../lib/db')>('../lib/db');
  const from = (table: string) => {
    const rows = {
      fields: [{ id: 'field-1', field_name: 'Home quarter' }, { id: 'field-2', field_name: 'Creek field' }],
      customers: [{ id: 'c1', farm_name: 'Seed Farm' }],
      jobs: [{ id: 'job-1', job_number: 'JOB-1', job_date: '2026-06-01', status: 'completed', customer: { farm_name: 'Seed Farm' } }],
      field_app_billing_lines: [{ created_at: 't' }],
      invoices_postable: [{ id: 'i1', invoice_number: 'INV-1', customer_id: 'c1', status: 'draft', deleted_at: null, updated_at: 't', invoice_group_id: 'g1' }],
    }[table] ?? [];
    const q: Record<string, unknown> = {
      then: async (ok: (v: unknown) => unknown) => ok({ data: rows, error: null }),
      maybeSingle: () => Promise.resolve({ data: { setting_value: 'true' }, error: null }),
    };
    for (const name of ['select', 'eq', 'is', 'not', 'in', 'or', 'order', 'limit', 'ilike', 'range', 'abortSignal']) q[name] = () => q;
    return q;
  };
  const rpc = (name: string, args: unknown) => (name === 'resolve_line_split_vector'
    ? Promise.resolve({ data: [{ customer_id: 'c1', micro_pct: 100_000_000 }], error: null }) : { abortSignal: () => H.save(args) });
  return { ...actual, supabase: { from, rpc }, supabaseUntyped: { from, rpc } };
});
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'user-1', role: 'admin' }, isSignedInAs: () => true }) }));

import FieldAppSplitInvoiceEditor, { splitBackendError } from './FieldAppSplitInvoiceEditor';

const REFUSAL = "SPLIT_FIELD_NOT_SPRAYED: this job's spray record has 0 acres for Creek field, so it is not billed. Remove it from the split, then save again. Nothing was saved.";
const SAID = "This job's spray record has 0 acres for Creek field, so it is not billed. Remove it from the split, then save again. Nothing was saved.";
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

beforeEach(() => { H.toast.mockReset(); H.save.mockReset(); });

it('leads to leaving the field off, with 0 typed and with acres typed, and then saves the others', async () => {
  render(<MemoryRouter><FieldAppSplitInvoiceEditor /></MemoryRouter>);
  await pick('Source job', 'JOB', /JOB-1/);
  for (const name of ['Home quarter', 'Creek field']) {
    await pick('Add a field', name.slice(0, 5), new RegExp(name));
    fireEvent.click(screen.getByRole('button', { name: /^Add$/ }));
  }
  fireEvent.change(acres()[0], { target: { value: '30' } });
  fireEvent.change(acres()[1], { target: { value: '40' } });
  fireEvent.click(screen.getByRole('button', { name: /Resolve default split/ }));
  await waitFor(() => expect(H.toast).toHaveBeenCalledWith('success', expect.stringContaining('Default split resolved')));
  fireEvent.click(screen.getByRole('button', { name: 'Flat fee' }));
  fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Spraying' } });
  fireEvent.change(screen.getByLabelText('Amount ($)'), { target: { value: '100.01' } });

  H.save.mockResolvedValueOnce({ data: null, error: { message: REFUSAL, code: '22023' } });
  await pressSave();
  expect(H.toast).toHaveBeenLastCalledWith('error', SAID);

  fireEvent.change(acres()[1], { target: { value: '0' } });
  await pressSave();
  expect(H.toast).toHaveBeenLastCalledWith('error', 'Field "Creek field" has no applied acres. Enter acres greater than zero, or remove the field.');
  expect(H.save).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getAllByRole('button', { name: 'Remove field' })[1]);
  H.save.mockResolvedValueOnce({ data: { billing_set_id: 'set-1', invoice_group_id: 'g1' }, error: null });
  await pressSave();
  await waitFor(() => expect(H.save).toHaveBeenCalledTimes(2));
  expect(H.save.mock.calls[1][0]).toMatchObject({ p_source_job_id: 'job-1', p_fields: [{ field_id: 'field-1', applied_acres: 30 }] });
});

it('a field name never makes the refusal read as a missing backend', () => {
  expect(splitBackendError(new Error(REFUSAL.replace('Creek field', 'Could not find')))).toContain('0 acres for Could not find');
});
