import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FieldJobInvoicesView } from '../../types';

const rpc = vi.fn();
vi.mock('../../lib/db', () => ({
  supabase: {}, supabaseUntyped: { rpc: (...args: unknown[]) => rpc(...args) }, assertRpcResult: (data: unknown) => data, sanitizeError: (e: { message: string }) => e.message,
}));
const toast = vi.fn();
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast }) }));
const captureException = vi.hoisted(() => vi.fn());
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException } }));
let deniedPages: string[] = [];
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'u1', role: 'sales_rep' }, deniedPages }) }));

import FieldJobBilling from './FieldJobBilling';
import type { BillPreview } from './fieldJobBillingModel';
import { billedSet, billLine, billPreview, billPrice, jobInvoices } from './fieldJobBilling.fixtures';
import type { FieldJobUsage } from './fieldJobUsageModel';
import type { FieldJobWork } from './fieldWorkReviewModel';
import type { Refusal } from './useFieldJobBilling';

let view: FieldJobInvoicesView;
let preview: BillPreview;
/** Answers for the writes, in order; a thrown error is a lost reply. */
let writes: (() => unknown)[] = [];
let actor = 0;
const load = vi.fn();
const setNeverBilled = vi.fn();
const onWritten = vi.fn();
const usage = { job_id: 'J1', status: 'completed', flags: [], products: [], fields: [] } as unknown as FieldJobUsage;

function Host({ isAdmin, dirty, use, goTo = 0 }: { isAdmin: boolean; dirty: boolean; use: FieldJobUsage; goTo?: number }) {
  const [work, setWork] = useState({ job_id: 'J1', status: 'completed' } as FieldJobWork);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  load.mockImplementation(async () => { const fresh = { job_id: 'J1', status: view.status } as FieldJobWork; setWork(fresh); return fresh; });
  return <FieldJobBilling jobId="J1" actorId={`u${actor}`} work={work} usage={use} names={(_, name) => name} isAdmin={isAdmin} hasUnsavedEdits={dirty}
    busy={busy} setBusy={setBusy} load={load} refusal={refusal} setRefusal={setRefusal} setNeverBilled={setNeverBilled} onWritten={onWritten} usageWaiting={false} sendWork={vi.fn()} goTo={goTo} />;
}
const show = ({ isAdmin = true, dirty = false, use = usage } = {}) => render(<MemoryRouter><Host isAdmin={isAdmin} dirty={dirty} use={use} /></MemoryRouter>);
const sent = (name: string) => rpc.mock.calls.filter((call) => call[0] === name).map((call) => call[1] as Record<string, unknown>);
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const refuse = (message: string) => () => ({ data: null, error: { code: 'P0001', message } });
const lose = () => { throw new TypeError('Failed to fetch'); };
const made = (...statuses: string[]) => ({ data: { success: true, sent_back: false, invoices: statuses.map((status, i) => ({ invoice_number: `INV-${i + 1}`, status })) }, error: null });
const MADE = made('unposted', 'unposted');
const CHANGED = 'FIELD_BILLING_CHANGED: Something on this job changed. Review it again.';
async function choose(label: RegExp, option: RegExp) {
  press(label);
  fireEvent.click(await screen.findByRole('option', { name: option }));
}

beforeEach(() => {
  actor += 1; // Retry keys outlive a panel; a new person per test keeps them apart.
  view = jobInvoices(); preview = billPreview(); writes = [];
  rpc.mockReset(); toast.mockReset(); load.mockReset(); onWritten.mockReset(); captureException.mockReset(); deniedPages = [];
  rpc.mockImplementation(async (name: string) => {
    if (name === 'get_field_job_invoices') return { data: view, error: null };
    if (name === 'preview_field_job_invoices') return { data: preview, error: null };
    return writes.shift()!();
  });
});

describe('what a job would bill', () => {
  it('shows each payer with fields, acres and total, and whose name the invoices go under', async () => {
    show();
    const payers = (await screen.findByText('Each payer')).parentElement!;
    expect(within(payers).getByText('North 30 ac')).toBeInTheDocument();
    expect(within(payers).getAllByText('$300.00')).toHaveLength(2);
    expect(within(payers).getByText('All payers').parentElement).toHaveTextContent('$400.00');
    expect(screen.getByText("Made under Olive Office's name.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Make 2 invoices' })).toBeEnabled();
  });

  it('asks a question once when a product has it both as the customer\'s own and as ours', async () => {
    const twice = { code: 'AMOUNT_NOT_SETTLED' as const, product_id: 'P1', product_name: 'Weedout' };
    preview = billPreview({ ready: false, complete: false, reasons: [twice, twice] });
    show();
    expect(await screen.findAllByText(/^Weedout: its amount is unknown/)).toHaveLength(1);
  });

  it('shows each payer its own price, and no one price on the job line', async () => {
    const [hill, lake] = billPreview().payers;
    preview = billPreview({ total_cents: 38000, lines: [billLine({ unit_price_cents: null, amount_cents: 38000, price_source: null, one_price: false })],
      payers: [hill, { ...lake, total_cents: 8000, lines: [billLine({ quantity: 2.5, unit_price_cents: 3200, amount_cents: 8000 })] }] });
    show();
    const job = (await screen.findByText('What the job bills')).parentElement!;
    expect(within(job).getAllByText(/By payer/).length).toBeGreaterThan(0);
    expect(within(job).queryByText(/Not settled/)).not.toBeInTheDocument();
    expect(within(job).getAllByText("Each payer's own price, shown below.").length).toBeGreaterThan(0);
    const payers = screen.getByText('Each payer').parentElement!;
    expect(within(payers).getByText('7.5 gal · $40.00 per gal')).toBeInTheDocument();
    expect(within(payers).getByText('2.5 gal · $32.00 per gal')).toBeInTheDocument();
  });

  it('names the farms whose quotes give no one price, with Choose price', async () => {
    preview = billPreview({ ready: false, complete: false, lines: [billLine({ unit_price_cents: null, amount_cents: null, price_source: null, one_price: false })],
      reasons: [{ code: 'PRICE_PICK_NEEDED', product_id: 'P1', product_name: 'Weedout', why: ['payer_quotes'], payers: ['Lake Farm', 'Mill Farm'] }] });
    show();
    expect(await screen.findByText('Weedout: fix or resend the quote, or choose one price for everyone on the job, because the Firm quotes of Lake Farm and Mill Farm do not give one price.')).toBeInTheDocument();
    expect(screen.queryByText(/By payer/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Choose price: Weedout' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('Price for everyone on the job: Weedout');
    expect(screen.getByRole('button', { name: 'Make invoices' })).toBeDisabled();
  });

  it('does not speak of everyone in the price dialog when one farm pays', async () => {
    const [hill] = billPreview().payers;
    preview = billPreview({ ready: false, complete: false, payers: [hill], reasons: [{ code: 'PRICE_PICK_NEEDED', product_id: 'P1', product_name: 'Weedout', why: ['payer_quotes'], payers: ['Hill Farm'] }] });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Choose price: Weedout' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('Price: Weedout');
  });

  const spraying = (over = {}) => billLine({ kind: 'service', product_id: null, name: 'Ground', unit: 'ac', quantity: 40, billed_as: 'sprayed', ...over });
  const ground = { service_id: 'S1', name: 'Ground', billed: true, acres: 40, stored_rate_cents: 800, rate_cents: 800, source: 'spray_day' as const, pick: null, pick_lapsed: false };

  it('shows each payer its own spray rate, and says that a rate picked for the job is for everyone', async () => {
    const [hill, lake] = billPreview().payers;
    preview = billPreview({ service: ground, lines: [billLine(), spraying({ unit_price_cents: null, amount_cents: 33500, price_source: null, one_price: false })],
      payers: [{ ...hill, lines: [...hill.lines, spraying({ quantity: 30, unit_price_cents: 800, amount_cents: 24000 })] }, { ...lake, lines: [...lake.lines, spraying({ quantity: 10, unit_price_cents: 950, amount_cents: 9500 })] }] });
    show();
    expect((await screen.findAllByText("Each payer's own rate, or the standard one, shown below.")).length).toBeGreaterThan(0);
    const payers = screen.getByText('Each payer').parentElement!;
    expect(within(payers).getByText('30 ac · $8.00 per acre')).toBeInTheDocument();
    expect(within(payers).getByText('10 ac · $9.50 per acre')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Change rate: Ground' })[0]);
    expect(await screen.findByRole('dialog')).toHaveTextContent('Rate for everyone on the job: Ground');
    await choose(/Bill at/, /^\$8\.00 per acre: Rate on the first spray day$/);
  });

  it('names where the rate came from when one payer pays all the spraying at their own rate', async () => {
    const [hill, lake] = billPreview().payers; const alone = spraying({ unit_price_cents: 950, amount_cents: 38000, price_source: null, one_price: true });
    preview = billPreview({ service: ground, lines: [alone], payers: [{ ...hill, lines: [] }, { ...lake, lines: [alone] }] });
    show();
    expect((await screen.findAllByText("The payer's own or the standard rate")).length).toBeGreaterThan(0);
    expect(screen.queryByText('Rate on the first spray day')).not.toBeInTheDocument();
  });

  it('names a farm with no spray rate, with Set rate', async () => {
    preview = billPreview({ ready: false, complete: false, service: ground, lines: [spraying({ unit_price_cents: null, amount_cents: null, price_source: null, one_price: false })],
      reasons: [{ code: 'SERVICE_RATE_NEEDED', service_name: 'Ground', payers: ['Lake Farm'] }] });
    show();
    expect(await screen.findByText(/^Ground: no rate per acre for Lake Farm\. Set one rate for everyone on the job/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Set rate: Ground' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Make invoices' })).toBeDisabled();
  });

  it('lists every open question with its control, and holds Make invoices', async () => {
    preview = billPreview({ ready: false, complete: false, reasons: [
      { code: 'PRICE_PICK_NEEDED', product_id: 'P1', product_name: 'Weedout', why: ['quote'] },
      { code: 'COST_MISSING', product_id: 'P2', product_name: 'Wetter' },
      { code: 'FIELD_PAYER_MISSING', field_id: 'F9', field_name: 'Back forty' },
      { code: 'SERVICE_RATE_NEEDED', service_id: 'S1', service_name: 'Ground' },
    ] });
    show();
    expect(await screen.findByText('Weedout: choose one price for everyone on the job, because the customer was quoted a different price.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose price: Weedout' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open product' })).toHaveAttribute('href', '/products/P2');
    expect(screen.getByRole('link', { name: 'Open field' })).toHaveAttribute('href', '/fields/F9');
    expect(screen.getByRole('button', { name: 'Set rate: Ground' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Make invoices' })).toBeDisabled();
    // Nothing that is not settled looks like a figure.
    expect(screen.getAllByText('Not settled').length).toBeGreaterThan(0);
  });

  it.each([
    ['NO_START_DATE', /no start date yet/], ['BEFORE_START_DATE', /before the field billing start date/], ['BLEND_TICKET_BILLED', /would bill the work twice/],
  ] as const)('says why a ready job cannot be billed: %s', async (blocked_by, words) => {
    view = jobInvoices({ blocked_by, start_date: blocked_by === 'NO_START_DATE' ? null : '2026-12-15' });
    show();
    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Make invoices' })).toBeDisabled();
  });

  it('says a job sprayed before the start date is not billed here before any question, and asks none', async () => {
    const reasons = [{ code: 'PRICE_PICK_NEEDED', product_id: 'P1', product_name: 'Weedout', why: ['quote'] }];
    preview = billPreview({ ready: false, complete: false, first_spray_day: '2026-10-31', reasons });
    const { unmount } = show();
    expect(await screen.findByText(/first sprayed before the field billing start date/)).toBeInTheDocument();
    expect(screen.queryByText(/one price for everyone on the job, because/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Change price/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Make invoices' })).toBeDisabled();
    expect(setNeverBilled).toHaveBeenLastCalledWith(true);
    unmount();
    // Billed once in CRX: it keeps being billed here.
    view = jobInvoices({ earlier_sets: [{ invoice_group_id: 'G0', billed_at: '2026-12-01T15:00:00Z', billed_by_name: null, hidden: false, total_cents: 1, sent_back_at: null,
      sent_back_reason: null, sent_back_by_name: null, not_billed: [], invoice_numbers: ['INV-0'] }] });
    show();
    expect(await screen.findByText(/one price for everyone on the job, because/)).toBeInTheDocument();
    expect(screen.queryByText(/before the field billing start date/)).not.toBeInTheDocument();
  });

  it('a job billed between its two reads is read once more by itself', async () => {
    const before = view;
    preview = billPreview({ status: 'invoiced', reasons: [{ code: 'ALREADY_INVOICED' }] });
    rpc.mockImplementationOnce(async () => { view = jobInvoices({ status: 'invoiced', set: billedSet() }); return { data: before, error: null }; });
    show();
    expect(await screen.findByText(/You can post them/)).toBeInTheDocument();
    expect(screen.queryByText('This job is already on an invoice.')).not.toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('reads that never agree are shown after one more read, not read for ever', async () => {
    preview = billPreview({ status: 'invoiced', reasons: [{ code: 'ALREADY_INVOICED' }] });
    show();
    expect(await screen.findByText('This job is already on an invoice.')).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('never shows acres that somebody has as none', async () => {
    preview.payers[1].fields = [{ field_id: 'F2', field_name: 'South', acres: 0.0049 }];
    show();
    expect(await screen.findByText('South 0.0049 ac')).toBeInTheDocument();
  });

  it('links only to pages this person has', async () => {
    deniedPages = ['products', 'fields', 'field-invoices'];
    preview = billPreview({ ready: false, reasons: [{ code: 'COST_MISSING', product_id: 'P2', product_name: 'Wetter' }, { code: 'FIELD_PAYER_MISSING', field_id: 'F9', field_name: 'Back forty' }] });
    const { unmount } = show();
    expect(await screen.findByText(/^Wetter: its cost/)).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    unmount();
    view = jobInvoices({ status: 'invoiced', set: billedSet() });
    show();
    expect(await screen.findByText(/posted from the Field Invoices page, which is turned off for you/)).toBeInTheDocument();
    expect(screen.getAllByText('INV-1').length).toBeGreaterThan(0);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.queryByText(/You can post them/)).not.toBeInTheDocument();
  });

  it('works without the usage read, and does not use usage of another status', async () => {
    preview = billPreview({ ready: false, reasons: [{ code: 'DECISION_NEEDED', product_id: 'P1', product_name: 'Weedout' }] });
    show({ use: { ...usage, status: 'in_progress' } as FieldJobUsage });
    expect(await screen.findByText('Weedout: choose the amount to bill.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Choose amount: Weedout' })).not.toBeInTheDocument();
  });

  it('asks nothing about a job that was never sprayed, only says so', async () => {
    preview = billPreview({ ready: false, first_spray_day: null, lines: [], prices: [], reasons: [{ code: 'ENDED_UNSPRAYED' },
      { code: 'PRICE_PICK_NEEDED', product_id: 'P1', product_name: 'Weedout', why: ['quote'] }, { code: 'DECISION_NEEDED', product_id: 'P1', product_name: 'Weedout' }] });
    show();
    expect(await screen.findByText('Nothing was sprayed, so there is nothing to bill.')).toBeInTheDocument();
    expect(screen.queryByText(/choose the/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Choose/ })).not.toBeInTheDocument();
  });

  it('warns that a tank is shared with an open job, and does not block', async () => {
    show({ use: { ...usage, flags: [{ code: 'SHARED_TANK_OPEN' }] } as unknown as FieldJobUsage });
    expect(await screen.findByText(/Shared tank still in use/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Make 2 invoices' })).toBeEnabled();
  });

  it('holds Make invoices while the job page has unsaved edits', async () => {
    show({ dirty: true });
    expect(await screen.findByText(/changes on this job that are not saved\. Copy anything you typed, then reload/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Make 2 invoices' })).toBeDisabled();
  });

  it('asks a sales rep, and not an admin, to save a price nobody saved yet', async () => {
    preview = billPreview({ costs: undefined, lines: [billLine({ below_cost: null })] });
    writes = [() => ({ data: { success: true }, error: null })];
    const { unmount } = show({ isAdmin: false });
    expect(await screen.findByRole('button', { name: 'Make invoices' })).toBeDisabled();
    press('Save price: Weedout');
    await waitFor(() => expect(sent('choose_field_job_billing')).toEqual([expect.objectContaining({
      p_job_id: 'J1', p_state: 's1', p_kind: 'price', p_target_id: 'P1', p_value: '4000', p_reason: null, p_source: 'job' })]));
    unmount();
    show();
    expect(await screen.findByRole('button', { name: 'Make 2 invoices' })).toBeEnabled();
  });

  it('shows a differing split both ways in dollars, and sends the choice', async () => {
    const totals = (a: number, b: number) => [{ customer_id: 'C1', name: 'Hill Farm', total_cents: a }, { customer_id: 'C2', name: 'Lake Farm', total_cents: b }];
    preview = billPreview({ splits: [{ field_id: 'F1', field_name: 'North', using: 'field_setup', differs: true, can_use_job_split: true, pick: null, pick_lapsed: false,
      job_split: [{ customer_id: 'C1', name: 'Hill Farm', percent: 50 }, { customer_id: 'C2', name: 'Lake Farm', percent: 50 }],
      field_setup: [{ spray_day: '2026-12-01', customer_id: 'C1', name: 'Hill Farm', product_percent: 75, application_percent: 75 },
        { spray_day: '2026-12-01', customer_id: 'C2', name: 'Lake Farm', product_percent: 25, application_percent: 25 }],
      payer_totals: totals(30000, 10000), payer_totals_other: totals(20000, 20000) }] });
    writes = [() => ({ data: { success: true }, error: null })];
    show();
    expect(await screen.findByText('Hill Farm 75%, Lake Farm 25%')).toBeInTheDocument();
    expect(screen.getByText('Job total: Hill Farm $300.00, Lake Farm $100.00')).toBeInTheDocument();
    expect(screen.getByText('Job total: Hill Farm $200.00, Lake Farm $200.00')).toBeInTheDocument();
    press("Use the job's split on North");
    await waitFor(() => expect(sent('choose_field_job_billing')[0]).toMatchObject({ p_kind: 'split', p_target_id: 'F1', p_value: 'job_split' }));
  });

  it('shows what each farm would owe under the other split when only that one is settled', async () => {
    const share = { customer_id: 'C2', name: 'Lake Farm' };
    preview = billPreview({ ready: false, complete: false, splits: [{ field_id: 'F1', field_name: 'North', using: 'field_setup', differs: true, can_use_job_split: true, pick: null, pick_lapsed: false,
      job_split: [{ ...share, percent: 100 }], field_setup: [{ ...share, spray_day: '2026-12-01', product_percent: 100, application_percent: 100 }],
      payer_totals: [{ ...share, total_cents: 30000 }], payer_totals_other: [{ ...share, total_cents: 20000 }] }] });
    show();
    expect(await screen.findByText('Job total: Lake Farm $200.00')).toBeInTheDocument();
    expect(screen.queryByText('Job total: Lake Farm $300.00')).toBeNull();
  });

  it('a failed read says so, and tries again', async () => {
    rpc.mockImplementationOnce(async () => ({ data: null, error: { code: 'P0001', message: 'FIELD_WORK_SCOPE: You do not have access to this job.' } }));
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('Billing could not load. You do not have access to this job.');
    // The database's own refusal is no fault.
    expect(captureException).not.toHaveBeenCalled();
    press('Try again');
    expect(await screen.findByText('Each payer')).toBeInTheDocument();
  });

  it('a read that fails on something unforeseen shows no database text, and is reported once however often it is tried', async () => {
    rpc.mockImplementation(async () => ({ data: null, error: { code: '42P01', message: 'relation "secret_table" does not exist' } }));
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('This did not go through. Refresh the job and try again.');
    press('Try again');
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled());
    expect(captureException).toHaveBeenCalledTimes(1);
  });
});

describe('choosing a price', () => {
  beforeEach(() => { preview = billPreview({ prices: [billPrice()] }); });

  it('sends the listed price that was picked, and which listing it is', async () => {
    writes = [() => ({ data: { success: true }, error: null })];
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Change price: Weedout' }));
    await choose(/Bill at/, /Quote Q-1/);
    press('Save');
    await waitFor(() => expect(sent('choose_field_job_billing')[0]).toMatchObject({ p_value: '4137', p_source: 'Q1', p_reason: null }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('a typed price, and no charge, need a reason; a refusal keeps what was typed', async () => {
    writes = [refuse(CHANGED)];
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Change price: Weedout' }));
    await choose(/Bill at/, /Type another/);
    fireEvent.change(screen.getByRole('textbox', { name: /^Price per gal/ }), { target: { value: '38.755' } });
    press('Save');
    expect(await screen.findByText('Enter a reason.')).toBeInTheDocument();
    expect(sent('choose_field_job_billing')).toEqual([]);
    fireEvent.change(screen.getByRole('textbox', { name: /^Price per gal/ }), { target: { value: '38.75' } });
    fireEvent.change(screen.getByRole('textbox', { name: /^Reason/ }), { target: { value: ' Matched a price ' } });
    press('Save');
    expect(await screen.findByText('Something on this job changed. Review it again.')).toBeInTheDocument();
    expect(sent('choose_field_job_billing')[0]).toMatchObject({ p_value: '3875', p_source: null, p_reason: 'Matched a price' });
    expect(load).toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: /^Price per gal/ })).toHaveValue('38.75');
  });

  const noCharge = async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Change price: Weedout' }));
    expect(screen.getByText('Amount on this job: 2 gal')).toBeInTheDocument();
    await choose(/Bill at/, /No charge/);
    fireEvent.change(screen.getByRole('textbox', { name: /^Reason/ }), { target: { value: 'Sample' } });
    press('Save');
  };

  it('a no charge given for 2 gal is not sent for 4 before the change was looked at', async () => {
    preview = billPreview({ lines: [billLine({ quantity: 2 })] });
    writes = [() => { preview = billPreview({ state: 's2', lines: [billLine({ quantity: 4 })] }); return refuse(CHANGED)(); }, () => ({ data: { success: true }, error: null })];
    await noCharge();
    expect(await screen.findByText(/the amount went from 2 gal to 4 gal\. Check your answer/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    expect(sent('choose_field_job_billing')).toHaveLength(1);
    press('Continue');
    expect(screen.getByRole('textbox', { name: /^Reason/ })).toHaveValue('Sample');
    expect(screen.getByText('Amount on this job: 4 gal')).toBeInTheDocument();
    expect(sent('choose_field_job_billing')).toHaveLength(1);
    press('Save');
    await waitFor(() => expect(sent('choose_field_job_billing')[1]).toMatchObject({ p_state: 's2', p_value: '0', p_reason: 'Sample' }));
  });

  it('names an application that was swapped, and does not take the rate typed for the other', async () => {
    const service = (id: string, name: string) => ({ service_id: id, name, billed: true, acres: 40, stored_rate_cents: 875, rate_cents: 875, source: 'spray_day' as const, pick: null, pick_lapsed: false });
    const at = (state: string, id: string, name: string) => billPreview({ state, service: service(id, name),
      lines: [billLine({ kind: 'service', product_id: null, name, unit: null, quantity: 40, unit_price_cents: 875 })] });
    preview = at('s1', 'S1', 'Ground');
    writes = [() => { preview = at('s2', 'S2', 'Aerial'); return refuse(CHANGED)(); }];
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Change rate: Ground' }));
    await choose(/Bill at/, /Type another/);
    fireEvent.change(screen.getByRole('textbox', { name: /^Price per acre/ }), { target: { value: '9.00' } });
    fireEvent.change(screen.getByRole('textbox', { name: /^Reason/ }), { target: { value: 'Agreed' } });
    press('Save');
    expect(await screen.findByText(/it is Aerial now, not Ground/)).toBeInTheDocument();
    expect(screen.getByText('Something on this job changed. Review it again.')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /^Price per acre/ })).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /^Reason/ })).toHaveValue('');
  });

  it('a refusal and what was typed stay in sight when the reload finds the job billed', async () => {
    preview = billPreview({ lines: [billLine({ quantity: 2 })] });
    writes = [() => { view = jobInvoices({ status: 'invoiced', set: billedSet() }); return refuse('FIELD_BILLING_INVOICED: This job is already invoiced.')(); }];
    await noCharge();
    expect(await screen.findByText(/You can post them/)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('This job is already invoiced.You typed: $0.00, Sample');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('offers no other price where only $0 is ever taken, which the $0 with no source already shows', async () => {
    const free = (over: object) => billPreview({ lines: [billLine({ unit_price_cents: 0, amount_cents: 0, price_source: null })], prices: [billPrice({ price_cents: 0, source: null, options: [], ...over })] });
    preview = free({});
    const { unmount } = show();
    await screen.findByText('Each payer');
    expect(screen.queryByRole('button', { name: 'Change price: Weedout' })).not.toBeInTheDocument();
    unmount();
    // The office's own $0 can be changed.
    preview = free({ source: 'typed', pick: { id: 'K', reason: 'Sample', by: 'u', by_name: 'Olive', at: '2026-12-02T15:00:00Z' } });
    show();
    expect(await screen.findByRole('button', { name: 'Change price: Weedout' })).toBeInTheDocument();
  });
});

describe('Make invoices', () => {
  it('confirms with every payer and total, then makes them once', async () => {
    writes = [() => { view = jobInvoices({ status: 'invoiced' }); return MADE; }];
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Make 2 invoices' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Hill Farm').parentElement).toHaveTextContent('$300.00');
    expect(within(dialog).getByText('Total').parentElement).toHaveTextContent('$400.00');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Make 2 invoices' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('success', '2 invoices made.'));
    expect(sent('invoice_field_job')).toEqual([{ p_job_id: 'J1', p_state: 's1', p_below_cost_reason: null, p_idempotency_key: expect.any(String) }]);
    expect(onWritten).toHaveBeenCalledWith('J1', 'invoiced');
    expect(onWritten.mock.invocationCallOrder[0]).toBeLessThan(load.mock.invocationCallOrder[0]);
  });

  it('a lost reply keeps the dialog, and Try again sends the same key', async () => {
    writes = [lose, () => MADE];
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Make 2 invoices' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Make 2 invoices' }));
    expect(await within(dialog).findByText(/No answer came back/)).toBeInTheDocument();
    expect(load).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(sent('invoice_field_job')).toHaveLength(2));
    const [first, second] = sent('invoice_field_job');
    expect(second).toEqual(first);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('success', '2 invoices made.'));
  });

  it('names a payer who gets no invoice in the confirmation too', async () => {
    preview.payers[1] = { ...preview.payers[1], total_cents: 0, gets_invoice: false };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Make invoice' }));
    expect(within(await screen.findByRole('dialog')).getByText('Lake Farm').parentElement).toHaveTextContent('$0.00, no invoice');
  });

  it('a lost answer freezes the request: the reason is locked and nothing but the same request can be sent', async () => {
    preview = billPreview({ costs: [{ kind: 'product', product_id: 'P1', below_cost: true }] });
    writes = [lose, lose, () => { view = jobInvoices({ status: 'invoiced', set: billedSet() }); return MADE; }];
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Make 2 invoices' }));
    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.change(dialog.getByRole('textbox', { name: /Reason/ }), { target: { value: 'Old stock' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Make 2 invoices' }));
    fireEvent.click(await dialog.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(sent('invoice_field_job')).toHaveLength(2));
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Try again' })).toBeEnabled());
    expect(dialog.getByRole('textbox', { name: /Reason/ })).toBeDisabled();
    expect(dialog.queryByRole('button', { name: /^(Cancel|Make)/ })).not.toBeInTheDocument();
    fireEvent.click(dialog.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('success', '2 invoices made.'));
    const [first, second, third] = sent('invoice_field_job');
    expect([second, third]).toEqual([first, first]);
  });

  it('a retry that finds the invoices voided or deleted since says so, not that they were made', async () => {
    writes = [lose, () => made('voided', 'deleted')];
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Make 2 invoices' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Make 2 invoices' }));
    await within(dialog).findByText(/No answer came back/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('info', 'These were made earlier. Now: INV-1 voided, INV-2 deleted.'));
  });

  it('a Send back that is refused because the set was posted meanwhile keeps its words and the reason', async () => {
    view = jobInvoices({ status: 'invoiced', set: billedSet() });
    writes = [() => {
      view = jobInvoices({ status: 'invoiced', set: billedSet({ group_state: 'g2', can_send_back: false, send_back_blocked_by: 'POSTED' }) });
      return refuse('FIELD_BILLING_POSTED: These invoices are posted. Unpost them first.')();
    }];
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Send back' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox', { name: /Reason/ }), { target: { value: 'Wrong acres' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send back' }));
    expect(await screen.findByText(/open one and unpost it first/)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('These invoices are posted. Unpost them first.You typed: Wrong acres');
  });

  it('shows the refusal of a one-click choice, also after an amount was asked for that is no longer open', async () => {
    preview = billPreview({ costs: undefined, lines: [billLine({ below_cost: null })], reasons: [{ code: 'DECISION_NEEDED', product_id: 'P1', product_name: 'Weedout' }] });
    writes = [refuse(CHANGED)];
    show({ isAdmin: false });
    fireEvent.click(await screen.findByRole('button', { name: 'Choose amount: Weedout' }));
    press('Save price: Weedout');
    expect(await screen.findByRole('alert')).toHaveTextContent('Something on this job changed. Review it again.');
  });

  it('Cancel forgets the reason that was typed', async () => {
    preview = billPreview({ costs: [{ kind: 'product', product_id: 'P1', below_cost: true }] });
    show();
    const box = async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Make 2 invoices' }));
      return within(await screen.findByRole('dialog')).getByRole('textbox', { name: /Reason/ });
    };
    fireEvent.change(await box(), { target: { value: 'Old stock' } });
    press('Cancel');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await box()).toHaveValue('');
  });

  it('closing after a lost reply reads the job again', async () => {
    writes = [lose];
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Make 2 invoices' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Make 2 invoices' }));
    await within(dialog).findByText(/No answer came back/);
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: /close/i })); });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('asks a reason when a price is below cost, and shows it but asks again when the job changed', async () => {
    preview = billPreview({ costs: [{ kind: 'product', product_id: 'P1', below_cost: true }] });
    writes = [() => { preview = { ...preview, state: 's2' }; return refuse(CHANGED)(); }];
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Make 2 invoices' }));
    let dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Make 2 invoices' }));
    expect(await within(dialog).findByText('Enter a reason.')).toBeInTheDocument();
    fireEvent.change(within(dialog).getByRole('textbox', { name: /Reason/ }), { target: { value: 'Old stock' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Make 2 invoices' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Something on this job changed. Review it again.');
    expect(sent('invoice_field_job')[0]).toMatchObject({ p_below_cost_reason: 'Old stock' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Make 2 invoices' })).toBeEnabled());
    press('Make 2 invoices');
    dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('textbox', { name: /Reason/ })).toHaveValue('');
    expect(screen.getByText('You typed: Old stock')).toBeInTheDocument();
  });

  it('starts the below-cost reason from the no charge one, and keeps what is typed over it', async () => {
    preview = billPreview({ lines: [billLine({ unit_price_cents: 0, below_cost: true })],
      prices: [billPrice({ price_cents: 0, source: 'typed', pick: { id: 'K', reason: 'In the spray price', by: 'u', by_name: 'Olive', at: '2026-12-02T15:00:00Z' } })] });
    writes = [lose];
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Make 2 invoices' }));
    const dialog = await screen.findByRole('dialog');
    const box = within(dialog).getByRole('textbox', { name: /Reason/ });
    expect(box).toHaveValue('In the spray price');
    fireEvent.change(box, { target: { value: '' } });
    expect(box).toHaveValue('');
    fireEvent.change(box, { target: { value: 'Agreed with the grower' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Make 2 invoices' }));
    await waitFor(() => expect(sent('invoice_field_job')[0]).toMatchObject({ p_below_cost_reason: 'Agreed with the grower' }));
  });

  it('starts both reasons fresh when a job sent back is billed again', async () => {
    preview = billPreview({ lines: [billLine({ unit_price_cents: 0, below_cost: true })],
      prices: [billPrice({ price_cents: 0, source: 'typed', pick: { id: 'K', reason: 'In the spray price', by: 'u', by_name: 'Olive', at: '2026-12-02T15:00:00Z' } })] });
    const bill = () => { view = jobInvoices({ status: 'invoiced', set: billedSet() }); return MADE; };
    writes = [bill, () => { view = jobInvoices(); return { data: { success: true, invoices: [] }, error: null }; }, bill];
    show();
    const box = async (button: string) => {
      fireEvent.click(await screen.findByRole('button', { name: button }));
      const dialog = await screen.findByRole('dialog');
      const reason = within(dialog).getByRole('textbox', { name: /Reason/ });
      return { reason, go: () => fireEvent.click(within(dialog).getByRole('button', { name: button })) };
    };
    const first = await box('Make 2 invoices');
    fireEvent.change(first.reason, { target: { value: 'Agreed with the grower' } });
    first.go();
    const back = await box('Send back');
    fireEvent.change(back.reason, { target: { value: 'Tank amount was typed wrong' } });
    back.go();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const again = await box('Make 2 invoices');
    expect(again.reason).toHaveValue('In the spray price');
    again.go();
    expect((await box('Send back')).reason).toHaveValue('');
    expect(sent('invoice_field_job').map((call) => call.p_below_cost_reason)).toEqual(['Agreed with the grower', 'In the spray price']);
  });

  it('closes after a retry that finds the invoices made and sent back since, and forgets what was typed', async () => {
    preview = billPreview({ lines: [billLine({ unit_price_cents: 0, below_cost: true })],
      prices: [billPrice({ price_cents: 0, source: 'typed', pick: { id: 'K', reason: 'In the spray price', by: 'u', by_name: 'Olive', at: '2026-12-02T15:00:00Z' } })] });
    writes = [lose, () => ({ data: { success: true, sent_back: true, invoices: [{ invoice_number: 'INV-1', status: 'cancelled' }] }, error: null })];
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Make 2 invoices' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox', { name: /Reason/ }), { target: { value: 'Agreed with the grower' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Make 2 invoices' }));
    await within(dialog).findByText(/No answer came back/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('info', 'These invoices were made, and have been sent back since.'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Make 2 invoices' }));
    expect(within(await screen.findByRole('dialog')).getByRole('textbox', { name: /Reason/ })).toHaveValue('In the spray price');
  });

  it('comes into view for a Billing press made while it was still loading, and for the next press', async () => {
    const scroll = vi.fn();
    const before = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scroll;
    try {
      const at = (goTo: number) => <MemoryRouter><Host isAdmin dirty={false} use={usage} goTo={goTo} /></MemoryRouter>;
      const { rerender } = render(at(0));
      rerender(at(1));
      expect(scroll).not.toHaveBeenCalled();
      await screen.findByRole('button', { name: 'Make 2 invoices' });
      // The page scrolls in an effect, a moment after the button shows.
      await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
      rerender(at(2));
      expect(scroll).toHaveBeenCalledTimes(2);
    } finally { Element.prototype.scrollIntoView = before; }
  });

  it('shows an admin and a sales rep no cost figure', async () => {
    preview = billPreview({ costs: [{ kind: 'product', product_id: 'P1', below_cost: true, unit_cost_cents: 5123, cost_cents: 51230 } as never] });
    const { container } = show();
    await screen.findByText('Below cost');
    expect(container.textContent).not.toMatch(/51\.23|512\.30/);
  });
});
