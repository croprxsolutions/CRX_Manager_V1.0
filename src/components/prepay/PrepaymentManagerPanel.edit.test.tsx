/**
 * PrepaymentManagerPanel.edit.test.tsx: editing a prepay credit never puts back a balance that was used since the form opened
 * (#4309). Contract: docs/plans/2026-12-31-prepay-credit-edit-CONTRACT.md. The fake database stores what it is sent, as
 * edit_prepay_credit does: nothing sent keeps the stored value, and a retry key answers once for one request.
 */
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { buildInMemoryQuery } from '../../test-utils/inMemoryQuery';

type Row = Record<string, unknown>;
type Reply = { data: unknown; error: unknown };

const H = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, readFails: false, readWaits: null as Promise<void> | null, hangs: '', toast: vi.fn(), rpc: vi.fn() }));

/** A request that never answers, until its time limit ends it as the real client does. */
const whenEnded = vi.hoisted(() => (signal: AbortSignal) => new Promise<{ data: null; error: { message: string; code: string } }>((resolve) => {
  signal.addEventListener('abort', () => resolve({ data: null, error: { message: 'TimeoutError: signal timed out', code: '' } }));
}));
vi.mock('../../lib/db', async () => ({
  ...await vi.importActual<typeof import('../../lib/db')>('../../lib/db'),
  supabase: {
    from: (table: string) => {
      // Copies, as a real read gives: a later change in the database is not on the screen.
      const query = buildInMemoryQuery(structuredClone(H.tables[table] ?? []));
      if (H.readFails && table === 'prepay_credits') query.maybeSingle = vi.fn(async () => ({ data: null, error: { message: 'connection reset' } }));
      const read = query.maybeSingle as () => Promise<unknown>;
      if (H.readWaits && table === 'prepay_credits') query.maybeSingle = vi.fn(async () => { await H.readWaits; return read(); });
      if (H.hangs === 'read' && table === 'prepay_credits') {
        query.abortSignal = vi.fn((signal: AbortSignal) => { query.maybeSingle = vi.fn(() => whenEnded(signal)); return query; });
      }
      return query;
    },
    rpc: (...args: unknown[]) => {
      const answer = H.rpc(...args) as Promise<unknown>;
      return Object.assign(answer, { abortSignal: (signal: AbortSignal) => (H.hangs === 'write' ? whenEnded(signal) : answer) });
    },
  },
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ role: 'admin', profile: { id: 'user-1', role: 'admin' } }) }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../../lib/activityLogger', () => ({ logActivity: vi.fn() }));

import PrepaymentManagerPanel from './PrepaymentManagerPanel';

const LOST: Reply = { data: null, error: { message: 'TypeError: Failed to fetch' } };
const credit = (id: string, customer: string, extra: Row = {}) => ({
  id, customer_id: customer, original_amount_cents: 50000, balance_cents: 50000, reference_number: `REF-${id}`, bucket_label: null, notes: 'old note',
  payment_method: 'manual', source_type: 'manual', source_reference: null, allocation_set_id: null, created_at: '2026-10-01', ...extra,
});
const stored = () => H.tables.prepay_credits[0];
const edits = () => H.rpc.mock.calls.filter(([name]) => name === 'edit_prepay_credit').map(([, args]) => args as Row);
const said = () => H.toast.mock.calls.map(([, text]) => String(text)).join('\n');
const receipts = new Map<unknown, string>();
const saveNow = (args: Row): Reply => {
  const { p_idempotency_key: key, ...intent } = args;
  const earlier = receipts.get(key);
  if (earlier === JSON.stringify(intent)) return { data: { success: true, idempotent: true }, error: null };
  if (earlier) return { data: null, error: { code: '22023', message: 'IDEMPOTENCY_INTENT_MISMATCH' } };
  receipts.set(key, JSON.stringify(intent));
  const row = H.tables.prepay_credits.find((r) => r.id === args.p_credit_id)!;
  if (args.p_new_balance_cents !== undefined) row.balance_cents = args.p_new_balance_cents;
  if (args.p_reference_number !== undefined) row.reference_number = args.p_reference_number;
  if (args.p_bucket_label !== undefined) row.bucket_label = args.p_bucket_label;
  if (args.p_notes !== undefined) row.notes = args.p_notes;
  return { data: { success: true }, error: null };
};

/** What happens to each edit in turn; after that every edit is saved. */
let next: Array<(args: Row) => Reply | Promise<Reply>>;
let go: ReturnType<typeof useNavigate>;
function Address() {
  const navigate = useNavigate();
  useEffect(() => { go = navigate; }, [navigate]);
  return null;
}
async function openEdit(farm = 'Alpha Farm') {
  render(<MemoryRouter><Address /><PrepaymentManagerPanel /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(farm) }));
  fireEvent.click(await screen.findByTitle('Edit credit'));
}
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = () => fireEvent.click(screen.getByRole('button', { name: /Save Changes/ }));
const ready = () => waitFor(() => expect(screen.getByRole('button', { name: /Save Changes/ })).toBeEnabled());
const savedButLost = (args: Row) => { saveNow(args); return LOST; };
/** Save, lose the reply, and wait until the form is free again. */
const loseReply = async (count = 1) => {
  save();
  await waitFor(() => expect(edits()).toHaveLength(count));
  await ready();
};
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

beforeEach(() => {
  vi.clearAllMocks();
  H.readFails = false;
  H.readWaits = null;
  H.hangs = '';
  receipts.clear();
  next = [];
  H.tables = {
    customers: [{ id: 'c1', farm_name: 'Alpha Farm', is_active: true, prepay_balance_cents: 50000 }, { id: 'c2', farm_name: 'Beta Farm', is_active: true, prepay_balance_cents: 50000 }],
    invoices: [],
    prepay_credits: [credit('k1', 'c1'), credit('k2', 'c2')],
  };
  H.rpc.mockImplementation(async (name: string, args: Row) => (name === 'edit_prepay_credit' ? (next.shift() ?? saveNow)(args) : { data: [], error: null }));
});
afterEach(cleanup);

describe('Edit Prepay Credit', () => {
  it('saving only a note leaves the balance, and a reference changed elsewhere, as they are now', async () => {
    await openEdit();
    stored().balance_cents = 20000; // prepay was applied while the form was open
    stored().reference_number = 'NEW-REF';
    type('Notes', 'call Friday');
    type('Balance ($)', '500');
    save();
    await closed();
    expect(stored()).toMatchObject({ balance_cents: 20000, reference_number: 'NEW-REF', notes: 'call Friday' });
    expect(edits()[0]).not.toHaveProperty('p_new_balance_cents');
  });

  it('stores a changed balance when nothing else happened', async () => {
    await openEdit();
    type('Balance ($)', '450');
    save();
    await closed();
    expect(stored().balance_cents).toBe(45000);
  });

  it('refuses a changed balance when the stored one moved, shows it and keeps the note typed', async () => {
    await openEdit();
    stored().balance_cents = 20000;
    type('Balance ($)', '450');
    type('Notes', 'call Friday');
    save();
    await waitFor(() => expect(said()).toContain('the balance is now $200.00, not $500.00'));
    expect(edits()).toHaveLength(0);
    expect(within(screen.getByRole('dialog')).getByText('$200.00')).toBeInTheDocument();
    expect(screen.getByLabelText('Balance ($)')).toHaveValue('200.00');
    expect(screen.getByLabelText('Notes')).toHaveValue('call Friday');
    // The amount the form opened with is a real change now.
    await waitFor(() => expect(screen.getByRole('button', { name: /Save Changes/ })).toBeEnabled());
    type('Balance ($)', '500');
    save();
    await closed();
    expect(edits()[0]).toMatchObject({ p_new_balance_cents: 50000, p_notes: 'call Friday' });
  });

  it('sends nothing when the stored balance cannot be read or the credit is gone', async () => {
    await openEdit();
    type('Balance ($)', '450');
    H.readFails = true;
    save();
    await waitFor(() => expect(said()).toContain('could not be read'));
    await waitFor(() => expect(screen.getByRole('button', { name: /Save Changes/ })).toBeEnabled());
    H.readFails = false;
    H.tables.prepay_credits = [];
    save();
    await waitFor(() => expect(said()).toContain('could not be found'));
    expect(edits()).toHaveLength(0);
  });

  it.each([['saved', savedButLost], ['never arrived', () => LOST]])('holds the form on a save whose reply was lost, and settles it once (%s)', async (_what, first) => {
    next = [first];
    await openEdit();
    type('Balance ($)', '450');
    type('Notes', 'call Friday');
    await loseReply();
    expect(screen.getByRole('status')).toHaveTextContent('it may or may not be saved');
    for (const label of ['Balance ($)', 'Reference #', 'Notes']) expect(screen.getByLabelText(label)).toBeDisabled();
    save();
    await closed();
    expect(edits()[1]).toEqual(edits()[0]);
    expect(stored()).toMatchObject({ balance_cents: 45000, notes: 'call Friday' });
  });

  it.each([['saved', savedButLost], ['never arrived', () => LOST]])('does not repeat a lost save once prepay was applied, and stores the same balance typed again (%s)', async (_what, first) => {
    next = [first];
    await openEdit();
    type('Balance ($)', '450');
    await loseReply();
    stored().balance_cents = 20000;
    stored().reference_number = 'NEW-REF';
    stored().notes = 'theirs';
    save();
    await waitFor(() => expect(said()).toContain('the balance is now $200.00, not $500.00. The earlier try may have been saved.'));
    expect(edits()).toHaveLength(1);
    expect(stored().balance_cents).toBe(20000);
    await ready();
    // Fields left alone follow what is stored now.
    expect(screen.getByLabelText('Reference #')).toHaveValue('NEW-REF');
    type('Balance ($)', '450');
    if (first === savedButLost) {
      // The earlier try took the retry key, so this one is not stored and the screen says so.
      save();
      await waitFor(() => expect(said()).toContain('had already gone through, so this one may not be stored'));
      expect(stored().balance_cents).toBe(20000);
      expect(said()).not.toContain('Updated prepay credit');
      await ready();
    }
    save();
    await closed();
    expect(stored()).toMatchObject({ balance_cents: 45000, reference_number: 'NEW-REF', notes: 'theirs' });
  });

  it('does not store a lost balance a second time when it moved back since', async () => {
    next = [savedButLost];
    await openEdit();
    type('Balance ($)', '450');
    await loseReply();
    stored().balance_cents = 50000; // an application was reversed
    save();
    await closed();
    expect(said()).toContain('saved by the earlier try');
    expect(stored().balance_cents).toBe(50000);
  });

  it('stays on the lost save when its repeat is refused, and frees the form when a first send is refused', async () => {
    const closedPeriod = () => ({ data: null, error: { code: 'P0001', message: 'Accounting period is closed' } });
    next = [closedPeriod, () => LOST, closedPeriod];
    await openEdit();
    type('Balance ($)', '450');
    await loseReply();
    expect(screen.getByLabelText('Balance ($)')).toBeEnabled();
    await loseReply(2);
    await loseReply(3);
    expect(screen.getByLabelText('Balance ($)')).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('it may or may not be saved');
  });

  it('holds the form on an answer that cannot be read', async () => {
    next = [() => ({ data: { success: 'false' }, error: null })];
    await openEdit();
    type('Notes', 'call Friday');
    await loseReply();
    expect(screen.getByLabelText('Notes')).toBeDisabled();
    save();
    await closed();
    expect(stored().notes).toBe('call Friday');
  });

  it('repeats safely when someone else stored the same balance', async () => {
    next = [() => LOST];
    await openEdit();
    type('Balance ($)', '0');
    await loseReply();
    stored().balance_cents = 0;
    save();
    await closed();
    expect(stored().balance_cents).toBe(0);
  });

  it('refuses a changed balance even when others brought the stored one to the same amount', async () => {
    await openEdit();
    type('Balance ($)', '400');
    type('Notes', 'call Friday');
    stored().balance_cents = 40000;
    save();
    await waitFor(() => expect(said()).toContain('the balance is now $400.00, not $500.00'));
    expect(edits()).toHaveLength(0);
  });

  it('plans again from what is stored when the retry key of a repeat is refused', async () => {
    next = [savedButLost, () => ({ data: null, error: { code: '22023', message: 'IDEMPOTENCY_INTENT_MISMATCH' } })];
    await openEdit();
    type('Balance ($)', '450');
    await loseReply();
    await loseReply(2);
    expect(said()).toContain('so this one was not stored');
    expect(screen.getByLabelText('Balance ($)')).toBeEnabled();
    save();
    await waitFor(() => expect(said()).toContain('the balance is now $450.00, not $500.00'));
    expect(edits()).toHaveLength(2);
  });

  it('does not repeat a lost save after a day', async () => {
    next = [savedButLost];
    await openEdit();
    type('Notes', 'call Friday');
    await loseReply();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 24 * 60 * 60 * 1000);
    save();
    await waitFor(() => expect(said()).toContain('too old to send again'));
    vi.restoreAllMocks();
    expect(edits()).toHaveLength(1);
  });

  it('sends nothing when the page is left while the balance is read', async () => {
    await openEdit();
    type('Balance ($)', '450');
    save();
    cleanup();
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(edits()).toHaveLength(0);
  });

  it('says a new edit was not stored when a lost save had gone through, and stores it on the next try', async () => {
    next = [savedButLost];
    await openEdit();
    type('Notes', 'A');
    await loseReply();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await closed();
    fireEvent.click(await screen.findByTitle('Edit credit'));
    type('Notes', 'B');
    save();
    await waitFor(() => expect(said()).toContain('had already gone through, so this one was not stored'));
    expect(stored().notes).toBe('A');
    await ready();
    expect(screen.getByLabelText('Notes')).toHaveValue('B');
    save();
    await closed();
    expect(stored().notes).toBe('B');
  });

  it.each(['opened again', 'kept open after the balance moved'])('a lost save that arrives late cannot replace a newer edit (form %s)', async (how) => {
    let late!: Row;
    next = [(args) => { late = args; return LOST; }];
    await openEdit();
    type('Balance ($)', '450');
    await loseReply();
    if (how === 'opened again') {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await closed();
      fireEvent.click(await screen.findByTitle('Edit credit'));
    } else {
      stored().balance_cents = 48000;
      save();
      await waitFor(() => expect(said()).toContain('the balance is now $480.00'));
      await ready();
    }
    type('Balance ($)', '460');
    save();
    await closed();
    expect(stored().balance_cents).toBe(46000);
    expect(saveNow(late).error).toMatchObject({ message: 'IDEMPOTENCY_INTENT_MISMATCH' });
    expect(stored().balance_cents).toBe(46000);
  });

  it('does not call a new edit saved when the answer may be to an earlier one, even after a second lost reply', async () => {
    next = [savedButLost, savedButLost];
    await openEdit();
    type('Balance ($)', '450');
    await loseReply();
    stored().balance_cents = 35000; // prepay was applied
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await closed();
    fireEvent.click(await screen.findByTitle('Edit credit'));
    await waitFor(() => expect(screen.getByLabelText('Balance ($)')).toHaveValue('350.00'));
    type('Balance ($)', '450');
    await loseReply(2);
    save();
    await waitFor(() => expect(said()).toContain('so this one may not be stored'));
    expect(said()).not.toContain('Updated prepay credit');
    expect(stored().balance_cents).toBe(35000);
    await ready();
    save();
    await closed();
    expect(stored().balance_cents).toBe(45000);
  });

  it('says an unanswered save may still go through when nothing was changed, and counts its day from the first send', async () => {
    next = [() => LOST, () => LOST];
    await openEdit();
    type('Notes', 'A');
    await loseReply();
    const reopen = async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await closed();
      fireEvent.click(await screen.findByTitle('Edit credit'));
    };
    await reopen();
    save();
    await waitFor(() => expect(said()).toContain('Nothing was changed. An earlier save of this credit got no answer and may still go through.'));
    await ready();
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start + 22 * 60 * 60 * 1000);
    type('Notes', 'A');
    await loseReply(2);
    clock.mockReturnValue(start + 25 * 60 * 60 * 1000);
    save();
    await waitFor(() => expect(said()).toContain('too old to send again'));
    expect(edits()).toHaveLength(2);
    // A new edit after that day has a new key.
    await ready();
    await reopen();
    type('Notes', 'B');
    save();
    await closed();
    clock.mockRestore();
    expect(edits()[2].p_idempotency_key).not.toBe(edits()[0].p_idempotency_key);
    expect(stored().notes).toBe('B');
  });

  it.each([['read', 'could not be read', 15_000], ['write', '', 30_000]])('a stuck %s ends at its time limit and frees the window', async (which, message, limitMs) => {
    const limit = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit.signal);
    await openEdit();
    type('Balance ($)', '450');
    H.hangs = which;
    save();
    if (which === 'write') await waitFor(() => expect(edits()).toHaveLength(1));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(timeout).toHaveBeenLastCalledWith(limitMs);
    await act(async () => { limit.abort(); });
    await ready();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
    expect(said()).toContain(message);
    if (which === 'write') expect(screen.getByRole('status')).toHaveTextContent('it may or may not be saved');
    timeout.mockRestore();
  });

  it('starts no save when another customer is opened while the balance is read', async () => {
    let answer!: () => void;
    H.readWaits = new Promise<void>((resolve) => { answer = resolve; });
    await openEdit();
    type('Balance ($)', '450');
    save();
    await act(async () => { await go('/?customer=c2'); });
    await act(async () => { answer(); await new Promise((r) => setTimeout(r, 50)); });
    expect(said()).toContain('another customer was opened');
    await ready();
    save(); // still the first customer's credit
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(edits()).toHaveLength(0);
  });

  it('sends nothing for a balance too large to show', async () => {
    stored().balance_cents = Number.MAX_SAFE_INTEGER + 1;
    await openEdit();
    type('Notes', 'call Friday');
    save();
    await waitFor(() => expect(said()).toContain('too large to edit here'));
    expect(edits()).toHaveLength(0);
  });

  it('says so when a field cannot be cleared, and when nothing was changed', async () => {
    await openEdit();
    save();
    await waitFor(() => expect(said()).toContain('Nothing was changed.'));
    await ready();
    type('Notes', '');
    save();
    await waitFor(() => expect(said()).toContain('The note was not cleared'));
    await ready();
    expect(edits()).toHaveLength(0);
    type('Reference #', 'NEW-REF');
    save();
    await closed();
    expect(edits()).toHaveLength(1);
    expect(stored()).toMatchObject({ reference_number: 'NEW-REF', notes: 'old note' });
  });

  it('is one save, locked while it runs, and its late reply does not replace another customer', async () => {
    let answer!: () => void;
    next = [(args) => new Promise<Reply>((resolve) => { answer = () => resolve(saveNow(args)); })];
    await openEdit();
    type('Notes', 'call Friday');
    act(() => { save(); save(); });
    await waitFor(() => expect(edits()).toHaveLength(1));
    for (const label of ['Balance ($)', 'Reference #', 'Notes']) expect(screen.getByLabelText(label)).toBeDisabled();
    expect(within(screen.getByRole('dialog')).getByRole('combobox')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await act(async () => { await go('/?customer=c2'); });
    fireEvent.click(await screen.findByRole('button', { name: /Beta Farm/, hidden: true }));
    expect(await screen.findByText('REF-k2')).toBeInTheDocument();
    await act(async () => { answer(); await new Promise((r) => setTimeout(r, 50)); });
    await closed();
    expect(edits()).toHaveLength(1);
    expect(screen.getByText('REF-k2')).toBeInTheDocument();
    expect(screen.queryByText('REF-k1')).not.toBeInTheDocument();
  });
});
