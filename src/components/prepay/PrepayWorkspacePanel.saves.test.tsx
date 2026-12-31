/**
 * PrepayWorkspacePanel.saves.test.tsx: a prepay batch belongs to the customer it was saved for, and a batch whose reply was
 * lost is finished with the same key instead of being entered again (#4309, #4796).
 * Contract: docs/plans/2026-12-31-prepay-workspace-saves-CONTRACT.md. The real retry hook runs on fake-indexeddb.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect } from 'react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { buildInMemoryQuery } from '../../test-utils/inMemoryQuery';
import { stubBrowserLocks } from '../../test-utils/browserLocks';

type Row = Record<string, unknown>;
type Reply = { data: unknown; error: unknown };

const H = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, toast: vi.fn(), rpc: vi.fn(), user: 'user-1', session: 'user-1' as string | null,
  /** Holds back the read of the recorded prepay; it fails when this resolves to true. */
  readGate: null as Promise<boolean> | null }));

vi.mock('../../lib/db', async () => ({
  ...await vi.importActual<typeof import('../../lib/db')>('../../lib/db'),
  supabase: {
    from: (table: string) => {
      const query = buildInMemoryQuery(H.tables[table] ?? []);
      const gate = table === 'prepay_applications' ? H.readGate : null;
      if (gate) {
        const answer = query.then as (resolve: (value: unknown) => unknown) => unknown;
        query.then = (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
          gate.then((fails) => (fails ? { data: null, count: null, error: { message: 'connection reset' } } : new Promise((done) => { answer(done); }))).then(resolve, reject);
      }
      return query;
    },
    rpc: H.rpc,
  },
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ role: 'admin', profile: { id: H.user, role: 'admin' }, isSignedInAs: (id: string) => id === H.session }) }));
vi.mock('../ui/Toast', () => ({ useToast: () => ({ toast: H.toast }) }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../../lib/activityLogger', () => ({ logActivity: vi.fn(async () => true) }));

import PrepayWorkspacePanel from './PrepayWorkspacePanel';

const LOST = { data: null, error: { message: 'TypeError: Failed to fetch' } };
const SAVED = { data: { success: true, applied_count: 1, total_applied_cents: 1000 }, error: null };
const refused = (message: string, code = 'P0001') => ({ data: null, error: { code, message } });

const credit = (id: string, customer: string, label: string) => ({
  id, customer_id: customer, reference_number: `CHK-${id}`, bucket_label: label, original_amount_cents: 50000, balance_cents: 50000, created_at: '2026-10-01',
});
const invoice = (id: string, customer: string, number: string) => ({
  id, customer_id: customer, invoice_number: number, invoice_type: 'chemical_sale', status: 'posted', deleted_at: null, total_amount_cents: 20000,
  balance_cents: 20000, discount_earned_cents: 0, due_date: '2026-12-01', created_at: '2026-11-01',
});
const batches = () => H.rpc.mock.calls.filter(([name]) => name === 'batch_apply_prepayments').map(([, args]) => args as Row);
const said = () => H.toast.mock.calls.map(([, text]) => String(text)).join('\n');

let locks: ReturnType<typeof stubBrowserLocks>;
let replies: Array<Reply | Promise<Reply>>;
let go: ReturnType<typeof useNavigate>;
function Address() {
  const navigate = useNavigate();
  useEffect(() => { go = navigate; }, [navigate]);
  return null;
}
const open = (customer = 'c1') => render(
  <MemoryRouter initialEntries={[`/prepay${customer ? `?customer=${customer}` : ''}`]}><Address /><PrepayWorkspacePanel /></MemoryRouter>,
);
const visit = (customer: string) => act(async () => { await go(`/prepay?customer=${customer}`); });
async function stage(number = 'INV-1', amount = '10.00') {
  await screen.findByRole('button', { name: 'Apply' });
  // A save of the test before may still be ending.
  await waitFor(() => expect(screen.getByRole('button', { name: 'Apply' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
  fireEvent.change(await screen.findByLabelText(`Amount for ${number}`), { target: { value: amount } });
  fireEvent.click(screen.getByRole('button', { name: /Stage Allocations/ }));
}
const save = () => fireEvent.click(screen.getByRole('button', { name: /Save Allocations/ }));
const finish = () => screen.findByRole('button', { name: 'Finish this save' });
function held() {
  let answer!: (reply: Reply) => void;
  replies.push(new Promise<Reply>((resolve) => { answer = resolve; }));
  return (reply: Reply) => act(async () => { answer(reply); await new Promise((r) => setTimeout(r, 30)); });
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal('indexedDB', new IDBFactory());
  locks = stubBrowserLocks();
  H.user = 'user-1';
  H.readGate = null;
  H.session = 'user-1';
  replies = [];
  H.tables = {
    customers: [{ id: 'c1', farm_name: 'Alpha Farm', is_active: true, prepay_balance_cents: 50000 }, { id: 'c2', farm_name: 'Beta Farm', is_active: true, prepay_balance_cents: 50000 }],
    invoices: [invoice('i1', 'c1', 'INV-1'), invoice('i2', 'c2', 'INV-2')],
    prepay_credits: [credit('k1', 'c1', 'Seed'), credit('k2', 'c2', 'Chemical')],
    prepay_applications: [],
  };
  H.rpc.mockImplementation((name: string) => (name === 'batch_apply_prepayments'
    ? Promise.resolve(replies.shift() ?? SAVED) : Promise.resolve({ data: [], error: null })));
});
afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  // A save outlives its page: one still ending would reload the page of the next test.
  await vi.waitFor(async () => {
    expect(await locks.request('crx:prepay-batch-save', { ifAvailable: true }, async (lock) => lock !== null)).toBe(true);
  });
  vi.unstubAllGlobals();
});

describe('a save belongs to its customer', () => {
  it("customer A's late reply changes nothing on customer B's page", async () => {
    const answer = held();
    open();
    await stage();
    save();
    await waitFor(() => expect(batches()).toHaveLength(1));
    await visit('c2');
    expect(await screen.findByText('INV-2')).toBeInTheDocument();
    await answer(SAVED);
    expect(await screen.findByText('INV-2')).toBeInTheDocument();
    expect(screen.queryByText('INV-1')).not.toBeInTheDocument();
    expect(said()).toContain('Alpha Farm');
    await stage('INV-2');
    save();
    await waitFor(() => expect(batches()).toHaveLength(2));
    expect(batches()[1].p_allocations).toEqual([{ prepay_credit_id: 'k2', invoice_id: 'i2', amount_cents: 1000 }]);
  });

  it('locks the customer, Apply, Reset and Save while the save runs, also after the page is reopened', async () => {
    const answer = held();
    const first = open();
    await stage();
    save();
    await waitFor(() => expect(batches()).toHaveLength(1));
    for (const name of ['Apply', /Reset/, /Save Allocations/]) expect(screen.getByRole('button', { name })).toBeDisabled();
    expect(screen.getByLabelText('Customer')).toBeDisabled();
    first.unmount();
    open();
    expect(await screen.findByText(/still being saved/)).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Apply' })).toBeDisabled();
    expect(screen.getByLabelText('Customer')).toBeDisabled();
    await answer(SAVED);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Apply' })).toBeEnabled());
    expect(screen.queryByText(/still being saved/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Finish this save' })).not.toBeInTheDocument();
  });

  it.each([null, 'user-2'])('does not show its message to someone else (%s) after sign-out', async (session) => {
    const answer = held();
    const page = open();
    await stage();
    save();
    await waitFor(() => expect(batches()).toHaveLength(1));
    page.unmount();
    H.session = session;
    await answer(SAVED);
    expect(said()).not.toContain('Alpha Farm');
  });

  it('does not advise a reload as safe before the save is kept', async () => {
    open();
    await stage();
    let read!: (fails: boolean) => void;
    H.readGate = new Promise((done) => { read = done; });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    save();
    await act(async () => { await vi.advanceTimersByTimeAsync(16_000); });
    expect(screen.getByText(/Nothing has been sent yet/)).toBeInTheDocument();
    vi.useRealTimers();
    H.readGate = null;
    read(false);
    await waitFor(() => expect(said()).toContain('Applied $10.00'));
  });

  it('says how to get on when no answer comes', async () => {
    const answer = held();
    open();
    await stage();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    save();
    await waitFor(() => expect(batches()).toHaveLength(1));
    await act(async () => { await vi.advanceTimersByTimeAsync(16_000); });
    expect(screen.getByText(/reload the page/)).toBeInTheDocument();
    vi.useRealTimers();
    await answer(SAVED);
  });

  it('closes the Apply window when the address moves to another customer', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Apply' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await visit('c2');
    await screen.findByText('INV-2');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('a save whose reply was lost', () => {
  async function lose() {
    replies.push(LOST);
    const page = open();
    await stage();
    save();
    await finish();
    page.unmount();
  }

  it('is finished with the same key and lines after the page is reopened, and cannot be entered again meanwhile', async () => {
    await lose();
    open();
    const button = await finish();
    expect(screen.getByText(/INV-1/, { selector: 'li' })).toHaveTextContent('$10.00');
    expect(await screen.findByRole('button', { name: 'Apply' })).toBeDisabled();
    fireEvent.click(button);
    await waitFor(() => expect(batches()).toHaveLength(2));
    expect(batches()[1]).toEqual(batches()[0]);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Apply' })).toBeEnabled());
    expect(screen.queryByRole('button', { name: 'Finish this save' })).not.toBeInTheDocument();
    // New work gets its own key.
    await stage();
    save();
    await waitFor(() => expect(batches()).toHaveLength(3));
    expect(batches()[2].p_idempotency_key).not.toBe(batches()[0].p_idempotency_key);
  });

  const record = (id: string, extra: Row = {}) => ({ id, prepay_credit_id: 'k1', invoice_id: 'i1', applied_amount_cents: 1000, applied_by: 'user-1', ...extra });

  it('is not sent again when the database already holds it, whatever the clock says', async () => {
    H.tables.prepay_applications = [record('old')];
    await lose();
    H.tables.prepay_applications = [record('old'), record('new')];
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 2 * 60 * 60 * 1000 });
    open();
    fireEvent.click(await finish());
    await waitFor(() => expect(said()).toContain('Already recorded for Alpha Farm: $10.00 across 1 allocation(s)'));
    expect(batches()).toHaveLength(1);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Finish this save' })).not.toBeInTheDocument());
  });

  it.each([
    ['only what was there before', [record('old')]],
    ['the same amount by someone else', [record('old'), record('new', { applied_by: 'user-2' })]],
    ['another amount', [record('old'), record('new', { applied_amount_cents: 999 })]],
    ['another invoice', [record('old'), record('new', { invoice_id: 'i9' })]],
  ])('is sent again when the database holds %s', async (_what, rows) => {
    H.tables.prepay_applications = [record('old')];
    await lose();
    H.tables.prepay_applications = rows;
    open();
    fireEvent.click(await finish());
    await waitFor(() => expect(batches()).toHaveLength(2));
    expect(batches()[1]).toEqual(batches()[0]);
  });

  it.each(['c2', ''])('blocks prepay for another customer (%s) and leads back to its own', async (elsewhere) => {
    await lose();
    open(elsewhere);
    const back = await screen.findByRole('button', { name: 'Open Alpha Farm' });
    if (elsewhere) expect(await screen.findByRole('button', { name: 'Apply' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Finish this save' })).not.toBeInTheDocument();
    fireEvent.click(back);
    expect(await finish()).toBeEnabled();
  });

  it('is kept when the repeat is refused before the database looked for it, and when the reply is lost again', async () => {
    await lose();
    open();
    replies.push(refused('Admin access required', '42501'));
    fireEvent.click(await finish());
    await waitFor(() => expect(batches()).toHaveLength(2));
    await waitFor(async () => expect(await finish()).toBeEnabled());
    replies.push(LOST);
    fireEvent.click(await finish());
    await waitFor(() => expect(batches()).toHaveLength(3));
    await waitFor(async () => expect(await finish()).toBeEnabled());
    expect(new Set(batches().map((b) => b.p_idempotency_key)).size).toBe(1);
  });

  it('is dropped when the database looked, found nothing saved and refused the amount', async () => {
    await lose();
    open();
    replies.push(refused('Amount exceeds prepay balance ($5.00)'));
    fireEvent.click(await finish());
    await waitFor(() => expect(said()).toContain('Nothing was applied'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Apply' })).toBeEnabled());
    expect(screen.queryByRole('button', { name: /Save Allocations/ })).not.toBeInTheDocument();
  });

  it('does not claim that nothing was applied when the request was cleared earlier', async () => {
    await lose();
    open();
    replies.push(refused('IDEMPOTENCY_REQUEST_RETIRED: idempotency_key x belongs to a request that was cleared'));
    fireEvent.click(await finish());
    await waitFor(() => expect(said()).toContain('Check the invoices'));
    expect(said()).not.toContain('Nothing was applied');
  });

  it('is not sent after its window: the checked clear is offered instead', async () => {
    await lose();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 24 * 60 * 60 * 1000 });
    open();
    expect(await screen.findByRole('button', { name: /I checked the records/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Finish this save' })).not.toBeInTheDocument();
    expect(batches()).toHaveLength(1);
  });

  it('is not used for another signed-in person', async () => {
    await lose();
    H.user = 'user-2';
    open();
    expect(await screen.findByRole('button', { name: 'Apply' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Finish this save' })).not.toBeInTheDocument();
  });
});

describe('another tab', () => {
  it('never sends a save that another tab saw refused, after it was entered again there', async () => {
    // This tab loses a reply and is reloaded.
    replies.push(LOST);
    const before = open();
    await stage();
    save();
    await finish();
    before.unmount();
    const ours = Object.keys(sessionStorage).map((k) => [k, sessionStorage.getItem(k)!] as const);
    // The other tab: the repeat is refused, the work is entered again and saved, and a later save is refused.
    sessionStorage.clear();
    const other = open();
    replies.push(refused('Can only apply prepay to posted/overdue invoices (current status: draft)'), SAVED, refused('Amount exceeds invoice balance ($5.00)'));
    fireEvent.click(await finish());
    await waitFor(() => expect(said()).toContain('enter it again'));
    for (const count of [3, 4]) {
      await waitFor(() => expect(screen.getByRole('button', { name: 'Apply' })).toBeEnabled());
      await stage();
      save();
      await waitFor(() => expect(batches()).toHaveLength(count));
    }
    await waitFor(() => expect(said()).toContain('Amount exceeds invoice balance'));
    other.unmount();
    // Back in this tab.
    sessionStorage.clear();
    ours.forEach(([k, v]) => sessionStorage.setItem(k, v));
    open();
    const left = screen.queryByRole('button', { name: 'Finish this save' });
    if (left) fireEvent.click(left);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Apply' })).toBeEnabled());
    expect(batches()).toHaveLength(4);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Finish this save' })).not.toBeInTheDocument());
  });

  it('never sends a first save that was refused here while another tab kept a copy', async () => {
    const answer = held();
    const here = open();
    await stage();
    save();
    await waitFor(() => expect(batches()).toHaveLength(1));
    const copy = Object.keys(sessionStorage).map((k) => [k, sessionStorage.getItem(k)!] as const);
    await answer(refused('Amount exceeds invoice balance ($5.00)'));
    await waitFor(() => expect(said()).toContain('Nothing was applied for Alpha Farm'));
    here.unmount();
    localStorage.removeItem(Object.keys(localStorage).find((k) => k.startsWith('crx:uncertain-mutation:v4:'))!);
    vi.stubGlobal('indexedDB', new IDBFactory());
    copy.forEach(([k, v]) => sessionStorage.setItem(k, v));
    open();
    const left = screen.queryByRole('button', { name: 'Finish this save' });
    if (left) fireEvent.click(left);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Apply' })).toBeEnabled());
    expect(batches()).toHaveLength(1);
  });

  it('sends nothing while another tab is saving, and can save after it', async () => {
    let free!: () => void;
    const otherTab = locks.request('crx:prepay-batch-save', { ifAvailable: true }, () => new Promise<void>((done) => { free = done; }));
    open();
    await stage();
    save();
    await waitFor(() => expect(said()).toContain('another CRX tab is still saving'));
    expect(batches()).toHaveLength(0);
    free();
    await otherTab;
    save();
    await waitFor(() => expect(said()).toContain('Applied $10.00'));
    expect(batches()).toHaveLength(1);
  });

  it('keeps other tabs out from its check until its answer, and lets them in after a refusal', async () => {
    const tryLock = () => locks.request('crx:prepay-batch-save', { ifAvailable: true }, async (lock) => lock !== null);
    const answer = held();
    open();
    await stage();
    save();
    expect(await tryLock()).toBe(false);
    await waitFor(() => expect(batches()).toHaveLength(1));
    expect(await tryLock()).toBe(false);
    await answer(refused('Amount exceeds invoice balance ($5.00)'));
    await waitFor(() => expect(said()).toContain('Nothing was applied'));
    await waitFor(async () => expect(await tryLock()).toBe(true));
  });

  it.each(['at once', 'only when Save is pressed'])('clears lines staged here when the other tab saves and this one hears of it %s', async (heard) => {
    // The other tab's finished save, as this browser stores it.
    const other = open();
    await stage();
    save();
    await waitFor(() => expect(said()).toContain('Applied $10.00'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Apply' })).toBeEnabled());
    other.unmount();
    const key = Object.keys(localStorage).find((k) => k.startsWith('crx:uncertain-mutation:v4:'))!;
    const record = localStorage.getItem(key)!;
    expect(record).toContain('"status":"resolved"');
    localStorage.clear();
    vi.stubGlobal('indexedDB', new IDBFactory());

    open();
    await stage();
    localStorage.setItem(key, record);
    if (heard === 'at once') act(() => { window.dispatchEvent(new StorageEvent('storage', { key, storageArea: localStorage })); });
    else {
      save();
      await waitFor(() => expect(said()).toContain('Nothing was sent: another tab'));
    }
    await waitFor(() => expect(screen.queryByRole('button', { name: /Save Allocations/ })).not.toBeInTheDocument());
    expect(await screen.findByRole('button', { name: 'Apply' })).toBeEnabled();
    expect(batches()).toHaveLength(1);
  });
});

describe('the record this browser keeps', () => {
  const change = (edit: (intent: Row) => void) => {
    const key = Object.keys(localStorage).find((k) => k.startsWith('crx:uncertain-mutation:v4:'))!;
    const record = JSON.parse(localStorage.getItem(key)!);
    edit(record.intent);
    localStorage.setItem(key, JSON.stringify(record));
    sessionStorage.clear();
  };
  async function lose() {
    replies.push(LOST);
    const page = open();
    await stage();
    save();
    await finish();
    page.unmount();
  }

  it.each<[string, (intent: Row) => void]>([
    ['lines', (intent) => { delete intent.lines; }],
    ['a credit', (intent) => { (intent.lines as Row[])[0].prepay_credit_id = ''; }],
    ['a discount', (intent) => { intent.discounts = [null]; }],
  ])('is reported, not sent, when %s cannot be read', async (_what, damage) => {
    await lose();
    change(damage);
    open();
    expect(await screen.findByText(/cannot be read/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Finish this save' })).not.toBeInTheDocument();
  });

  it("never calls its customer 'this customer' on another customer's page", async () => {
    H.tables.customers = [];
    await lose();
    open('c2');
    expect(await screen.findByRole('button', { name: 'Open the customer on INV-1' })).toBeInTheDocument();
  });
});

// The messages that release a kept batch are the database's own words: a reworded one would keep it for a day.
it('the refusals that release a kept save are still what the database says', () => {
  const dir = 'supabase/migrations';
  const latest = (needle: string) => readFileSync(`${dir}/${readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().filter((f) => readFileSync(`${dir}/${f}`, 'utf8').includes(needle)).at(-1)}`, 'utf8');
  const single = latest('CREATE OR REPLACE FUNCTION public._apply_prepay_to_invoice_replay_impl_20261015');
  for (const text of ['CUSTOMER_MISMATCH', 'Invoice not found', 'Prepay credit not found', 'Can only apply prepay', 'Application amount must', 'Amount exceeds prepay balance', 'Amount exceeds invoice balance']) {
    expect(single).toContain(`RAISE EXCEPTION '${text}`);
  }
  expect(latest('CREATE OR REPLACE FUNCTION public._guard_idempotency_key_insert')).toContain("'IDEMPOTENCY_REQUEST_RETIRED:");
  expect(latest('CREATE OR REPLACE FUNCTION public.check_period_open')).toContain('falls in closed accounting period');
});

describe('a save that never went through', () => {
  it('keeps the lines staged after a refusal, and the next save is new', async () => {
    replies.push(refused('Amount exceeds invoice balance ($5.00)'));
    open();
    await stage();
    save();
    await waitFor(() => expect(said()).toContain('Nothing was applied for Alpha Farm'));
    await waitFor(() => expect(screen.getByRole('button', { name: /Save Allocations/ })).toBeEnabled());
    expect(screen.queryByRole('button', { name: 'Finish this save' })).not.toBeInTheDocument();
    save();
    await waitFor(() => expect(batches()).toHaveLength(2));
    expect(batches()[1].p_idempotency_key).not.toBe(batches()[0].p_idempotency_key);
  });

  it('sends nothing when the browser cannot keep the request', async () => {
    vi.stubGlobal('indexedDB', undefined);
    open();
    await stage();
    save();
    await waitFor(() => expect(said()).toContain('Nothing was sent'));
    expect(batches()).toHaveLength(0);
    await waitFor(() => expect(screen.getByRole('button', { name: /Save Allocations/ })).toBeEnabled());
  });

  it('warns about a missed early-pay discount after a repeat too', async () => {
    H.tables.invoices[0].discount_earned_cents = 500;
    const offer = { invoice_id: 'i1', offer_cents: 500, discount_date: '2099-01-01', taken_cents: 0, blocked: null };
    H.rpc.mockImplementation((name: string) => Promise.resolve(name === 'batch_apply_prepayments' ? replies.shift() ?? SAVED : { data: [offer], error: null }));
    replies.push(LOST);
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Apply' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Full' }));
    fireEvent.click(screen.getByRole('button', { name: /Stage Allocations/ }));
    save();
    const button = await finish();
    H.tables.invoices[0].balance_cents = 500;
    fireEvent.click(button);
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('warning', expect.stringContaining('INV-1, Alpha Farm:')));
  });

  it.each([[0, null], [300, 'INV-1, Alpha Farm: Early-pay discount not taken; $3.00 still owed']])('says no more than is still owed on an invoice paid down since (%s cents left)', async (left, warning) => {
    H.tables.invoices[0].discount_earned_cents = 500;
    const offer = { invoice_id: 'i1', offer_cents: 500, discount_date: '2099-01-01', taken_cents: 0, blocked: null };
    H.rpc.mockImplementation((name: string) => Promise.resolve(name === 'batch_apply_prepayments' ? replies.shift() ?? SAVED : { data: [offer], error: null }));
    replies.push(LOST);
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Apply' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Full' }));
    fireEvent.click(screen.getByRole('button', { name: /Stage Allocations/ }));
    save();
    const button = await finish();
    H.tables.invoices[0].balance_cents = left;
    fireEvent.click(button);
    await waitFor(() => expect(said()).toContain('Applied $10.00'));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    const warned = H.toast.mock.calls.filter(([, text]) => String(text).startsWith('INV-1')).map(([, text]) => text);
    expect(warned).toEqual(warning ? [warning] : []);
  });
});
