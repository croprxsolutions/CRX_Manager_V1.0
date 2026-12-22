import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => ({
  rows: { data: [] as unknown, error: null as unknown },
  rpc: vi.fn(),
  toast: vi.fn(),
  auth: null as null | ((event: string, session: { user: { id: string } } | null) => void),
  unsubscribe: vi.fn(),
}));

vi.mock('../../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../../lib/db')>('../../lib/db');
  const query: Record<string, unknown> = { then: (resolve: (v: unknown) => unknown) => resolve(H.rows) };
  for (const name of ['select', 'eq', 'not', 'order']) query[name] = () => query;
  return { ...actual, supabaseUntyped: { from: () => query, rpc: (...args: unknown[]) => ({ abortSignal: (signal: AbortSignal) => H.rpc(...args, signal) }) },
    supabase: { auth: { onAuthStateChange: (cb: typeof H.auth) => { H.auth = cb; return { data: { subscription: { unsubscribe: H.unsubscribe } } }; } } } };
});
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));

import CancelSplitDraft from './CancelSplitDraft';
import { splitDraftState } from './splitDraftMembers';
import { closedSplitMessage } from './splitMembersRead';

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
const DONE = { data: { billing_set_id: 'set1', invoice_ids: ['a', 'b'], cancelled_count: 2, reason: 'Wrong field' }, error: null };
const says = (code: string) => ({ data: null, error: { code: 'P0001', message: `${code}: the server's own words. Nothing was cancelled.` } });
const LOST = { data: null, error: { message: 'TypeError: Failed to fetch', code: '' } };
const REFUSED = { data: null, error: { code: 'P0001', message: 'Rate limit exceeded. Please wait before retrying.' } };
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
    H.rpc.mockResolvedValue(DONE);
  });

  it('sends the split, the versions shown and the reason in one call, then reloads', async () => {
    await submit();
    expect(H.rpc.mock.calls.map((call) => call.slice(0, 2))).toEqual([['cancel_field_app_split_draft', {
      p_billing_set_id: 'set1', p_expected_versions: { a: 'v-a', b: 'v-b' }, p_reason: 'Wrong field', p_performed_by: 'admin1', p_idempotency_key: expect.any(String),
    }]]);
    expect(said()).toEqual(['success', 'Split draft cancelled (INV-b, INV-a).']);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  const ANSWERS = [
    ['SPLIT_CANCEL_POSTED', /^Split INV-b, INV-a was posted after you opened it\. Nothing was cancelled\.$/],
    ['SPLIT_CANCEL_NOTHING_LEFT', /^Split INV-b, INV-a has no open draft left: it was already cancelled, deleted or voided\.$/],
    ['INVOICE_CHANGED_SINCE_LOADED', /^Split INV-b, INV-a changed after you opened it\. Nothing was cancelled\. Check it, then cancel again\.$/],
  ] as const;
  it.each(ANSWERS)('%s closes the dialog, reloads, and the next try is a new request', async (code, message) => {
    H.rpc.mockResolvedValueOnce(says(code));
    await submit();
    expect(said()).toEqual(['error', expect.stringMatching(message)]);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    openWithReason();
    await again();
    expect(H.rpc.mock.calls[1][1].p_idempotency_key).not.toBe(H.rpc.mock.calls[0][1].p_idempotency_key);
  });

  it.each(ANSWERS)('after a lost reply, %s settles it', async (code, message) => {
    H.rpc.mockResolvedValueOnce(LOST).mockResolvedValueOnce(says(code));
    await submit();
    await again();
    expect(said()).toEqual(['error', expect.stringMatching(message)]);
    openWithReason();
    expect(dialog().queryByText(/don’t know yet/)).not.toBeInTheDocument();
  });

  it('says a refusal cancelled nothing, without the server code', async () => {
    H.rpc.mockResolvedValue({ data: null, error: { code: 'P0001', message: 'JOB_HAS_BATCHED_COMMISSIONS: invoice INV-a has pending commissions in an active payout batch' } });
    await submit();
    expect(said()).toEqual(['error', 'Split INV-b, INV-a was not cancelled. Invoice INV-a has pending commissions in an active payout batch.']);
    expect(reload).not.toHaveBeenCalled();
  });

  it('a retry after a lost reply is the same request, and says when the first reason was kept', async () => {
    H.rpc.mockResolvedValueOnce(LOST);
    await submit();
    expect(said()[1]).toMatch(/don’t know yet if INV-b, INV-a were cancelled/);
    fireEvent.change(dialog().getByLabelText(/Reason/), { target: { value: 'Another reason' } });
    await again();
    expect(said()).toEqual(['success', 'Split draft cancelled (INV-b, INV-a). The reason saved is the first one you entered: “Wrong field”.']);
    expect(H.rpc.mock.calls[1][1]).toEqual({ ...H.rpc.mock.calls[0][1], p_reason: 'Another reason' });
  });

  it('stops waiting for a stalled connection, says so, and the next press is the same request', async () => {
    const clock = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(clock.signal);
    H.rpc.mockImplementationOnce((_name, _args, signal: AbortSignal) => new Promise((resolve) => {
      signal.addEventListener('abort', () => resolve({ data: null, error: { message: 'TimeoutError: signal timed out', code: '' } }));
    }));
    show();
    openWithReason();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(H.rpc).toHaveBeenCalled());
    expect(timeout).toHaveBeenCalledWith(30_000);
    await act(async () => { clock.abort(); });
    timeout.mockRestore();
    expect(said()[1]).toMatch(/don’t know yet if INV-b, INV-a were cancelled/);
    await again();
    expect(said()[0]).toBe('success');
    expect(H.rpc.mock.calls[1][1]).toEqual(H.rpc.mock.calls[0][1]);
  });

  it.each([
    ['the server refuses the retry', REFUSED, /^Too many requests\. Please wait/],
    ['another reply is lost', LOST, /No answer came back/],
  ])('after a lost reply, never says nothing was cancelled when %s', async (_name, reply, message) => {
    H.rpc.mockResolvedValueOnce(LOST).mockResolvedValueOnce(reply);
    await submit();
    await again();
    expect(said()[1]).toMatch(message);
    expect(said()[1]).toMatch(/don’t know yet if INV-b, INV-a were cancelled/);
    expect(said()[1]).not.toMatch(/nothing was cancelled|not cancelled/i);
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
    await answer(DONE);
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
    ['a refusal', REFUSED, /^Split INV-b, INV-a was not cancelled.*Look on Field Invoices/, undefined],
    ['success', DONE, /^Split draft cancelled \(INV-b, INV-a\).*Look on Field Invoices/, undefined],
    ['a changed split', says('INVOICE_CHANGED_SINCE_LOADED'), /^Split INV-b, INV-a changed after you opened it.*Look on Field Invoices/, undefined],
  ])('after leaving the page, %s names the split and points at nothing on screen', async (_name, reply, message, options) => {
    const answer = hold();
    const view = show();
    openWithReason();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(H.rpc).toHaveBeenCalled());
    view.unmount();
    await answer(reply);
    expect(said()[1]).toMatch(message);
    expect(said()[1].replace('wait a moment and try again', '')).not.toMatch(/press|try again|below|this page/i);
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
    expect(dialog().getByRole('button', { name: 'Close' })).toBeDisabled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await answer(DONE);
    expect(H.rpc).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it.each([[true, 1], [false, 0]])('with a source job %s, the job warning is shown %i times', (hasJob, times) => {
    show(hasJob);
    openWithReason();
    expect(dialog().queryAllByText(/can never go on a split again/)).toHaveLength(times);
  });

});

describe('closedSplitMessage', () => {
  const gone = { deleted_at: '2026-12-22' };
  const ask = (rows: unknown, job = false) => {
    H.rows = { data: Array.isArray(rows) ? rows.map((row) => ({ ...row, job_id: job ? 'job1' : null })) : rows, error: null };
    return closedSplitMessage('set1');
  };

  it.each([['every invoice is open', [draft('a'), draft('b', { status: 'unposted' })]], ['none is found', []], ['it cannot be read', null]])('leaves the server message when %s', async (_name, rows) => {
    expect(await ask(rows)).toBeNull();
  });

  it.each([
    ['all deleted', [draft('a', gone), draft('b', gone)], false, /Cancelled: INV-a, INV-b\. To bill this work, reload this page and start a new split\.$/],
    ['all deleted, with a job', [draft('a', gone), draft('b', gone)], true, /Cancelled: INV-a, INV-b\. This job can’t go on a split again; bill it as a regular field invoice\.$/],
    ['one cancelled', [draft('a', { status: 'cancelled' }), draft('b')], false, /Cancelled: INV-a\. First ask an admin to cancel the rest \(INV-b\)\. To bill/],
    ['voided', [draft('a', { status: 'voided' }), draft('b', { status: 'voided', ...gone })], false, /Voided: INV-a, INV-b\. To bill/],
    ['posted', [draft('a', { status: 'posted' }), draft('b', { status: 'paid' })], true, /Posted: INV-a, INV-b\. Check it on Field Invoices before billing this work again\.$/],
  ])('says what closed it: %s', async (_name, rows, job, message) => {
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
    ['posted, voided, then deleted', [draft('a', { status: 'voided', deleted_at: '2026-12-22' })], 0, false, false, true],
    ['one voided and deleted, the rest unposted and cancelled', [draft('a', { status: 'voided', deleted_at: '2026-12-22' }), gone], 0, true, false, false],
    ['a posted split later voided', [draft('a', { status: 'voided' })], 0, false, false, false],
    ['no invoices', [], 0, false, false, false],
  ])('%s', (_name, members, cancellable, allCancelled, partlyCancelled, voidedThenDeleted) => {
    const state = splitDraftState(members);
    expect({ ...state, cancellable: state.cancellable.length }).toEqual({ cancellable, allCancelled, partlyCancelled, voidedThenDeleted });
  });
});
