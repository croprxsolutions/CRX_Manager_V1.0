/** Billing on another rep's job: "This is Rep A's job" is asked before the first change (Mason, 2026-12-25). */
import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FieldJobInvoicesView } from '../../types';

const { rpc, read, toast } = vi.hoisted(() => ({ rpc: vi.fn(), read: vi.fn(), toast: vi.fn() }));
vi.mock('../../lib/db', () => ({
  supabase: {}, supabaseUntyped: { rpc }, assertRpcResult: (data: unknown) => data, sanitizeError: (e: { message: string }) => e.message,
}));
vi.mock('../../lib/jobOwners', () => ({ readOtherRepJobs: read }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'rep-b', role: 'sales_rep' }, deniedPages: [] }) }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));

import { OtherRepWarningContext, useOtherRepWarning } from '../../hooks/useOtherRepWarning';
import FieldJobBilling from './FieldJobBilling';
import { billedSet, billLine, billPreview, billPrice, jobInvoices } from './fieldJobBilling.fixtures';
import type { BillPreview } from './fieldJobBillingModel';
import type { FieldJobUsage } from './fieldJobUsageModel';
import type { FieldJobWork } from './fieldWorkReviewModel';
import OtherRepNotice from './OtherRepNotice';
import { useAskedFieldWork } from './useAskedFieldWork';
import type { useFieldWork } from './useFieldWork';
import type { Refusal } from './useFieldJobBilling';

let view: FieldJobInvoicesView;
let preview: BillPreview;
let answers: (() => unknown)[] = [];
let actor = 0;
const usage = { job_id: 'J1', status: 'completed', flags: [], products: [], fields: [] } as unknown as FieldJobUsage;

/** The job page's warning and the panel's shared busy state, around Billing. */
function Panel({ checking }: { checking: boolean }) {
  const [work, setWork] = useState({ job_id: 'J1', status: 'completed' } as FieldJobWork);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [load] = useState(() => async () => { const fresh = { job_id: 'J1', status: view.status } as FieldJobWork; setWork(fresh); return fresh; });
  const [never] = useState(() => vi.fn());
  const asked = useAskedFieldWork({ busy, usageBusy: busy || checking, setBusy, send: vi.fn() } as unknown as ReturnType<typeof useFieldWork>);
  return <FieldJobBilling jobId="J1" actorId={`u${actor}`} work={work} usage={usage} usageWaiting={asked.usageBusy} names={(_, name) => name} isAdmin={false} hasUnsavedEdits={false}
    busy={asked.busy} setBusy={setBusy} load={load} refusal={refusal} setRefusal={setRefusal} setNeverBilled={never} onWritten={vi.fn()} sendWork={asked.send} />;
}
function Page({ checking = false }: { checking?: boolean }) {
  const warning = useOtherRepWarning(['J1']);
  return (
    <MemoryRouter><OtherRepWarningContext value={warning}>
      <OtherRepNotice warning={warning} />
      <Panel checking={checking} />
    </OtherRepWarningContext></MemoryRouter>
  );
}
const strip = () => screen.findByText("This is Rep A's job.");
const question = () => screen.queryByText(/Go ahead anyway\?/);
const dialog = () => within(screen.getByRole('dialog'));
/** Waits for the button: Billing's own reads can land after the strip. */
const press = async (name: string | RegExp) => {
  const button = (await screen.findAllByRole('button', { name })).at(-1)!;
  await act(async () => { fireEvent.click(button); });
};
const sent = (name: string) => rpc.mock.calls.filter((call) => call[0] === name).map((call) => call[1] as Record<string, unknown>);
const lose = () => { throw new TypeError('Failed to fetch'); };
const MADE = () => ({ data: { success: true, sent_back: false, invoices: [{ invoice_number: 'INV-1', status: 'unposted' }] }, error: null });

beforeEach(() => {
  actor += 1; // Retry keys outlive a panel; a new person per test keeps them apart.
  view = jobInvoices(); preview = billPreview(); answers = [];
  toast.mockReset();
  read.mockReset().mockResolvedValue({ jobIds: ['J1'], names: ['Rep A'] });
  rpc.mockReset().mockImplementation(async (name: string) => {
    if (name === 'get_field_job_invoices') return { data: view, error: null };
    if (name === 'preview_field_job_invoices') return { data: preview, error: null };
    return (answers.shift() ?? MADE)();
  });
});

describe("billing another rep's job", () => {
  it.each(['Go back', 'Escape'])('Make invoices: %s sends nothing and keeps the confirmation; Go ahead makes them once, and nothing asks again', async (way) => {
    render(<Page />);
    await strip();
    await press('Make 2 invoices');
    await press('Make 2 invoices');
    expect(question()).toHaveTextContent("This is Rep A's job. Go ahead anyway?");
    if (way === 'Escape') await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }); }); else await press('Go back');
    expect(question()).toBeNull();
    expect(dialog().getByText('Make 2 invoices?')).toBeVisible();
    expect(dialog().getByRole('button', { name: 'Make 2 invoices' })).toBeEnabled();
    expect(sent('invoice_field_job')).toHaveLength(0);

    await press('Make 2 invoices');
    view = jobInvoices({ status: 'invoiced', set: billedSet() });
    await press('Go ahead');
    await waitFor(() => expect(sent('invoice_field_job')).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await press('Send back');
    fireEvent.change(dialog().getByLabelText(/Reason/), { target: { value: 'Wrong payer' } });
    await press('Send back');
    await waitFor(() => expect(sent('return_field_job_invoices')).toHaveLength(1));
    expect(question()).toBeNull();
  });

  it('Save all prices: Go back sends nothing and leaves the button working; Go ahead saves every price, asked once', async () => {
    const products = [['P1', 'Weedout'], ['P2', 'Wetter']];
    const bill = (saved: string[]) => billPreview({ state: `s${saved.length}`, costs: undefined, lines: products.map(([id, name]) => billLine({ product_id: id, name, below_cost: saved.includes(id) ? false : null })),
      prices: products.map(([id, name]) => billPrice({ product_id: id, product_name: name, options: [], pick: saved.includes(id) ? { id: `c-${id}`, reason: null, by: 'rep-b', by_name: 'Rep B', at: '2026-12-02T15:00:00Z' } : null })) });
    preview = bill([]);
    const saves = (id: string, done: string[]) => () => { preview = bill(done); return { data: { success: true, choice_id: `c-${id}` }, error: null }; };
    answers = [saves('P1', ['P1']), saves('P2', ['P1', 'P2'])];
    render(<Page />);
    await strip();
    await press('Save all prices');
    expect(question()).toHaveTextContent("This is Rep A's job. Go ahead anyway?");
    await press('Go back');
    expect(sent('choose_field_job_billing')).toHaveLength(0);
    await press('Save all prices');
    await press('Go ahead');
    await waitFor(() => expect(sent('choose_field_job_billing').map((a) => a.p_target_id)).toEqual(['P1', 'P2']));
    expect(question()).toBeNull();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save all prices' })).not.toBeInTheDocument());
  });

  it('Send back keeps the typed reason on Go back, and sends it on Go ahead', async () => {
    view = jobInvoices({ status: 'invoiced', set: billedSet() });
    render(<Page />);
    await strip();
    await press('Send back');
    fireEvent.change(dialog().getByLabelText(/Reason/), { target: { value: 'Wrong payer' } });
    await press('Send back');
    await press('Go back');
    expect(sent('return_field_job_invoices')).toHaveLength(0);
    expect(dialog().getByLabelText(/Reason/)).toHaveValue('Wrong payer');
    expect(dialog().getByLabelText(/Reason/)).toBeEnabled();
    await press('Send back');
    await press('Go ahead');
    await waitFor(() => expect(sent('return_field_job_invoices')).toEqual([expect.objectContaining({ p_reason: 'Wrong payer' })]));
  });

  it('a price keeps what was typed on Go back, and is sent as typed on Go ahead', async () => {
    render(<Page />);
    await strip();
    await press('Change price: Weedout');
    await act(async () => { fireEvent.click(dialog().getByRole('button', { name: /Bill at/ })); });
    await act(async () => { fireEvent.click(screen.getByRole('option', { name: /^Type/ })); });
    fireEvent.change(dialog().getByLabelText(/^Price/), { target: { value: '12.34' } });
    fireEvent.change(dialog().getByLabelText(/^Reason/), { target: { value: 'Agreed by phone' } });
    await press('Save');
    expect(question()).not.toBeNull();
    await press('Go back');
    expect(sent('choose_field_job_billing')).toHaveLength(0);
    expect(dialog().getByLabelText(/^Price/)).toHaveValue('12.34');
    expect(dialog().getByLabelText(/^Reason/)).toHaveValue('Agreed by phone');
    await press('Save');
    await press('Go ahead');
    await waitFor(() => expect(sent('choose_field_job_billing')).toEqual([expect.objectContaining({ p_kind: 'price', p_value: '1234', p_reason: 'Agreed by phone' })]));
  });

  it('Try again after a lost answer sends exactly the same request, without a question', async () => {
    answers = [lose];
    render(<Page />);
    await strip();
    await press('Make 2 invoices');
    await press('Make 2 invoices');
    await press('Go ahead');
    await press('Try again');
    await waitFor(() => expect(sent('invoice_field_job')).toHaveLength(2));
    expect(question()).toBeNull();
    expect(sent('invoice_field_job')[1]).toEqual(sent('invoice_field_job')[0]);
  });

  it('nor when the owner was read only after the first try', async () => {
    let answer = (_: unknown) => {};
    read.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    answers = [lose];
    render(<Page />);
    await screen.findByRole('button', { name: 'Make 2 invoices' });
    await press('Make 2 invoices');
    await press('Make 2 invoices');
    await screen.findByRole('button', { name: 'Try again' });
    await act(async () => answer({ jobIds: ['J1'], names: ['Rep A'] }));
    await strip();
    await press('Try again');
    await waitFor(() => expect(sent('invoice_field_job')).toHaveLength(2));
    expect(question()).toBeNull();
    expect(sent('invoice_field_job')[1]).toEqual(sent('invoice_field_job')[0]);
  });

  it('Make invoices still waits for the tank check before anything is asked', async () => {
    const page = render(<Page checking />);
    await strip();
    const make = await screen.findByRole('button', { name: 'Make 2 invoices' });
    expect(make).toBeDisabled();
    fireEvent.click(make);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(question()).toBeNull();
    page.rerender(<Page />);
    expect(screen.getByRole('button', { name: 'Make 2 invoices' })).toBeEnabled();
  });
});

it.each([
  ["the rep's own job", async () => ({ jobIds: [], names: [] })],
  ['a job whose owner could not be read', async () => { throw new Error('timeout'); }],
])('makes them at once on %s', async (_what, answer) => {
  read.mockImplementation(answer);
  render(<Page />);
  await screen.findByRole('button', { name: 'Make 2 invoices' });
  await act(async () => {});
  await press('Make 2 invoices');
  await press('Make 2 invoices');
  await waitFor(() => expect(sent('invoice_field_job')).toHaveLength(1));
  expect(question()).toBeNull();
});
