import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';

// #2912: what the page does around useSplitSave (its own rules are tested in useSplitSave.test.ts).
const H = vi.hoisted(() => ({ user: 'user-1', toast: vi.fn(), save: vi.fn(), reads: null as Promise<void> | null, isSignedInAs: (_id: string) => true }));
vi.mock('../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../lib/db')>('../lib/db');
  const from = (table: string) => {
    const rows = {
      fields: [{ id: 'field-1', field_name: 'North 40' }], customers: [{ id: 'c1', farm_name: 'Seed Farm' }],
      jobs: ['1', '2'].map((n) => ({ id: `job-${n}`, job_number: `JOB-${n}`, job_date: '2026-06-01', status: 'completed', customer: { farm_name: 'Seed Farm' } })),
      field_app_billing_lines: [{ created_at: 't' }],
      invoices_postable: [{ id: 'i1', invoice_number: 'INV-1', customer_id: 'c1', status: 'draft', deleted_at: null, updated_at: 't', invoice_group_id: 'g1' }],
    }[table] ?? [];
    const q: Record<string, unknown> = {
      then: async (ok: (v: unknown) => unknown) => { if (table === 'invoices_postable') await H.reads; return ok({ data: rows, error: null }); },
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
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: H.user, role: 'admin' }, isSignedInAs: H.isSignedInAs }) }));

import FieldAppSplitInvoiceEditor from './FieldAppSplitInvoiceEditor';

const noAnswer = { data: null, error: { message: 'TypeError: Failed to fetch', code: '' } };
const refused = (message: string) => ({ data: null, error: { message, code: 'P0001' } });
const receipt = { data: { billing_set_id: 'set-1', invoice_group_id: 'g1' }, error: null };
const saveButton = () => screen.getByRole('button', { name: /save draft/i });
const describeLine = (text: string) => fireEvent.change(screen.getByLabelText('Description'), { target: { value: text } });
const pressSave = async () => { fireEvent.click(saveButton()); await waitFor(() => expect(saveButton()).toBeEnabled()); };
const pick = async (box: string, text: string, option: RegExp) => {
  const input = await screen.findByRole('combobox', { name: box });
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: text } });
  fireEvent.click(await screen.findByRole('option', { name: option }));
};
/** A changed source job puts the default split out of date, so it is resolved again before the next save. */
const resolveAgain = async () => {
  fireEvent.click(screen.getByRole('button', { name: /Resolve default split/ }));
  await screen.findByText('Billing Members (default split)');
};
const leaveNotes = () => H.toast.mock.calls.filter(([, text]) => /^You left/.test(text as string)).map(([, text, options]) => [text, options]);

async function open(job?: string) {
  const element = <FieldAppSplitInvoiceEditor />;
  const router = createMemoryRouter([{ path: '/split-billing/new', element }, { path: '/split-billing/:id', element }], { initialEntries: ['/split-billing/new'] });
  render(<RouterProvider router={router} />);
  if (job) await pick('Source job', 'JOB', new RegExp(job));
  await pick('Add a field', 'North', /North 40/);
  fireEvent.click(screen.getByRole('button', { name: /^Add$/ }));
  fireEvent.change(await screen.findByLabelText(/Applied acres/), { target: { value: '40' } });
  fireEvent.click(screen.getByRole('button', { name: /Resolve default split/ }));
  await waitFor(() => expect(H.toast).toHaveBeenCalledWith('success', expect.stringContaining('Default split resolved')));
  fireEvent.click(screen.getByRole('button', { name: 'Flat fee' }));
  describeLine('First');
  fireEvent.change(screen.getByLabelText('Amount ($)'), { target: { value: '100.01' } });
  return router;
}
beforeEach(() => { H.user = 'user-1'; H.toast.mockReset(); H.save.mockReset(); H.reads = null; });

it('shows the note on the page, keeps it after a refusal, and says it once when the page is left for another split', async () => {
  const router = await open();
  H.save.mockResolvedValueOnce(noAnswer).mockResolvedValueOnce(refused('SPLIT_BILLING_DISABLED'));
  await pressSave();
  expect(screen.getByRole('alert')).toHaveTextContent(/may have gone through/);
  await pressSave();
  expect(H.toast).toHaveBeenCalledWith('error', expect.anything());
  expect(screen.getByRole('alert')).toHaveTextContent(/may have gone through/);
  await act(async () => { await router.navigate('/split-billing/set-9'); });
  expect(leaveNotes()).toEqual([[expect.stringMatching(/may have been saved/), { sticky: true }]]);
  expect(screen.queryByText(/may have gone through/)).not.toBeInTheDocument();
});

it('sends one save for two fast clicks, and says nothing late once the page is left', async () => {
  const router = await open();
  let answer!: (v: unknown) => void;
  H.save.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  act(() => { saveButton().click(); saveButton().click(); });
  await waitFor(() => expect(H.save).toHaveBeenCalled());
  await act(async () => { await router.navigate('/split-billing/set-9'); });
  await act(async () => { answer(receipt); await new Promise((resolve) => setTimeout(resolve, 0)); });
  expect(H.save).toHaveBeenCalledTimes(1);
  expect(leaveNotes()).toHaveLength(1);
  expect(H.toast).not.toHaveBeenCalledWith('success', 'Draft split invoice saved.');
});

it.each([
  ['saved', receipt, /^The split invoice you just left was saved as a draft/],
  ['refused', refused('SPLIT_DRAFT_CLOSED: closed'), /^The last Save of the split invoice you just left was refused/],
])('says the save was %s when the page is left after the answer, while it still reads what to show', async (_name, answer, note) => {
  const router = await open();
  H.save.mockResolvedValueOnce(receipt);
  await pressSave();
  describeLine('Second');
  H.save.mockResolvedValueOnce(answer);
  let finish!: () => void;
  H.reads = new Promise((resolve) => { finish = resolve; });
  H.toast.mockReset();
  fireEvent.click(saveButton());
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
  expect(H.save).toHaveBeenCalledTimes(2);
  await act(async () => { await router.navigate('/split-billing/set-9'); });
  await act(async () => { finish(); await new Promise((resolve) => setTimeout(resolve, 50)); });
  expect(H.toast.mock.calls).toEqual([['info', expect.stringMatching(note), { sticky: true }]]);
});

it('goes back to the first job with focus on the heading, and still names the found draft after a refusal', async () => {
  await open('JOB-1');
  H.save.mockResolvedValueOnce(noAnswer).mockResolvedValueOnce(refused('IDEMPOTENCY_PAYLOAD_CONFLICT')).mockResolvedValueOnce(receipt).mockResolvedValueOnce(refused('NO_PRICE'));
  await pressSave();
  fireEvent.click(screen.getByRole('button', { name: 'Clear source job' }));
  await pick('Source job', 'JOB', /JOB-2/);
  await resolveAgain();
  await pressSave();
  const back = screen.getByRole('button', { name: /^Go back to JOB-1/ });
  back.focus();
  fireEvent.click(back);
  expect(screen.getByRole('combobox', { name: 'Source job' })).toHaveValue('JOB-1 (2026-06-01) - Seed Farm');
  await waitFor(() => expect(screen.getByRole('heading', { name: 'Split Billing — New' })).toHaveFocus());
  await pressSave();
  expect(H.toast).toHaveBeenLastCalledWith('error', 'Resolve the default split before saving.');
  await resolveAgain();
  await pressSave();
  expect(screen.getByRole('alert')).toHaveTextContent(/INV-1.*Fix the problem/);
});

it('another person signing in starts an empty split page', async () => {
  const page = () => <MemoryRouter><FieldAppSplitInvoiceEditor /></MemoryRouter>;
  const { rerender } = render(page());
  const notes = () => screen.findByLabelText(/notes/i);
  fireEvent.change(await notes(), { target: { value: 'Typed by the first person' } });
  rerender(page());
  expect(await notes()).toHaveValue('Typed by the first person');
  H.user = 'user-2';
  rerender(page());
  expect(await notes()).toHaveValue('');
});
