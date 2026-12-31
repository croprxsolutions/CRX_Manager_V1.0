/**
 * The Apply Credit window belongs to the invoice on screen, and a credit whose reply was lost survives a reload
 * (contract docs/plans/2026-12-31-apply-credit-window-CONTRACT.md).
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Reply = { data: unknown; error: unknown };
const h = vi.hoisted(() => ({
  toast: vi.fn(),
  user: { id: 'user-1', role: 'admin' },
  creditBalance: -8000,
  // Each read of a customer's credit list waits here when a test holds it.
  holdCredits: null as null | ((customerId: string) => Promise<Reply> | null),
  apply: vi.fn(),
  invoiceReads: 0,
  invoiceBalance: 20000,
  invoiceStatus: 'posted',
  applied: [] as Array<Record<string, unknown>>,
  appliedError: null as unknown,
}));

function invoice(id: string) {
  return {
    id, invoice_number: id.toUpperCase(), status: h.invoiceStatus, invoice_type: 'chemical_sale', customer_id: `cust-${id}`,
    salesman_id: 'user-1', created_by: 'user-1', total_amount_cents: 20000, paid_amount_cents: 0, prepay_applied_cents: 0,
    credit_applied_cents: 0, balance_cents: h.invoiceBalance, invoice_date: '2026-03-15', due_date: '2026-03-01', created_at: '2026-03-15T00:00:00Z',
  };
}
function invoicesQuery() {
  const eq: Record<string, unknown> = {};
  const answer = (): Promise<Reply> => {
    if (eq.invoice_type === 'credit_memo') {
      const customer = String(eq.customer_id);
      const credits = { data: [{ id: `memo-${customer}`, invoice_number: `CM-${customer}`, balance_cents: h.creditBalance, salesman_id: 'user-1', created_by: 'user-1' }], error: null };
      return h.holdCredits?.(customer) ?? Promise.resolve(credits);
    }
    if (typeof eq.id === 'string') h.invoiceReads += 1;
    return Promise.resolve({ data: typeof eq.id === 'string' ? invoice(eq.id) : [], error: null });
  };
  const chain: Record<string, unknown> = new Proxy({}, {
    get: (_t, name) => {
      if (name === 'then') return (ok: never, no: never) => answer().then(ok, no);
      if (name === 'eq') return (column: string, value: unknown) => { eq[column] = value; return chain; };
      return () => chain;
    },
  });
  return chain;
}
function rowsQuery(rows: unknown[], error: unknown = null) {
  const chain: Record<string, unknown> = new Proxy({}, {
    get: (_t, name) => (name === 'then' ? (ok: never, no: never) => Promise.resolve({ data: error ? null : rows, error }).then(ok, no) : () => chain),
  });
  return chain;
}
const from = (table: string) => (table === 'invoices' || table === 'invoices_postable' ? invoicesQuery() : table === 'credit_memo_applications' ? rowsQuery(h.applied, h.appliedError) : rowsQuery([]));

vi.mock('../lib/db', async () => {
  const { sanitizeError } = await import('../lib/errorSanitizer');
  const rpc = (name: string, args: unknown) => (name === 'apply_credit_memo_to_invoice' ? h.apply(args) : Promise.resolve({ data: null, error: null }));
  return {
    supabase: { from: (t: string) => from(t), rpc, auth: { getSession: async () => ({ data: { session: { user: { id: h.user.id } } } }) } },
    supabaseUntyped: { from: (t: string) => from(t), rpc },
    checkMutationResult: vi.fn(), assertRpcResult: (d: unknown) => d, sanitizeError,
    describePostInvoiceBlock: () => null, hasRpcCode: () => false, rpcAuthErrorMessage: () => null,
    RpcErrorCodes: new Proxy({}, { get: (_t, name) => name }),
  };
});
vi.mock('../lib/costFields', async (original) => ({
  ...(await original<typeof import('../lib/costFields')>()),
  withAdminCost: async (_t: string, row: unknown) => row,
  withAdminCosts: async (_t: string, rows: readonly unknown[]) => [...rows],
  withAdminNestedCosts: async (_t: string, rows: readonly unknown[]) => [...rows],
}));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: h.user.id, role: h.user.role, full_name: 'Test' }, role: h.user.role, isSignedInAs: () => true }),
}));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: h.toast }) }));
vi.mock('../hooks/useUnsavedChanges', () => ({ useUnsavedChanges: () => ({ state: 'unblocked', reset: vi.fn(), proceed: vi.fn() }) }));

import '../test-utils/paymentLocks';
import { BelowCostApprovalProvider } from '../contexts/BelowCostApprovalContext';
import InvoiceDetail from './InvoiceDetail';

const TITLE = 'Apply a credit memo?';
const LOST: Reply = { data: null, error: { code: 'ETIMEDOUT', message: 'network response lost after commit' } };
const APPLIED: Reply = { data: 'application-1', error: null };
const REFUSED: Reply = { data: null, error: { code: 'P0001', message: 'INSUFFICIENT_ROLE: only active admins and sales reps can apply credit memos' } };

const savedCredit = (reversedAt: string | null) => ({
  id: 'app-1', credit_memo_id: 'memo-cust-inv-a', amount_cents: 5000, applied_by: 'user-1', applied_at: '2026-12-31T00:00:00Z',
  reversed_at: reversedAt, memo: { invoice_number: 'CM-0001' },
});

function openPage(id: string) {
  render(
    <MemoryRouter initialEntries={[`/invoices/${id}`]}>
      <BelowCostApprovalProvider>
        <Link to="/invoices/inv-a">go A</Link><Link to="/invoices/inv-b">go B</Link>
        <Routes><Route path="/invoices/:id" element={<InvoiceDetail />} /></Routes>
      </BelowCostApprovalProvider>
    </MemoryRouter>,
  );
}
const shown = (id: string) => screen.findAllByText(id.toUpperCase());
async function goTo(id: 'inv-a' | 'inv-b') {
  fireEvent.click(screen.getByText(`go ${id.slice(-1).toUpperCase()}`));
  await shown(id);
}
async function clickApplyCredit() {
  if (h.user.role === 'admin') {
    fireEvent.click(await screen.findByRole('button', { name: 'More actions' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Apply credit…' }));
  } else fireEvent.click(await screen.findByRole('button', { name: 'Apply credit…' }));
}
const dialog = () => screen.findByRole('dialog', { name: TITLE });
const amount = () => screen.getByLabelText('Amount to apply ($)');
const send = async () => fireEvent.click(within(await dialog()).getByRole('button', { name: 'Apply Credit' }));
const sent = (n: number) => h.apply.mock.calls[n][0] as Record<string, unknown>;
const reload = async (id: string) => { cleanup(); openPage(id); await shown(id); };
/** A credit of $50.00 on invoice A whose reply is lost. */
async function loseReply() {
  h.apply.mockResolvedValueOnce(LOST);
  openPage('inv-a');
  await shown('inv-a');
  await clickApplyCredit();
  await dialog();
  fireEvent.change(amount(), { target: { value: '50.00' } });
  await send();
  await waitFor(() => expect(h.toast).toHaveBeenCalledWith('error', 'network response lost after commit'));
}

/** A minute later: an earlier send has ended by now. */
const waitAMinute = () => {
  const now = performance.now.bind(performance);
  vi.spyOn(performance, 'now').mockImplementation(() => now() + 60_000);
};

describe('InvoiceDetail: Apply Credit', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    h.toast.mockReset();
    h.apply.mockReset().mockResolvedValue(APPLIED);
    h.user = { id: 'user-1', role: 'admin' };
    h.creditBalance = -8000;
    h.holdCredits = null;
    h.applied = [];
    h.invoiceBalance = 20000;
    h.invoiceStatus = 'posted';
    h.appliedError = null;
    sessionStorage.clear();
  });

  it.each(['data', 'error'])('ignores a credit list (%s) that arrives after moving to another invoice', async (kind) => {
    let release!: (r: Reply) => void;
    h.holdCredits = (customer) => (customer === 'cust-inv-a' ? new Promise((done) => { release = done; }) : null);
    openPage('inv-a');
    await shown('inv-a');
    await clickApplyCredit();
    await goTo('inv-b');
    await act(async () => release(kind === 'data'
      ? { data: [{ id: 'memo-a', invoice_number: 'CM-A', balance_cents: -8000 }], error: null }
      : { data: null, error: { code: 'X', message: 'list failed' } }));
    expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull();
    expect(h.toast).not.toHaveBeenCalled();
  });

  it('closes the window when the page moves to another invoice', async () => {
    openPage('inv-a');
    await shown('inv-a');
    await clickApplyCredit();
    await dialog();
    await goTo('inv-b');
    expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull();
  });

  it.each(['admin', 'sales_rep'])('retries the same credit with the same key after a reload (%s)', async (role) => {
    h.user = { id: 'user-1', role };
    await loseReply();
    h.creditBalance = -3000; // the first send was saved
    await reload('inv-a');
    await clickApplyCredit();
    await dialog();
    expect(screen.getByLabelText('Credit Memo')).toBeDisabled();
    expect(amount()).toBeDisabled();
    expect(amount()).toHaveValue('50.00');
    expect(screen.getByText(/previous response was not confirmed/i)).toBeInTheDocument();
    await send();
    await waitFor(() => expect(h.toast).toHaveBeenCalledWith('success', expect.stringContaining('$50.00')));
    expect(sent(1)).toEqual(sent(0));

    // Confirmed: the next credit is a new one.
    await clickApplyCredit();
    await dialog();
    expect(amount()).toBeEnabled();
    await send();
    await waitFor(() => expect(h.apply).toHaveBeenCalledTimes(3));
    expect(sent(2).p_idempotency_key).not.toBe(sent(0).p_idempotency_key);
  });

  it.each([['applied', APPLIED, 'success'], ['lost', LOST, 'error']] as const)("a late reply (%s) for one invoice leaves another invoice's window alone", async (_l, reply, tone) => {
    let release!: (r: Reply) => void;
    h.apply.mockImplementationOnce(() => new Promise((done) => { release = done; }));
    openPage('inv-a');
    await shown('inv-a');
    await clickApplyCredit();
    await send();
    await waitFor(() => expect(h.apply).toHaveBeenCalledTimes(1));
    await goTo('inv-b');
    await clickApplyCredit();
    await dialog();
    fireEvent.change(amount(), { target: { value: '12.00' } });
    await act(async () => release(reply));
    await waitFor(() => expect(h.toast).toHaveBeenCalledWith(tone, expect.stringContaining('INV-A'), { sticky: true }));
    expect(await dialog()).toBeInTheDocument();
    expect(amount()).toHaveValue('12.00');
    expect(amount()).toBeEnabled();
    await send();
    await waitFor(() => expect(h.apply).toHaveBeenCalledTimes(2));
    expect(sent(1)).toMatchObject({ p_target_invoice_id: 'inv-b', p_credit_memo_id: 'memo-cust-inv-b', p_amount_cents: 1200 });
  });

  it('finishes the same request however old it is, once the database shows it was never saved', async () => {
    await loseReply();
    const sentAt = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(sentAt + 25 * 60 * 60 * 1000);
    await send();
    await waitFor(() => expect(h.apply).toHaveBeenCalledTimes(2));
    expect(sent(1)).toEqual(sent(0));
  });

  it('does not take an earlier credit of the same amount for the unconfirmed one', async () => {
    h.applied = [savedCredit(null)];
    await loseReply();
    await send();
    await waitFor(() => expect(h.apply).toHaveBeenCalledTimes(2));
    expect(sent(1)).toEqual(sent(0));
  });

  it.each(['first send', 'retry'])('sends nothing when the credits on the invoice cannot be read (%s)', async (kind) => {
    if (kind === 'retry') await loseReply();
    else {
      openPage('inv-a');
      await shown('inv-a');
      await clickApplyCredit();
      await dialog();
    }
    const [sends, toasts] = [h.apply.mock.calls.length, h.toast.mock.calls.length];
    h.appliedError = { code: 'X', message: 'list failed' };
    await send();
    await waitFor(() => expect(h.toast.mock.calls.length).toBeGreaterThan(toasts));
    expect(h.apply).toHaveBeenCalledTimes(sends);
    expect(sessionStorage).toHaveLength(kind === 'retry' ? 1 : 0);
  });

  it('keeps the unconfirmed credit when its retry is refused before the saved result is looked up', async () => {
    await loseReply();
    h.apply.mockResolvedValueOnce(REFUSED);
    await send();
    await waitFor(() => expect(h.toast).toHaveBeenCalledTimes(2));
    expect(amount()).toBeDisabled();
    expect(screen.queryByRole('button', { name: /start over/i })).toBeNull();
    await send();
    await waitFor(() => expect(h.apply).toHaveBeenCalledTimes(3));
    expect(sent(2)).toEqual(sent(0));
  });

  it('closes for a fresh start when the retry is refused after the saved result was looked up', async () => {
    await loseReply();
    h.apply.mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'AMOUNT_EXCEEDS_CREDIT: $50.00 requested' } });
    const before = h.invoiceReads;
    await send();
    await waitFor(() => expect(h.invoiceReads).toBeGreaterThan(before));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull());
    await clickApplyCredit();
    await dialog();
    expect(amount()).toBeEnabled();
    expect(screen.getByText(/80\.00 available/)).toBeInTheDocument();
    await send();
    await waitFor(() => expect(h.apply).toHaveBeenCalledTimes(3));
    expect(sent(2).p_idempotency_key).not.toBe(sent(0).p_idempotency_key);
  });

  it('sends once when Apply Credit is clicked twice, and not again while the first is still being sent', async () => {
    let release!: (r: Reply) => void;
    h.apply.mockImplementationOnce(() => new Promise((done) => { release = done; }));
    openPage('inv-a');
    await shown('inv-a');
    await clickApplyCredit();
    const button = within(await dialog()).getByRole('button', { name: 'Apply Credit' });
    act(() => { button.click(); button.click(); });
    await waitFor(() => expect(h.apply).toHaveBeenCalledTimes(1));
    await goTo('inv-b');
    await goTo('inv-a');
    await clickApplyCredit();
    expect(h.toast).toHaveBeenCalledWith('info', expect.stringContaining('still being sent'));
    await act(async () => release(APPLIED));
    expect(h.apply).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(h.toast).toHaveBeenCalledWith('success', expect.stringContaining('INV-A'), { sticky: true }));
  });

  it('refreshes the invoice when a credit is saved after the page was closed and reopened', async () => {
    let release!: (r: Reply) => void;
    h.apply.mockImplementationOnce(() => new Promise((done) => { release = done; }));
    openPage('inv-a');
    await shown('inv-a');
    await clickApplyCredit();
    await send();
    await waitFor(() => expect(h.apply).toHaveBeenCalledTimes(1));
    await reload('inv-a');
    const before = h.invoiceReads;
    await act(async () => release(APPLIED));
    await waitFor(() => expect(h.invoiceReads).toBeGreaterThan(before));
  });

  it.each([['applied', null, 'success', 'already applied to this invoice on 12/30/2026, 6:00:00 PM Central, so nothing was sent again'], ['undone', '2026-12-31T00:00:00Z', 'info', 'then undone']])('finds the credit the database already holds instead of sending again (%s)', async (_l, reversedAt, tone, text) => {
    await loseReply();
    h.applied = [savedCredit(reversedAt)];
    await reload('inv-a');
    await clickApplyCredit();
    await send();
    await waitFor(() => expect(h.toast).toHaveBeenCalledWith(tone, expect.stringContaining(text)));
    expect(h.apply).toHaveBeenCalledTimes(1);
    expect(sessionStorage).toHaveLength(0);
  });

  it('does not bring the window back when a paid invoice is owed again', async () => {
    await loseReply();
    sessionStorage.setItem(sessionStorage.key(0)!, '{broken');
    await reload('inv-a');
    const saved = () => act(async () => { window.dispatchEvent(new Event('apply-credit:user-1:inv-a')); });
    h.invoiceBalance = 0; // paid elsewhere since this page was read
    await clickApplyCredit();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull());
    await waitFor(() => expect(screen.queryByRole('button', { name: 'More actions' })).toBeInTheDocument());
    const reads = h.invoiceReads;
    h.invoiceBalance = 20000;
    await saved();
    await waitFor(() => expect(h.invoiceReads).toBeGreaterThan(reads));
    await shown('inv-a');
    expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull();
  });

  it('a cancelled check gives nothing up, and an undone credit must be looked at again', async () => {
    await loseReply();
    sessionStorage.setItem(sessionStorage.key(0)!, '{broken');
    h.applied = [savedCredit(null)];
    await reload('inv-a');
    await clickApplyCredit();
    await screen.findByText(/\$50\.00 from CM-0001, applied/);
    waitAMinute();
    h.applied = [savedCredit('2026-12-31T01:00:00Z')];
    fireEvent.click(screen.getByRole('button', { name: /start over/i }));
    expect(await screen.findByText(/then undone/)).toBeInTheDocument();
    expect(sessionStorage).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: /start over/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
    expect(sessionStorage).toHaveLength(1);
  });

  it('asks for a check when the kept request cannot be read', async () => {
    await loseReply();
    sessionStorage.setItem(sessionStorage.key(0)!, '{broken');
    h.applied = [savedCredit(null)];
    await reload('inv-a');
    await clickApplyCredit();
    expect(await screen.findByText(/\$50\.00 from CM-0001, applied/)).toBeInTheDocument();
    expect(within(await dialog()).getByRole('button', { name: 'Apply Credit' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /start over/i }));
    expect(h.toast).toHaveBeenCalledWith('info', expect.stringContaining('could still be on its way'));
    expect(sessionStorage).toHaveLength(1);
    waitAMinute();
    h.applied = [savedCredit(null), { ...savedCredit(null), id: 'app-2' }];
    fireEvent.click(screen.getByRole('button', { name: /start over/i }));
    await waitFor(() => expect(screen.getAllByText(/\$50\.00 from CM-0001, applied/)).toHaveLength(2));
    expect(sessionStorage).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: /start over/i }));
    await waitFor(() => expect(sessionStorage).toHaveLength(0));
    await clickApplyCredit();
    await dialog();
    expect(amount()).toBeEnabled();
  });

  it('finds the kept request when a link spells the invoice in capitals', async () => {
    await loseReply();
    await reload('INV-A');
    await clickApplyCredit();
    await dialog();
    expect(amount()).toBeDisabled();
    expect(amount()).toHaveValue('50.00');
    await send();
    await waitFor(() => expect(h.apply).toHaveBeenCalledTimes(2));
    expect(sent(1)).toEqual(sent(0));
  });

  it('sends nothing when the list of credits may be cut off', async () => {
    await loseReply();
    h.applied = Array.from({ length: 1000 }, (_row, n) => ({ ...savedCredit(null), id: `app-${n}`, amount_cents: 100 }));
    await send();
    await waitFor(() => expect(h.toast).toHaveBeenCalledWith('error', expect.stringContaining('too many credits')));
    expect(h.apply).toHaveBeenCalledTimes(1);
    expect(sessionStorage).toHaveLength(1);
  });

  it('shows a kept request that is not the one in the window, and sends nothing', async () => {
    await loseReply();
    const name = sessionStorage.key(0)!;
    const kept = JSON.parse(sessionStorage.getItem(name)!);
    sessionStorage.setItem(name, JSON.stringify({ ...kept, key: `${kept.key}-later`, request: { ...kept.request, amountCents: 6000 } }));
    await send();
    await waitFor(() => expect(amount()).toHaveValue('60.00'));
    expect(h.apply).toHaveBeenCalledTimes(1);
  });

  it('refreshes the invoice when a retry is refused after the page was left and reopened', async () => {
    await loseReply();
    let release!: (r: Reply) => void;
    h.apply.mockImplementationOnce(() => new Promise((done) => { release = done; }));
    await send();
    await waitFor(() => expect(h.apply).toHaveBeenCalledTimes(2));
    await reload('inv-a');
    const before = h.invoiceReads;
    await act(async () => release({ data: null, error: { code: 'P0001', message: 'AMOUNT_EXCEEDS_BALANCE: $50.00 requested' } }));
    await waitFor(() => expect(h.invoiceReads).toBeGreaterThan(before));
    expect(sessionStorage).toHaveLength(0);
  });

  it('keeps unsaved edits when a late reply arrives', async () => {
    h.invoiceStatus = 'draft';
    openPage('inv-a');
    await shown('inv-a');
    const field = document.querySelector<HTMLTextAreaElement>('textarea:not([disabled])')!;
    fireEvent.change(field, { target: { value: 'typed, not saved' } });
    const before = h.invoiceReads;
    await act(async () => { window.dispatchEvent(new Event('apply-credit:user-1:inv-a')); });
    expect(h.toast).toHaveBeenCalledWith('info', expect.stringContaining('Save or undo your changes'), { sticky: true });
    expect(h.invoiceReads).toBe(before);
    expect(field).toHaveValue('typed, not saved');
  });

  it('sends nothing when the browser cannot keep the request', async () => {
    openPage('inv-a');
    await shown('inv-a');
    await clickApplyCredit();
    await dialog();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    await send();
    await waitFor(() => expect(h.toast).toHaveBeenCalledWith('error', expect.stringContaining('was not sent')));
    expect(h.apply).not.toHaveBeenCalled();
    await waitFor(() => expect(amount()).toBeEnabled());
  });

  it.each([['another person', 'user-2', 'inv-a'], ['another invoice', 'user-1', 'inv-b']])('does not use a credit kept for %s', async (_l, user, id) => {
    await loseReply();
    h.user = { id: user, role: 'admin' };
    await reload(id);
    await clickApplyCredit();
    await dialog();
    expect(amount()).toBeEnabled();
    expect(screen.queryByText(/previous response was not confirmed/i)).toBeNull();
  });
});
