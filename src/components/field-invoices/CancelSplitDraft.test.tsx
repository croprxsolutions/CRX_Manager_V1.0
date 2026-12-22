import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => ({
  rows: { data: [] as unknown, error: null as unknown },
  rpc: vi.fn(),
  toast: vi.fn(),
  log: vi.fn(),
}));

vi.mock('../../lib/db', async () => {
  const actual = await vi.importActual<typeof import('../../lib/db')>('../../lib/db');
  const query: Record<string, unknown> = { then: (resolve: (v: unknown) => unknown) => resolve(H.rows) };
  for (const name of ['select', 'eq', 'not']) query[name] = () => query;
  return { ...actual, supabaseUntyped: { from: () => query, rpc: H.rpc } };
});
vi.mock('../../lib/activityLogger', () => ({ logActivity: H.log }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));

import CancelSplitDraft from './CancelSplitDraft';
import { splitDraftState } from './splitDraftMembers';

const draft = (id: string, extra: object = {}) => ({ id, invoice_number: `INV-${id}`, status: 'draft', deleted_at: null, invoice_post_version: `v-${id}`, ...extra });
const drafts = [draft('b'), draft('a')];
const reload = vi.fn();

async function submit() {
  render(<CancelSplitDraft setId="set1" actorId="admin1" drafts={drafts} hasSourceJob={false} disabled={false} onReload={reload} />);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel draft' }));
  fireEvent.change(within(screen.getByRole('dialog')).getByLabelText(/Reason/), { target: { value: ' Wrong field ' } });
  await again();
}
async function again() {
  const button = within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel draft' });
  await waitFor(() => expect(button).toBeEnabled());
  H.toast.mockClear();
  fireEvent.click(button);
  await waitFor(() => expect(H.toast).toHaveBeenCalled());
}
const said = () => H.toast.mock.calls.at(-1)!;

describe('CancelSplitDraft', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    H.rows = { data: drafts, error: null };
    H.rpc.mockResolvedValue({ data: 2, error: null });
    H.log.mockResolvedValue(true);
  });

  it('sends every draft in one call, records the reason, and reloads', async () => {
    await submit();
    expect(H.rpc).toHaveBeenCalledTimes(1);
    expect(H.rpc).toHaveBeenCalledWith('delete_invoices', { p_invoice_ids: ['a', 'b'], p_performed_by: 'admin1', p_idempotency_key: expect.any(String) });
    expect(H.log).toHaveBeenCalledWith(expect.objectContaining({ description: expect.stringContaining('Reason: Wrong field'), entityId: 'a' }));
    expect(said()).toEqual(['success', 'Split draft cancelled (2 invoices).']);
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
    expect(said()[1]).toMatch(/could not be checked, so nothing was cancelled/);
  });

  it('says a refusal cancelled nothing, without the server code', async () => {
    H.rpc.mockResolvedValue({ data: null, error: { code: 'P0001', message: 'JOB_HAS_BATCHED_COMMISSIONS: invoice INV-a has pending commissions in an active payout batch' } });
    await submit();
    expect(said()).toEqual(['error', 'Nothing was cancelled. invoice INV-a has pending commissions in an active payout batch']);
    expect(H.log).not.toHaveBeenCalled();
  });

  it('a retry after a lost reply uses the same key even though the drafts are gone', async () => {
    H.rpc.mockResolvedValueOnce({ data: null, error: { message: 'TypeError: Failed to fetch', code: '' } });
    await submit();
    expect(said()[1]).toMatch(/may have gone through/);
    H.rows = { data: drafts.map((d) => ({ ...d, deleted_at: '2026-12-22' })), error: null };
    await again();
    expect(said()[0]).toBe('success');
    expect(H.rpc.mock.calls[1]).toEqual(H.rpc.mock.calls[0]);
  });

  it.each([
    [0, true, /^Nothing was cancelled/],
    [1, true, /^Only 1 of 2 invoices could be cancelled/],
    [2, false, /your reason could not be saved/],
  ])('server count %i with reason saved %s is not reported as a clean success', async (count, logged, message) => {
    H.rpc.mockResolvedValue({ data: count, error: null });
    H.log.mockResolvedValue(logged);
    await submit();
    expect(said()).toEqual(['error', expect.stringMatching(message)]);
  });
});

describe('splitDraftState', () => {
  const gone = draft('x', { deleted_at: '2026-12-22' });
  it.each([
    ['all drafts', drafts, 2, false, false],
    ['one posted', [draft('a'), draft('b', { status: 'posted' })], 0, false, false],
    ['posted and unposted again', [draft('a', { status: 'unposted' })], 1, false, false],
    ['some removed', [draft('a'), gone], 1, false, true],
    ['one voided from its own page', [draft('a'), draft('b', { status: 'cancelled' })], 1, false, true],
    ['all removed', [gone, draft('b', { status: 'cancelled' })], 0, true, false],
    ['a posted split later voided', [draft('a', { status: 'voided' })], 0, false, false],
    ['no invoices', [], 0, false, false],
  ])('%s', (_name, members, cancellable, allCancelled, partlyCancelled) => {
    const state = splitDraftState(members);
    expect({ ...state, cancellable: state.cancellable.length }).toEqual({ cancellable, allCancelled, partlyCancelled });
  });
});
