/**
 * PrepayWorkspacePanel.saves.test.tsx: a prepay batch belongs to the customer it was saved for, and a batch whose reply was
 * lost is finished with the same key instead of being entered again (#4309, #4796).
 * Contract: docs/plans/2026-12-31-prepay-workspace-saves-CONTRACT.md. The real retry hook runs on fake-indexeddb.
 */
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect } from 'react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { buildInMemoryQuery } from '../../test-utils/inMemoryQuery';

type Row = Record<string, unknown>;
type Reply = { data: unknown; error: unknown };

const H = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, toast: vi.fn(), rpc: vi.fn(), user: 'user-1' }));

vi.mock('../../lib/db', async () => ({
  ...await vi.importActual<typeof import('../../lib/db')>('../../lib/db'),
  supabase: { from: (table: string) => buildInMemoryQuery(H.tables[table] ?? []), rpc: H.rpc },
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ role: 'admin', profile: { id: H.user, role: 'admin' } }) }));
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
  fireEvent.click(await screen.findByRole('button', { name: 'Apply' }));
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
  H.user = 'user-1';
  replies = [];
  H.tables = {
    customers: [{ id: 'c1', farm_name: 'Alpha Farm', is_active: true, prepay_balance_cents: 50000 }, { id: 'c2', farm_name: 'Beta Farm', is_active: true, prepay_balance_cents: 50000 }],
    invoices: [invoice('i1', 'c1', 'INV-1'), invoice('i2', 'c2', 'INV-2')],
    prepay_credits: [credit('k1', 'c1', 'Seed'), credit('k2', 'c2', 'Chemical')],
  };
  H.rpc.mockImplementation((name: string) => (name === 'batch_apply_prepayments'
    ? Promise.resolve(replies.shift() ?? SAVED) : Promise.resolve({ data: [], error: null })));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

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
  it.each(['at once', 'only when Save is pressed'])('clears lines staged here when the other tab saves and this one hears of it %s', async (heard) => {
    // The other tab's finished save, as this browser stores it.
    const other = open();
    await stage();
    save();
    await waitFor(() => expect(said()).toContain('Applied $10.00'));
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

describe('a save that never went through', () => {
  it('keeps the lines staged after a refusal, and the next save is new', async () => {
    replies.push(refused('Amount exceeds invoice balance ($5.00)'));
    open();
    await stage();
    save();
    await waitFor(() => expect(said()).toContain('Amount exceeds invoice balance'));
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
    fireEvent.click(await finish());
    await waitFor(() => expect(H.toast).toHaveBeenCalledWith('warning', expect.stringContaining('INV-1:')));
  });
});
