// Billing inside the whole field work panel: what outlives a reload that fails, and a usage read that fails.
import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const answers: Record<string, () => unknown> = {};
const rows = () => { const result = Promise.resolve({ data: [], error: null }); return Object.assign(result, { eq: rows, in: rows, maybeSingle: async () => ({ data: { created_by: 'u1' }, error: null }) }); };
vi.mock('../../lib/db', () => ({
  supabase: {}, supabaseUntyped: { rpc: async (name: string) => answers[name](), from: () => ({ select: () => rows() }) },
  assertRpcResult: (data: unknown) => data, sanitizeError: () => 'Something went wrong.',
}));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'u1', role: 'admin' }, deniedPages: [] }) }));

import FieldWorkReview from './FieldWorkReview';
import type { FieldJobUsage } from './fieldJobUsageModel';
import { billedSet, billPreview, jobInvoices } from './fieldJobBilling.fixtures';

const ok = (data: unknown) => () => ({ data, error: null });
const failed = () => ({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } });
const onWritten = vi.fn();
const onRead = vi.fn();
const work = (status: string) => ok({ job_id: 'J1', status, ready_for_review: true, planned_acres: 40, applied_acres: 40, fields: [], passes: [], close_blockers: [] });
const show = () => render(
  <MemoryRouter><FieldWorkReview jobId="J1" actorId="u1" applicators={[]} vehicles={[]} isAdmin hasUnsavedEdits={false} chemicalsLoading={false} shownCustomerId="C1" onWritten={onWritten} onRead={onRead} /></MemoryRouter>,
);
/** A product far off plan, with no amount chosen and no price. */
const usage: FieldJobUsage = {
  job_id: 'J1', status: 'completed', invoiced: false, fields: [], tanks: [], flags: [], label_notes: [], label_over: [], label_unchecked: [], corrections: [],
  open_correction_id: null, ready_reasons: [],
  products: [{ product_id: 'P1', product_name: 'Weedout', customer_supplied: false, unit: 'gal', planned: 10, actual: 20, difference_percent: 100, flagged: true,
    flag_reason: 'off_plan', decision: null, billable: 20, has_price: false, zero_price_confirmed: false, state: 'u1' }],
};

beforeEach(() => {
  onWritten.mockReset(); onRead.mockReset();
  Object.assign(answers, { get_field_job_work: work('completed'), get_field_job_usage: failed, get_field_job_invoices: ok(jobInvoices()), preview_field_job_invoices: ok(billPreview()) });
});

describe('Billing in the field work panel', () => {
  it('shows although planned and actual product could not load', async () => {
    show();
    expect(await screen.findByText(/Planned and actual product could not load/)).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Make 2 invoices' })).toBeEnabled();
    expect(screen.getByText(/could not be checked whether another open job still uses one of these tanks/)).toBeInTheDocument();
  });

  it('shows without planned and actual product, and makes invoices only once the shared tank could be told', async () => {
    let land = () => {};
    const shared = { ...usage, flags: [{ code: 'SHARED_TANK_OPEN' }] };
    answers.get_field_job_usage = () => new Promise((resolve) => { land = () => resolve(ok(shared)()); });
    show();
    const make = await screen.findByRole('button', { name: 'Make 2 invoices' });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Change price: Weedout' })).toBeEnabled());
    expect(make).toBeDisabled();
    await waitFor(() => { land(); expect(make).toBeEnabled(); });
    expect(screen.getByText(/Shared tank still in use/)).toBeInTheDocument();
    // A later read is out: what usage decides waits for it, the rest does not.
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Change price: Weedout' })).toBeEnabled());
    expect(make).toBeDisabled();
    expect(screen.getAllByRole('button', { name: /^Choose the amount to bill/ })[0]).toBeDisabled();
    await waitFor(() => { land(); expect(make).toBeEnabled(); });
  });

  it('withdraws an open amount and an open price once the job turns out never to be billed here', async () => {
    const early = ok(jobInvoices({ blocked_by: 'BEFORE_START_DATE', start_date: '2026-12-15' }));
    answers.get_field_job_usage = ok(usage);
    let land = () => {};
    answers.get_field_job_invoices = () => new Promise((resolve) => { land = () => resolve(early()); });
    const first = show();
    fireEvent.click((await screen.findAllByRole('button', { name: /^Choose the amount to bill/ }))[0]);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await waitFor(() => { land(); expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); });
    first.unmount();

    answers.get_field_job_invoices = ok(jobInvoices());
    answers.choose_field_job_billing = () => {
      Object.assign(answers, { get_field_job_work: failed, get_field_job_invoices: early });
      return { data: null, error: { code: 'P0001', message: 'FIELD_BILLING_CHANGED: Something on this job changed. Review it again.' } };
    };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Change price: Weedout' }));
    fireEvent.click(screen.getByRole('button', { name: /Bill at/ }));
    fireEvent.click(await screen.findByRole('option', { name: /41\.37/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText(/Field work could not load/);
    answers.get_field_job_work = work('completed');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/before the field billing start date/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText('Something on this job changed. Review it again.')).toBeInTheDocument();
  });

  it('does not say that invoices can be made on a job that CRX does not bill', async () => {
    answers.get_field_job_invoices = ok(jobInvoices({ blocked_by: 'BEFORE_START_DATE', start_date: '2026-12-15' }));
    show();
    expect(await screen.findByText(/before the field billing start date/)).toBeInTheDocument();
    await waitFor(() => expect(document.getElementById('job-billing')).toHaveAttribute('aria-busy', 'false'));
    expect(screen.queryByText(/could not be checked whether/)).not.toBeInTheDocument();
  });

  it.each([
    ['before the start date', { get_field_job_invoices: ok(jobInvoices({ blocked_by: 'BEFORE_START_DATE', start_date: '2026-12-15' })) }],
    ['never sprayed', { preview_field_job_invoices: ok(billPreview({ ready: false, reasons: [{ code: 'ENDED_UNSPRAYED' }] })) }],
  ])('asks for no amount and no charge on a job CRX does not bill: %s', async (_, over) => {
    answers.get_field_job_usage = ok(usage);
    const first = show();
    expect((await screen.findAllByRole('button', { name: /^(Choose the amount|Confirm no charge)/ })).length).toBeGreaterThan(1);
    first.unmount();
    Object.assign(answers, over);
    show();
    await screen.findByText('Planned and actual product');
    await waitFor(() => expect(screen.queryByRole('button', { name: /^(Choose the amount|Confirm no charge)/ })).not.toBeInTheDocument());
  });

  it('Refresh tells the page what it read of a job that somebody else billed, not that it was billed here', async () => {
    show();
    await screen.findByRole('button', { name: 'Make 2 invoices' });
    expect(onRead).toHaveBeenLastCalledWith('J1', 'completed', undefined);
    Object.assign(answers, { get_field_job_work: work('invoiced'), get_field_job_invoices: ok(jobInvoices({ status: 'invoiced', set: billedSet() })) });
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(onRead).toHaveBeenLastCalledWith('J1', 'invoiced', undefined));
    expect(onWritten).not.toHaveBeenCalled();
  });

  it('reads that do not agree are read once more, and once more again after a Refresh by hand', async () => {
    const reads = vi.fn(work('completed'));
    Object.assign(answers, { get_field_job_work: reads, preview_field_job_invoices: ok(billPreview({ status: 'invoiced', reasons: [{ code: 'ALREADY_INVOICED' }] })) });
    show();
    expect(await screen.findByText('This job is already on an invoice.')).toBeInTheDocument();
    expect(reads).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(reads).toHaveBeenCalledTimes(4));
    await waitFor(() => expect(document.getElementById('job-billing')).toHaveAttribute('aria-busy', 'false'));
    expect(reads).toHaveBeenCalledTimes(4);
  });

  it('keeps a typed price through a refusal and a reload that fails', async () => {
    const price = billPreview({ ready: false, reasons: [{ code: 'PRICE_PICK_NEEDED', product_id: 'P1', product_name: 'Weedout', why: ['quote'] }] });
    answers.preview_field_job_invoices = ok(price);
    answers.choose_field_job_billing = () => {
      answers.get_field_job_work = failed;
      return { data: null, error: { code: 'P0001', message: 'FIELD_BILLING_CHANGED: Something on this job changed. Review it again.' } };
    };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Choose price: Weedout' }));
    fireEvent.click(screen.getByRole('button', { name: /Bill at/ }));
    fireEvent.click(await screen.findByRole('option', { name: /Type another/ }));
    fireEvent.change(screen.getByRole('textbox', { name: /^Price per/ }), { target: { value: '9.00' } });
    fireEvent.change(screen.getByRole('textbox', { name: /^Reason/ }), { target: { value: 'Agreed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText(/Field work could not load/);
    answers.get_field_job_work = work('completed');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByRole('textbox', { name: /^Price per/ })).toHaveValue('9.00');
    expect(dialog.getByRole('textbox', { name: /^Reason/ })).toHaveValue('Agreed');
    expect(dialog.getByRole('alert')).toHaveTextContent('Something on this job changed. Review it again.');
  });

  it('keeps a refusal and the typed reason through a reload that fails, and then tells the page what it read', async () => {
    answers.preview_field_job_invoices = ok(billPreview({ costs: [{ kind: 'product', product_id: 'P1', below_cost: true }] }));
    answers.invoice_field_job = () => {
      answers.get_field_job_work = failed;
      return { data: null, error: { code: 'P0001', message: 'FIELD_BILLING_INVOICED: This job is already invoiced.' } };
    };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Make 2 invoices' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox', { name: /Reason/ }), { target: { value: 'Old stock' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Make 2 invoices' }));
    expect(await screen.findByText(/Field work could not load/)).toBeInTheDocument();
    expect(await screen.findByText('This job is already invoiced.')).toBeInTheDocument();
    expect(screen.getByText('You typed: Old stock')).toBeInTheDocument();
    expect(onRead).toHaveBeenLastCalledWith('J1', 'completed', undefined);

    Object.assign(answers, { get_field_job_work: work('invoiced'), get_field_job_invoices: ok(jobInvoices({ status: 'invoiced', set: billedSet() })) });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/You can post them/)).toBeInTheDocument();
    expect(screen.getByText('You typed: Old stock')).toBeInTheDocument();
    await waitFor(() => expect(onRead).toHaveBeenLastCalledWith('J1', 'invoiced', undefined));
    expect(onWritten).not.toHaveBeenCalled();
  });

  it('puts the typed reason back in the box when the job can still be billed after that', async () => {
    answers.preview_field_job_invoices = ok(billPreview({ costs: [{ kind: 'product', product_id: 'P1', below_cost: true }] }));
    answers.invoice_field_job = () => {
      answers.get_field_job_work = failed;
      return { data: null, error: { code: 'P0001', message: 'FIELD_BILLING_CHANGED: Something on this job changed. Review it again.' } };
    };
    show();
    const open = async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Make 2 invoices' }));
      return within(await screen.findByRole('dialog'));
    };
    const first = await open();
    fireEvent.change(first.getByRole('textbox', { name: /Reason/ }), { target: { value: 'Old stock' } });
    fireEvent.click(first.getByRole('button', { name: 'Make 2 invoices' }));
    await screen.findByText(/Field work could not load/);
    answers.get_field_job_work = work('completed');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect((await open()).getByRole('textbox', { name: /Reason/ })).toHaveValue('Old stock');
  });
});
