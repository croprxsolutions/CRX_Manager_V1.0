import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FieldJobInvoicesView } from '../../types';

const rpc = vi.fn();
vi.mock('../../lib/db', () => ({
  supabase: {}, supabaseUntyped: { rpc: (...args: unknown[]) => rpc(...args) }, assertRpcResult: (data: unknown) => data, sanitizeError: (e: { message: string }) => e.message,
}));
const toast = vi.fn();
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'u1', role: 'admin' }, deniedPages: [] }) }));

import FieldJobBilledSet from './FieldJobBilledSet';
import { billedSet, jobInvoices } from './fieldJobBilling.fixtures';
import { billingProblem } from './fieldJobBillingModel';
import type { SendBilling } from './useFieldJobBilling';

const recheck = vi.fn(async () => {});
/** The job's status in the read after the write. */
let statusNow: string | null = 'completed';
const onWritten = vi.fn();
const send: SendBilling = async (_action, _sent, call) => { try { return { ...await call('key-1'), job_status_now: statusNow }; } catch (error) { return billingProblem(error); } };
const show = (view: Partial<FieldJobInvoicesView>, dirty = false, isAdmin = true) => render(
  <MemoryRouter><FieldJobBilledSet jobId="J1" view={jobInvoices({ status: 'invoiced', ...view })} names={(_, name) => name} hasUnsavedEdits={dirty}
    isAdmin={isAdmin} waiting={false} send={send} onWritten={onWritten} recheck={recheck} refusal={null} forget={vi.fn()} /></MemoryRouter>,
);
beforeEach(() => { statusNow = 'completed'; onWritten.mockReset(); rpc.mockReset(); toast.mockReset(); recheck.mockClear(); });

describe('a billed job', () => {
  it('lists its invoices with a link, status, whose name and total, and that posting one posts all', () => {
    const { container } = show({ set: billedSet() });
    const table = container.querySelector('table')!;
    expect(within(table).getByRole('link', { name: 'INV-1' })).toHaveAttribute('href', '/field-invoices/I1');
    expect(within(table).getAllByText('Olive Office')).toHaveLength(2);
    expect(screen.getByText('You can post them: open one, and posting it posts all 2.')).toBeInTheDocument();
    expect(screen.queryByText('Invoice edited')).not.toBeInTheDocument();
  });

  it('marks an edited invoice, and names a payer no longer billed', () => {
    const set = billedSet({ not_billed: [{ invoice_id: 'I2', customer_id: 'C2', name: 'Lake Farm', billed_cents: 10000, status: 'voided' }] });
    set.invoices[0].edited = true;
    show({ set });
    expect(screen.getAllByText('Invoice edited').length).toBeGreaterThan(0);
    expect(screen.getByText('Lake Farm is no longer billed $100.00: that invoice was voided.')).toBeInTheDocument();
  });

  it.each([['NOT_YOURS', /an admin posts them/], ['MEMBER_VOIDED', /Send them back and bill the job again/], ['PERIOD_CLOSED', /month of the invoice date is closed/],
    ['PAYER_INACTIVE', /no longer an active customer/], ['NOTHING_LIVE', /None of these invoices/]] as const)('says why it cannot be posted: %s', (post_blocked_by, words) => {
    show({ set: billedSet({ can_post: false, post_blocked_by }) });
    expect(screen.getByText(words)).toBeInTheDocument();
  });

  it.each([['POSTED', /unpost it first/], ['POSTED_MEMBER_VOIDED', /An admin voids the others too/], ['HAS_MONEY', /payment, prepay, credit or write-off/],
    ['COMMISSION_BATCHED', /payout that is still open/], ['OTHER_SET', /not one of these/], ['NOT_YOURS', /an admin posts them or sends them back/],
    ['NOTHING_LIVE', /left to post or send back/]] as const)('says why it cannot be sent back, with no button: %s', (send_back_blocked_by, words) => {
    show({ set: billedSet({ can_send_back: false, send_back_blocked_by }) });
    expect(screen.getByText(words)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send back' })).not.toBeInTheDocument();
  });

  it('says it once when the same thing stops posting and sending back', () => {
    show({ set: billedSet({ can_post: false, post_blocked_by: 'NOT_YOURS', can_send_back: false, send_back_blocked_by: 'NOT_YOURS' }) });
    expect(screen.getAllByText(/under someone else's name/)).toHaveLength(1);
  });

  it('sends the set back with a reason, after saying what will happen', async () => {
    rpc.mockResolvedValue({ data: { success: true }, error: null });
    show({ set: billedSet() });
    fireEvent.click(screen.getByRole('button', { name: 'Send back' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(/INV-1, INV-2 are cancelled.*No stock moves/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send back' }));
    expect(await within(dialog).findByText('Enter a reason.')).toBeInTheDocument();
    expect(rpc).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: ' Wrong acres ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send back' }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('return_field_job_invoices', {
      p_job_id: 'J1', p_invoice_group_id: 'G1', p_group_state: 'g1', p_reason: 'Wrong acres', p_idempotency_key: 'key-1' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('success', 'Sent back. The job can be fixed and billed again.'));
    expect(onWritten).toHaveBeenCalledWith('J1', 'completed');
  });

  it.each([['the job was billed again since', 'invoiced', 'info', 'These invoices were sent back, and the job has been billed again since.'],
    ['it is not known, because the read after it failed', null, 'success', 'Sent back.']])('a Send back says no more than is known: %s', async (_, now, kind, words) => {
    rpc.mockResolvedValue({ data: { success: true }, error: null });
    statusNow = now;
    show({ set: billedSet() });
    fireEvent.click(screen.getByRole('button', { name: 'Send back' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Wrong acres' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send back' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(kind, words));
  });

  it('keeps the dialog and the reason when no answer comes back, and rereads on closing', async () => {
    rpc.mockRejectedValue(new TypeError('Failed to fetch'));
    show({ set: billedSet() });
    fireEvent.click(screen.getByRole('button', { name: 'Send back' }));
    const dialog = await screen.findByRole('dialog');
    // The dialog takes the focus one frame after it opens, which would otherwise pull it off Try again.
    await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement));
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Wrong acres' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send back' }));
    expect(await within(dialog).findByText(/No answer came back/)).toBeInTheDocument();
    expect(within(dialog).getByRole('textbox')).toHaveValue('Wrong acres');
    expect(within(dialog).getByRole('textbox')).toBeDisabled();
    expect(within(dialog).queryByRole('button', { name: /^(Cancel|Send back)$/ })).not.toBeInTheDocument();
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Try again' })).toHaveFocus());
    fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(2));
    expect(rpc.mock.calls[1]).toEqual(rpc.mock.calls[0]);
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Try again' })).toBeEnabled());
    fireEvent.click(within(dialog).getByRole('button', { name: /close/i }));
    expect(recheck).toHaveBeenCalledTimes(1);
  });

  it('says only who billed it and when, to a rep who may not see the invoices, and why it was sent back', () => {
    show({ set: { hidden: true, billed_at: '2026-12-02T15:00:00Z', billed_by_name: 'Olive Office', can_post: false, can_send_back: false },
      earlier_sets: [{ invoice_group_id: null, billed_at: '2026-12-01T15:00:00Z', billed_by_name: 'Olive Office', hidden: true, total_cents: null, sent_back_at: '2026-12-01T18:00:00Z',
        sent_back_reason: 'Wrong acres', sent_back_by_name: 'Olive Office', not_billed: [], invoice_numbers: [] }] });
    expect(screen.getByText(/by Olive Office\. Only an admin, or the rep these invoices are under, can see them\.$/)).toBeInTheDocument();
    expect(screen.getByText(/^Sent back .* by Olive Office: Wrong acres$/)).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('$');
    expect(screen.queryByRole('button', { name: 'Send back' })).not.toBeInTheDocument();
  });

  it('tells an admin, before the set goes back, that the next bill writes its commissions in full', async () => {
    const { unmount } = show({ set: billedSet() });
    const says = async () => { fireEvent.click(screen.getByRole('button', { name: 'Send back' })); return screen.findByRole('dialog'); };
    expect(await says()).toHaveTextContent('Commissions already paid out stay paid, and the next bill writes new ones in full.');
    unmount();
    show({ set: billedSet() }, false, false);
    expect(await says()).not.toHaveTextContent('in full');
  });

  it('says a payer at $0 on one side had, or would get, no invoice, but only when everything could be compared', () => {
    const payer = (name: string, billed_cents: number, now_cents: number) => ({ customer_id: name, name, billed_cents, now_cents, difference_cents: now_cents - billed_cents, lines: [], fields: [] });
    const usage = { ...billedSet().usage, changed: true, payers: [payer('New Farm', 0, 5000), payer('Gone Farm', 8272, 0)] };
    const { unmount } = show({ set: billedSet({ usage }) });
    expect(screen.getByText('New Farm: got no invoice, would be billed $50.00 now')).toBeInTheDocument();
    expect(screen.getByText('Gone Farm: billed $82.72, would get no invoice now')).toBeInTheDocument();
    unmount();
    show({ set: billedSet({ usage: { ...usage, unknown: [{ product_id: 'P3', name: 'Wetter', customer_supplied: false, why: 'price' }] } }) });
    expect(screen.getByText('New Farm: what can be compared was $0.00, is $50.00 now (+$50.00)')).toBeInTheDocument();
    expect(screen.getByText('Gone Farm: what can be compared was $82.72, is $0.00 now (-$82.72)')).toBeInTheDocument();
    expect(screen.queryByText(/Farm.*billed/)).not.toBeInTheDocument();
  });

  it('shows what changed since billing for each payer, and names what cannot be compared', () => {
    show({ set: billedSet({ usage: {
      changed: true, first_spray_day_billed: '2026-12-01', first_spray_day_now: '2026-12-03',
      payers: [{ customer_id: 'C1', name: 'Hill Farm', billed_cents: 30000, now_cents: 26000, difference_cents: -4000,
        lines: [{ kind: 'product', product_id: 'P1', name: 'Weedout', customer_supplied: false, unit: 'gal', quantity_billed: 7.5, quantity_now: 6.5, amount_billed_cents: 30000, amount_now_cents: 26000 },
          { kind: 'product', product_id: 'P2', name: 'Own mix', customer_supplied: true, unit: 'gal', quantity_billed: 3, quantity_now: 2, amount_billed_cents: 0, amount_now_cents: 0 }],
        fields: [{ field_id: 'F1', field_name: 'North', product_acres_billed: 30, product_acres_now: 26, application_acres_billed: 30, application_acres_now: 26 }] }],
      needs_pick: [{ product_id: 'P4', name: 'Oil' }],
      unknown: [{ product_id: 'P3', name: 'Wetter', customer_supplied: false, why: 'unit' }],
    } }) });
    expect(screen.getByText('Usage changed since these were billed')).toBeInTheDocument();
    expect(screen.getByText('First sprayed Dec 1, 2026 when it was billed, Dec 3, 2026 now.')).toBeInTheDocument();
    expect(screen.getByText('Hill Farm: what can be compared was $300.00, is $260.00 now (-$40.00)')).toBeInTheDocument();
    expect(screen.getByText('Weedout: 7.5 gal → 6.5 gal, $300.00 → $260.00')).toBeInTheDocument();
    expect(screen.getByText("Own mix (customer's own): 3 gal → 2 gal")).toBeInTheDocument();
    expect(screen.getByText('North: 30 ac → 26 ac')).toBeInTheDocument();
    expect(screen.getByText('Wetter cannot be compared: its stock unit changed since it was billed.')).toBeInTheDocument();
    expect(screen.getByText(/field changes shown here may not be complete/)).toBeInTheDocument();
    expect(screen.getByText(/^Oil: more than 5% off plan now/)).toBeInTheDocument();
  });

  it('keeps earlier sets, with who sent them back and why', () => {
    show({ earlier_sets: [{ invoice_group_id: 'G0', billed_at: '2026-12-01T15:00:00Z', billed_by_name: 'Olive Office', hidden: false, total_cents: 40000,
      sent_back_at: '2026-12-01T16:00:00Z', sent_back_reason: 'Wrong acres', sent_back_by_name: 'Ann Admin', not_billed: [], invoice_numbers: ['INV-1', 'INV-2'] }] });
    expect(screen.getByText(/\$400\.00 on INV-1, INV-2/)).toBeInTheDocument();
    expect(screen.getByText(/by Ann Admin: Wrong acres/)).toBeInTheDocument();
  });
});
