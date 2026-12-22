import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => ({
  rows: { data: [] as unknown, error: null as unknown },
  rpc: vi.fn(),
  toast: vi.fn(),
  log: vi.fn(),
  auth: null as null | ((event: string, session: { user: { id: string } } | null) => void),
  unsubscribe: vi.fn(),
}));

vi.mock('../../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../../lib/db')>('../../lib/db');
  const query: Record<string, unknown> = { then: (resolve: (v: unknown) => unknown) => resolve(H.rows) };
  for (const name of ['select', 'eq', 'not']) query[name] = () => query;
  return { ...actual, supabaseUntyped: { from: () => query, rpc: H.rpc },
    supabase: { auth: { onAuthStateChange: (cb: typeof H.auth) => { H.auth = cb; return { data: { subscription: { unsubscribe: H.unsubscribe } } }; } } } };
});
vi.mock('../../lib/activityLogger', () => ({ logActivity: H.log }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));

import CancelSplitDraft from './CancelSplitDraft';
import { splitDraftState } from './splitDraftMembers';
import { splitResaveProblem } from './splitMembersRead';

const draft = (id: string, extra: object = {}) => ({ id, customer_id: `cust-${id}`, invoice_number: `INV-${id}`, status: 'draft', deleted_at: null, invoice_post_version: `v-${id}`, ...extra });
const drafts = [draft('b'), draft('a')];
const reload = vi.fn();
const busyChange = vi.fn();

const show = (hasSourceJob = false) => render(
  <CancelSplitDraft setId="set1" actorId="admin1" drafts={drafts} hasSourceJob={hasSourceJob} disabled={false} onReload={reload} onBusyChange={busyChange} />,
);
const dialog = () => within(screen.getByRole('dialog'));
const confirmButton = () => dialog().getByRole('button', { name: 'Cancel draft' });
function openWithReason() {
  fireEvent.click(screen.getByRole('button', { name: 'Cancel draft' }));
  fireEvent.change(dialog().getByLabelText(/Reason/), { target: { value: ' Wrong field ' } });
}
async function submit() {
  const view = show();
  openWithReason();
  await again();
  return view;
}
async function again() {
  const button = confirmButton();
  await waitFor(() => expect(button).toBeEnabled());
  H.toast.mockClear();
  fireEvent.click(button);
  await waitFor(() => expect(H.toast).toHaveBeenCalled());
}
const said = () => H.toast.mock.calls.at(-1)!;
const LOST = { data: null, error: { message: 'TypeError: Failed to fetch', code: '' } };
const REFUSED = { data: null, error: { code: 'P0001', message: 'RATE_LIMITED: too many deletes, wait a minute' } };
/** A server answer the test gives when it chooses to. */
function hold() {
  let answer!: (v: unknown) => void;
  H.rpc.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
  return (v: unknown) => act(async () => { answer(v); });
}

describe('CancelSplitDraft', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    H.rows = { data: drafts, error: null };
    H.rpc.mockResolvedValue({ data: 2, error: null });
    H.log.mockResolvedValue(true);
  });

  it('sends every draft in one call, records the reason for each customer, and reloads', async () => {
    await submit();
    expect(H.rpc).toHaveBeenCalledTimes(1);
    expect(H.rpc).toHaveBeenCalledWith('delete_invoices', { p_invoice_ids: ['a', 'b'], p_performed_by: 'admin1', p_idempotency_key: expect.any(String) });
    // One entry per customer, naming only that customer's invoice.
    expect(H.log.mock.calls.map(([entry]) => entry)).toEqual(['b', 'a'].map((id) => expect.objectContaining({
      customerId: `cust-${id}`, entityId: id, description: `Split draft INV-${id} cancelled. Reason: Wrong field`,
    })));
    expect(said()).toEqual(['success', 'Split draft cancelled (INV-b, INV-a).']);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['one is posted', [draft('a', { status: 'posted' }), draft('b')], /was posted/],
    ['one has a new version', [draft('a', { invoice_post_version: 'v2' }), draft('b')], /changed after you opened it/],
    ['one has no version', [draft('a', { invoice_post_version: null }), draft('b')], /changed after you opened it/],
    ['one was added', [...drafts, draft('c')], /changed after you opened it/],
    ['one was removed', [draft('a', { deleted_at: '2026-12-22' }), draft('b')], /changed after you opened it/],
    ['all were removed', drafts.map((d) => ({ ...d, deleted_at: '2026-12-22' })), /already cancelled/],
  ])('sends nothing and reloads when %s', async (_name, rows, message) => {
    H.rows = { data: rows, error: null };
    await submit();
    expect(H.rpc).not.toHaveBeenCalled();
    expect(said()).toEqual(['error', expect.stringMatching(message)]);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it.each([{ data: null, error: null }, { data: null, error: { message: 'down' } }])('sends nothing when the check cannot be read', async (rows) => {
    H.rows = rows;
    await submit();
    expect(H.rpc).not.toHaveBeenCalled();
    expect(said()[1]).toMatch(/INV-b, INV-a was not cancelled. The split could not be checked. Try again/);
  });

  it('says a refusal cancelled nothing, without the server code', async () => {
    H.rpc.mockResolvedValue({ data: null, error: { code: 'P0001', message: 'JOB_HAS_BATCHED_COMMISSIONS: invoice INV-a has pending commissions in an active payout batch' } });
    await submit();
    expect(said()).toEqual(['error', 'Split INV-b, INV-a was not cancelled. invoice INV-a has pending commissions in an active payout batch.']);
    expect(H.log).not.toHaveBeenCalled();
  });

  it('a retry after a lost reply uses the same key even though the drafts are gone', async () => {
    H.rpc.mockResolvedValueOnce(LOST);
    await submit();
    expect(said()[1]).toMatch(/don’t know yet if INV-b, INV-a were cancelled/);
    H.rows = { data: drafts.map((d) => ({ ...d, deleted_at: '2026-12-22' })), error: null };
    await again();
    expect(said()[0]).toBe('success');
    expect(H.rpc.mock.calls[1]).toEqual(H.rpc.mock.calls[0]);
  });

  it.each([
    ['the check cannot be read', () => { H.rows = { data: null, error: { message: 'down' } }; }, /could not be checked/],
    ['the server refuses the retry', () => { H.rpc.mockResolvedValueOnce(REFUSED); }, /too many deletes/],
    ['another reply is lost', () => { H.rpc.mockResolvedValueOnce(LOST); }, /No answer came back/],
    ['it was posted since', () => { H.rows = { data: [draft('a', { status: 'posted' }), draft('b')], error: null }; }, /was posted/],
    ['it changed since', () => { H.rows = { data: [draft('a', { invoice_post_version: 'v2' }), draft('b')], error: null }; }, /changed after you opened it/],
  ])('after a lost reply, never says nothing was cancelled when %s', async (_name, arrange, message) => {
    H.rpc.mockResolvedValueOnce(LOST);
    await submit();
    arrange();
    await again();
    expect(said()[1]).toMatch(message);
    expect(said()[1]).toMatch(/don’t know yet if INV-b, INV-a were cancelled/);
    expect(said()[1]).not.toMatch(/nothing was cancelled|not cancelled/i);
  });

  it.each([
    ['one voided, one posted', { status: 'voided' }, { status: 'posted' }, /was posted after you opened it/],
    ['one deleted, one posted', { deleted_at: '2026-12-22' }, { status: 'posted' }, /was posted after you opened it/],
    ['both voided', { status: 'voided' }, { status: 'voided' }, /was posted and voided after you opened it/],
    ['one deleted, one voided', { deleted_at: '2026-12-22' }, { status: 'voided' }, /was posted and voided after you opened it/],
  ])('after a lost reply, sends nothing more when the invoices are now %s', async (_name, a, b, message) => {
    H.rpc.mockResolvedValueOnce(LOST);
    await submit();
    H.rows = { data: [draft('a', a), draft('b', b)], error: null };
    await again();
    expect(H.rpc).toHaveBeenCalledTimes(1);
    expect(said()[1]).toMatch(message);
    expect(said()[1]).toMatch(/don’t know yet/);
  });

  it('a payer added in the last moment is named instead of a plain success', async () => {
    H.rpc.mockImplementationOnce(() => {
      H.rows = { data: [...drafts.map((d) => ({ ...d, deleted_at: '2026-12-22' })), draft('c')], error: null };
      return Promise.resolve({ data: 2, error: null });
    });
    await submit();
    expect(said()).toEqual(['error', 'INV-b, INV-a cancelled, but this split still has INV-c. Check it below.']);
  });

  it.each([
    ['signed out', 'SIGNED_OUT', null, 0],
    ['someone else signed in', 'SIGNED_IN', { user: { id: 'other' } }, 0],
    ['the same admin refreshed', 'TOKEN_REFRESHED', { user: { id: 'admin1' } }, 1],
    ['the first notice came without a session', 'INITIAL_SESSION', null, 1],
  ])('a late answer after %s shows the right number of notices', async (_name, event, session, notices) => {
    const answer = hold();
    show();
    openWithReason();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(H.rpc).toHaveBeenCalled());
    act(() => H.auth!(event, session));
    await answer(LOST);
    await waitFor(() => expect(H.unsubscribe).toHaveBeenCalled());
    expect(H.toast).toHaveBeenCalledTimes(notices);
  });

  it('tells the page while a cancel is running, and when it leaves the screen', async () => {
    const answer = hold();
    const view = show();
    openWithReason();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(busyChange).toHaveBeenLastCalledWith(true));
    view.unmount();
    expect(busyChange).toHaveBeenLastCalledWith(false);
    await answer({ data: 2, error: null });
  });

  it('after a lost reply, one gone and the other edited: nothing more is sent', async () => {
    H.rpc.mockResolvedValueOnce(LOST);
    await submit();
    H.rows = { data: [draft('a', { deleted_at: '2026-12-22' }), draft('b', { invoice_post_version: 'v2' })], error: null };
    await again();
    expect(H.rpc).toHaveBeenCalledTimes(1);
    expect(said()[1]).toMatch(/changed after you opened it. No answer came back, so we don’t know yet/);
  });

  it.each([
    ['posted', [draft('a', { status: 'posted' }), draft('b')]],
    ['changed', [draft('a', { invoice_post_version: 'v2' }), draft('b')]],
  ])('pressing again and leaving before the check finds it %s keeps the note until dismissed', async (_name, rows) => {
    H.rpc.mockResolvedValueOnce(LOST);
    const view = await submit();
    H.rows = { data: rows, error: null };
    await waitFor(() => expect(confirmButton()).toBeEnabled());
    H.toast.mockClear();
    fireEvent.click(confirmButton());
    view.unmount();
    await waitFor(() => expect(H.toast).toHaveBeenCalled());
    expect(H.rpc).toHaveBeenCalledTimes(1);
    expect(said()).toEqual(['error', expect.stringMatching(/don’t know yet if INV-b, INV-a were cancelled.*Look on Field Invoices/), { sticky: true }]);
    expect(said()[1]).not.toMatch(/press|cancel again|below|this page/i);
  });

  it('keeps the lost-reply warning in the dialog, even after going back, until the server answers', async () => {
    H.rpc.mockResolvedValueOnce(LOST);
    await submit();
    const warning = /don’t know yet if INV-b, INV-a were cancelled.*Press Cancel draft again.*Or reload this page/;
    expect(dialog().getByText(warning)).toBeInTheDocument();
    H.rpc.mockResolvedValueOnce(REFUSED);
    await again();
    expect(dialog().getByText(warning)).toBeInTheDocument();
    fireEvent.click(dialog().getByRole('button', { name: 'Go back' }));
    openWithReason();
    expect(dialog().getByText(warning)).toBeInTheDocument();
    await again();
    expect(said()[0]).toBe('success');
    openWithReason();
    expect(dialog().queryByText(warning)).not.toBeInTheDocument();
  });

  it.each([
    ['a lost reply', LOST, /INV-b, INV-a were cancelled.*Look on Field Invoices/, { sticky: true }],
    ['a refusal', REFUSED, /^Split INV-b, INV-a was not cancelled/, undefined],
    ['success', { data: 2, error: null }, /^Split draft cancelled \(INV-b, INV-a\).*Look on Field Invoices/, undefined],
    ['a partial cancel', { data: 1, error: null }, /\(INV-b, INV-a\) could be cancelled/, undefined],
  ])('after leaving the page, %s names the split and points at nothing on screen', async (_name, reply, message, options) => {
    const answer = hold();
    const view = show();
    openWithReason();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(H.rpc).toHaveBeenCalled());
    view.unmount();
    await answer(reply);
    expect(said()[1]).toMatch(message);
    expect(said()[1]).not.toMatch(/press|try again|below|this page/i);
    expect(said()[2]).toEqual(options);
    expect(reload).not.toHaveBeenCalled();
  });

  it('a double click sends one request, and the dialog cannot be closed while it is out', async () => {
    const answer = hold();
    show();
    openWithReason();
    const button = confirmButton();
    act(() => { button.click(); button.click(); });
    await waitFor(() => expect(H.rpc).toHaveBeenCalled());
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(dialog().getByRole('button', { name: 'Close' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await answer({ data: 2, error: null });
    expect(H.rpc).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('a new attempt after an answer uses a new key', async () => {
    H.rpc.mockResolvedValueOnce({ data: 0, error: null });
    await submit();
    openWithReason();
    await again();
    const [first, second] = H.rpc.mock.calls.map(([, args]) => args.p_idempotency_key);
    expect(second).not.toBe(first);
  });

  it.each([[true, 1], [false, 0]])('with a source job %s, the job warning is shown %i times', (hasJob, times) => {
    show(hasJob);
    openWithReason();
    expect(dialog().queryAllByText(/can never go on a split again/)).toHaveLength(times);
  });

  it('names only the invoice whose reason was not saved', async () => {
    H.log.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await submit();
    expect(said()).toEqual(['error', 'Split draft cancelled (INV-b, INV-a), but your reason could not be saved for INV-a.']);
  });

  it.each([
    [0, /^This request cancelled nothing: INV-b, INV-a had already been/],
    [1, /^Only 1 of 2 invoices \(INV-b, INV-a\) could be cancelled, and your reason was not saved/],
  ])('server count %i is not reported as a success and puts no reason on a customer', async (count, message) => {
    H.rpc.mockResolvedValue({ data: count, error: null });
    await submit();
    expect(said()).toEqual(['error', expect.stringMatching(message)]);
    expect(H.log).not.toHaveBeenCalled();
  });
});

describe('splitResaveProblem', () => {
  const gone = { deleted_at: '2026-12-22' };
  const ask = (rows: unknown, job = false) => { H.rows = { data: rows, error: null }; return splitResaveProblem('set1', job, drafts); };

  it('lets a split of open drafts be saved again', async () => {
    expect(await ask([draft('a'), draft('b', { status: 'unposted' })])).toBeNull();
  });

  it.each([
    ['all deleted', [draft('a', gone), draft('b', gone)], false, /Cancelled: INV-a, INV-b\. To bill this work, reload this page and start a new split\.$/],
    ['all deleted, with a job', [draft('a', gone), draft('b', gone)], true, /Cancelled: INV-a, INV-b\. This job can’t go on a split again; bill it as a regular field invoice\.$/],
    ['one cancelled', [draft('a', { status: 'cancelled' }), draft('b')], false, /Cancelled: INV-a\. First ask an admin to cancel the rest \(INV-b\)\. To bill/],
    ['voided', [draft('a', { status: 'voided' }), draft('b', { status: 'voided', ...gone })], false, /Voided: INV-a, INV-b\. To bill/],
    ['posted', [draft('a', { status: 'posted' }), draft('b', { status: 'paid' })], true, /Posted: INV-a, INV-b\. Check it on Field Invoices before billing this work again\.$/],
    ['not found', [], false, /\(INV-b, INV-a\) could not be found\. Ask an admin/],
    ['no list', null, false, /\(INV-b, INV-a\) could not be checked\. Try again/],
  ])('refuses when %s', async (_name, rows, job, message) => {
    const problem = await ask(rows, job);
    expect(problem).toMatch(/^Nothing was saved, because/);
    expect(problem).toMatch(message);
  });
});

describe('splitDraftState', () => {
  const gone = draft('x', { deleted_at: '2026-12-22' });
  it.each([
    ['all drafts', drafts, 2, false, false, false],
    ['one posted', [draft('a'), draft('b', { status: 'posted' })], 0, false, false, false],
    ['posted and unposted again', [draft('a', { status: 'unposted' })], 1, false, false, false],
    ['some removed', [draft('a'), gone], 1, false, true, false],
    ['one voided from its own page', [draft('a'), draft('b', { status: 'cancelled' })], 1, false, true, false],
    ['all removed', [gone, draft('b', { status: 'cancelled' })], 0, true, false, false],
    ['one voided after posting', [draft('a'), draft('b', { status: 'voided' })], 1, false, true, false],
    ['posted, voided, then deleted', [draft('a', { status: 'voided', deleted_at: '2026-12-22' }), gone], 0, false, false, true],
    ['a posted split later voided', [draft('a', { status: 'voided' })], 0, false, false, false],
    ['no invoices', [], 0, false, false, false],
  ])('%s', (_name, members, cancellable, allCancelled, partlyCancelled, voidedThenDeleted) => {
    const state = splitDraftState(members);
    expect({ ...state, cancellable: state.cancellable.length }).toEqual({ cancellable, allCancelled, partlyCancelled, voidedThenDeleted });
  });
});
