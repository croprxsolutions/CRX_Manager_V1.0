// The after-spraying notice on a job's invoice (docs/plans/2026-12-29-notice-from-invoice-CONTRACT.md). Invented data only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const m = vi.hoisted(() => ({
  toast: vi.fn(), rpc: vi.fn(), sendEmail: vi.fn(), role: { value: 'sales_rep' },
  tables: {} as Record<string, Array<Record<string, unknown>>>, down: new Set<string>(),
  hold: null as null | { columns: string; until: Promise<void> }, asked: [] as string[],
}));

// A small stand-in for the tables: eq filters are applied, everything else in a query is ignored.
function table(name: string) {
  const filters: Array<[string, unknown]> = [];
  let columns = '';
  const answer = (one: boolean) => {
    if (m.down.has(name)) return Promise.resolve({ data: null, error: { message: 'down' }, count: null });
    const rows = (m.tables[name] ?? []).filter((row) => filters.every(([k, v]) => row[k] === v)).map((row) => ({ ...row }));
    const wait = m.hold && columns.includes(m.hold.columns) ? m.hold.until : Promise.resolve();
    return wait.then(() => (one ? { data: rows[0] ?? null, error: null } : { data: rows, error: null, count: rows.length }));
  };
  const chain: Record<string, unknown> = {
    eq: (k: string, v: unknown) => { filters.push([k, v]); return chain; },
    single: () => answer(true), maybeSingle: () => answer(true),
    then: (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => answer(false).then(ok, no),
  };
  chain.select = (list: string) => { columns = list ?? ''; m.asked.push(`${name}: ${columns}`); return chain; };
  for (const same of ['is', 'in', 'not', 'or', 'order', 'limit', 'range', 'neq', 'gt', 'gte', 'lt', 'lte', 'update', 'insert', 'returns']) chain[same] = () => chain;
  return chain;
}
vi.mock('../lib/db', async (orig) => {
  const client = { from: (name: string) => table(name === 'invoices_postable' ? 'invoices' : name), rpc: m.rpc, auth: { getSession: async () => ({ data: { session: null } }) } };
  return { ...(await orig<Record<string, unknown>>()), supabase: client, supabaseUntyped: client };
});
vi.mock('../lib/costFields', async (orig) => ({
  ...(await orig<typeof import('../lib/costFields')>()),
  withAdminCost: async (_t: string, row: unknown) => row, withAdminCosts: async (_t: string, rows: readonly unknown[]) => [...rows],
}));
vi.mock('../lib/emailService', async (orig) => ({ ...(await orig<Record<string, unknown>>()), sendEmail: m.sendEmail }));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn(), captureMessage: vi.fn(), addBreadcrumb: vi.fn() } }));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { id: 'rep-1', role: m.role.value, full_name: 'Rep A', denied_pages: ['jobs'] }, role: m.role.value, isSignedInAs: () => true }),
}));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: m.toast }) }));
vi.mock('../hooks/useUnsavedChanges', () => ({ useUnsavedChanges: () => ({ state: 'unblocked', reset: vi.fn(), proceed: vi.fn() }) }));
vi.mock('../components/watchdog/WatchdogFlagBanner', () => ({ default: () => null }));

import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import '../test-utils/paymentLocks';
import InvoiceDetail from './InvoiceDetail';

const invoice = (n: string, over: Record<string, unknown> = {}) => ({
  id: `inv-${n}`, invoice_number: `INV-${n}`, invoice_type: 'field_application', status: 'draft', customer_id: 'c-A', customer: { farm_name: 'Farm A' },
  job_id: `job-${n}`, blend_ticket_id: null, order_id: null, delivery_id: null, deleted_at: null, invoice_date: '2026-12-22', due_date: null, payment_terms: 'Net 30',
  total_amount_cents: 0, balance_cents: 0, header_notes: '', created_by: 'rep-1', salesman_id: 'rep-1', invoice_post_version: 'v1', ...over,
});
const job = (n: string, over: Record<string, unknown> = {}) => ({
  id: `job-${n}`, job_number: `J-${n}`, job_date: '2026-12-01', status: 'invoiced', customer_id: 'c-A', customer: { farm_name: 'Farm A' }, stock_path: 'at_completion',
  field_ended_unsprayed_at: null, deleted_at: null, applied_info: null, ...over,
});
const notice = (id: string, customer: string, status: 'sent' | 'failed', over: Record<string, unknown> = {}) => ({
  id, job_id: 'job-1', notification_type: 'post', customer_id: customer, recipient_email: 'x@example.test', status,
  sent_at: status === 'sent' ? '2026-12-28T18:00:00Z' : null, created_at: '2026-12-28T18:00:00Z', customer: { farm_name: `Farm ${customer.slice(-1)}` }, ...over,
});
const farm = (n: string, key: string) => ({ notification_id: `n-${key}-${n}`, customer_id: `c-${n}`, farm_name: `Farm ${n}`, email: `${n}@example.test`, has_email: true, email_idempotency_key: `${key}:c-${n}`, spray_day: day(n), field_ids: null });
// Farm A was sprayed on Dec 28 and Farm B on Dec 26, until a test says otherwise.
const day = (n: string) => sprayed[n];
let sprayed: Record<string, string>;
let preview: () => unknown;

let router: ReturnType<typeof createMemoryRouter>;
let record: (args: Record<string, string>) => Promise<unknown>;
const recorded = () => m.rpc.mock.calls.filter(([fn]) => fn === 'record_job_post_notifications').map(([, args]) => args as Record<string, string>);
// As the server: the rows are saved as failed under the try's key, once, and marked one by one.
const accept = async ({ p_idempotency_key: key, p_job_id }: Record<string, string>) => {
  const recipients = [farm('A', key), farm('B', key)];
  if (!m.tables.job_notifications.some((row) => row.idempotency_key === recipients[0].email_idempotency_key)) {
    m.tables.job_notifications.unshift(...recipients.map((r) => notice(r.notification_id, r.customer_id, 'failed', { job_id: p_job_id, idempotency_key: r.email_idempotency_key })));
  }
  return { data: { recipients_with_email: 2, recipients_without_email: 0, recipients }, error: null };
};
const LOST = { data: null, error: { message: 'connection lost' } };
const mark = async (id: string) => {
  Object.assign(m.tables.job_notifications.find((row) => row.id === id) ?? {}, { status: 'sent', sent_at: '2026-12-29T18:00:00Z' });
  return { data: { success: true }, error: null };
};
const holdReadsOf = (columns: string) => {
  let answer!: () => void;
  m.hold = { columns, until: new Promise((resolve) => { answer = resolve; }) };
  return () => act(async () => { answer(); });
};

beforeEach(() => {
  vi.clearAllMocks();
  m.role.value = 'sales_rep';
  m.down.clear();
  m.hold = null;
  m.asked = [];
  m.tables = { invoices: [invoice('1'), invoice('2')], jobs: [job('1'), job('2')], job_notifications: [],
    customers: [{ id: 'c-A', farm_name: 'Farm A', is_active: true }] };
  sprayed = { A: '2026-12-28', B: '2026-12-26' };
  preview = () => ({ data: { farms: ['A', 'B'].map((n) => ({ customer_id: `c-${n}`, farm_name: `Farm ${n}`, account_number: null, spray_day: day(n), field_ids: null, day_source: 'spray_record', has_email: true })) }, error: null });
  record = accept;
  m.sendEmail.mockResolvedValue({ success: true });
  m.rpc.mockImplementation(async (fn: string, args: Record<string, string>) => (fn === 'record_job_post_notifications' ? record(args) : fn === 'preview_job_post_notice' ? preview()
    : fn === 'confirm_job_notification_sent' ? mark(args.p_notification_id) : { data: null, error: null }));
});

async function open(id = 'inv-1') {
  router = createMemoryRouter([{ path: '/field-invoices/:id', element: <InvoiceDetail routeArea="field" /> }], { initialEntries: [`/field-invoices/${id}`] });
  render(<RouterProvider router={router} />);
  await screen.findByRole('heading', { level: 1, name: id.toUpperCase() });
}
const button = (name: RegExp | string = /^Send spraying notice/) => screen.findByRole('button', { name });
const press = async () => { const b = await button(); await act(async () => { fireEvent.click(b); }); };
const windowNow = () => screen.findByRole('alertdialog');
const go = async () => { const w = await windowNow(); await act(async () => { fireEvent.click(within(w).getByRole('button', { name: /^Send spraying notice/ })); }); };
const said = () => m.toast.mock.calls.map(([, text]) => text as string);

const OTHER = 'something changed while this window was open.';
describe('the spraying notice on a job\'s invoice', () => {
  it('a rep with Job Schedule off sends it to the whole job from an invoice without related records, and unsaved edits stay', async () => {
    await open();
    expect(await screen.findByText('No spraying notice has been sent for job J-1 yet.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Notes on the invoice'), { target: { value: 'typed, not saved' } });
    await press();
    expect(await windowNow()).toHaveTextContent('This emails 2 farms sprayed on job J-1, the whole job: Farm A (sprayed Dec 28), Farm B (sprayed Dec 26).');
    expect(await windowNow()).toHaveTextContent('This does not email the invoice.');
    expect(recorded()).toHaveLength(0);
    await go();
    await waitFor(() => expect(said()).toContain('Post-notification sent to 2 customer(s).'));
    expect(recorded()).toHaveLength(1);
    expect(recorded()[0]).toMatchObject({ p_job_id: 'job-1', p_performed_by: 'rep-1' });
    expect(m.sendEmail.mock.calls.map(([p]) => p.to)).toEqual(['A@example.test', 'B@example.test']);
    expect(m.sendEmail.mock.calls.map(([p]) => p.html.match(/2026-12-\d\d/)?.[0])).toEqual(['2026-12-28', '2026-12-26']);
    expect(screen.getByLabelText('Notes on the invoice')).toHaveValue('typed, not saved');
    expect(m.rpc.mock.calls.some(([fn]) => /save|post_invoice/.test(fn))).toBe(false);
  });

  it('its window is not inside the side column, where the main column would lie over it and take the click', async () => {
    await open();
    const layerOf = (one: HTMLElement) => one.closest('[class*="sticky"]');
    expect(layerOf(await button())).not.toBeNull(); // the card is in it
    await press();
    expect(layerOf(await windowNow())).toBeNull();
  });

  it('a billed farm that is not on the list is said in the window, and does not stop the send', async () => {
    m.tables.invoices[0].customer_id = 'c-J';
    m.tables.invoices[0].customer = { farm_name: 'Jones Farm', account_number: '1042' };
    await open();
    await press();
    expect(await windowNow()).toHaveTextContent('The farm billed on this invoice, Jones Farm, is not on this list. Check who should be told before you send.');
    // The saved invoice counts, read again at Send.
    Object.assign(m.tables.invoices[0], { customer_id: 'c-A', customer: { farm_name: 'Farm A' } });
    await go();
    expect(await windowNow()).toHaveTextContent(OTHER);
    expect(await windowNow()).not.toHaveTextContent('billed on this invoice');
    m.tables.invoices[0].customer_id = 'c-J';
    await go();
    expect(await windowNow()).toHaveTextContent('is not on this list');
    m.tables.invoices[0].customer = { farm_name: 'West Farm' }; // the same customer, renamed: the warning is confirmed again
    await go();
    expect(await windowNow()).toHaveTextContent('The farm billed on this invoice, West Farm, is not on this list.');
    await go();
    await waitFor(() => expect(said()).toContain('Post-notification sent to 2 customer(s).'));
  });

  it.each(['jobs', 'invoices'])('stopped after one email while %s cannot be read: the list still shows who was told', async (name) => {
    m.sendEmail.mockImplementationOnce(async () => { sprayed.B = '2026-12-27'; m.down.add(name); return { success: true }; });
    await open();
    expect(await screen.findByText(/No spraying notice has been sent/)).toBeInTheDocument();
    await press();
    await go();
    await waitFor(() => expect(said()).toEqual(['1 sent. Not tried: Farm B, because the list changed.']));
    expect(await screen.findByText('Sent Dec 29')).toBeInTheDocument();
    expect(screen.queryByText(/No spraying notice has been sent/)).toBeNull();
  });
  it('the invoice was cancelled after one email: the card says so, and no message says nothing was sent', async () => {
    m.sendEmail.mockImplementationOnce(async () => { sprayed.B = '2026-12-27'; m.tables.invoices[0].status = 'cancelled'; return { success: true }; });
    await open();
    await press();
    await go();
    expect(await screen.findByText(/This invoice or its job changed\. Reload the page/)).toBeInTheDocument();
    expect(said()).toEqual(['1 sent. Not tried: Farm B, because the list changed.']);
  });
  it('an email went out, then neither its marking nor the log works: it can still be recorded from the card', async () => {
    const answer = m.rpc.getMockImplementation()!;
    m.rpc.mockImplementation(async (fn: string, args: Record<string, string>) => (fn === 'confirm_job_notification_sent' ? { data: null, error: { message: 'PAGE_ACCESS_DENIED: off' } } : answer(fn, args)));
    m.sendEmail.mockImplementationOnce(async () => { m.down.add('job_notifications'); return { success: true }; });
    await open();
    await press();
    await go();
    await screen.findByText("We couldn't check previous notices. Try again before sending.");
    const record = await button('Record the sent email');
    m.rpc.mockImplementation(answer);
    await act(async () => { fireEvent.click(record); });
    await waitFor(() => expect(said()).toContain('The email that went out is recorded: Farm A.'));
    expect(m.tables.job_notifications.map((row) => row.status)).toEqual(['sent', 'failed']);
    expect(m.sendEmail).toHaveBeenCalledTimes(1);
  });
  it('stopped after one email while neither the job nor the log can be read: the old list does not stay', async () => {
    m.sendEmail.mockImplementationOnce(async () => { sprayed.B = '2026-12-27'; m.down.add('jobs'); return { success: true }; });
    m.toast.mockImplementationOnce(() => { m.down.add('job_notifications'); }); // from the result on
    await open();
    await press();
    await go();
    await waitFor(() => expect(said()).toEqual(['1 sent. Not tried: Farm B, because the list changed.']));
    expect(await screen.findByText("We couldn't check previous notices. Try again before sending.")).toBeInTheDocument();
    expect(screen.queryByText(/No spraying notice has been sent/)).toBeNull();
  });

  it('a notice sent from the job page since this page opened is seen at the press', async () => {
    await open();
    await button('Send spraying notice');
    m.tables.job_notifications = [notice('x', 'c-A', 'sent')];
    await press();
    expect(await windowNow()).toHaveTextContent('Already told: Farm A (Dec 28). They get it a second time.');
    expect(screen.getAllByRole('button', { name: 'Send spraying notice again', hidden: true })).toHaveLength(2); // the card and the window
  });

  it('a notice sent while the window is open stops the send and asks again with the new list', async () => {
    await open();
    await press();
    await windowNow();
    m.tables.job_notifications = [notice('x', 'c-B', 'sent')];
    await go();
    expect(await windowNow()).toHaveTextContent('Nothing was sent yet: something changed while this window was open.');
    expect(await windowNow()).toHaveTextContent('Already told: Farm B (Dec 28)');
    expect(recorded()).toHaveLength(0);
    await go();
    await waitFor(() => expect(recorded()).toHaveLength(1));
  });

  it.each([
    ['the invoice was cancelled', () => { m.tables.invoices[0].status = 'cancelled'; }],
    ['the invoice was deleted', () => { m.tables.invoices[0].deleted_at = '2026-12-29'; }],
    ['the invoice belongs to another job', () => { m.tables.invoices[0].job_id = 'job-2'; }],
    ['the invoice can no longer be read', () => { m.tables.invoices.shift(); }],
    ['the job ended unsprayed', () => { m.tables.jobs[0].field_ended_unsprayed_at = '2026-12-29'; }],
    ['the job went back to work', () => { m.tables.jobs[0].status = 'in_progress'; }],
  ])('nothing goes out when %s while the window is open', async (_what, change) => {
    await open();
    await press();
    await windowNow();
    change();
    await go();
    expect(await screen.findByText(/This invoice or its job changed\. Reload the page/)).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(recorded()).toHaveLength(0);
    expect(said()).toContain('Nothing was sent. This invoice or its job changed while you had it open: reload the page.');
  });

  it.each(['jobs', 'invoices', 'job_notifications'])('when %s cannot be read again, nothing is sent and the page says so', async (name) => {
    await open();
    await press();
    await windowNow();
    m.down.add(name);
    await go();
    await waitFor(() => expect(said()).toContain("We couldn't check previous notices. Try again before sending."));
    expect(recorded()).toHaveLength(0);
  });

  it('a log that cannot be loaded turns only the notice off, and Try again brings it back', async () => {
    m.down.add('job_notifications');
    await open();
    expect(await screen.findByText("We couldn't check previous notices. Try again before sending.")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Send spraying notice/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled();
    m.down.clear();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await button()).toBeEnabled();
  });

  it('after a lost answer the next press uses the same key and says it finishes that try; a clean send ends it', async () => {
    record = async (args) => { await accept(args); return LOST; };
    await open();
    await press();
    await go();
    await waitFor(() => expect(said()).toContain('Failed to send post-notification'));
    // The list was saved, and the card shows it without a new press.
    expect(within((await screen.findByRole('heading', { name: 'Spraying notice' })).closest('section')!).getAllByText('Failed')).toHaveLength(2);
    record = accept;
    await press();
    expect(await windowNow()).toHaveTextContent('The last try from this page did not finish. This finishes it for Farm A, Farm B;');
    await go();
    await waitFor(() => expect(recorded()).toHaveLength(2));
    expect(recorded()[1].p_idempotency_key).toBe(recorded()[0].p_idempotency_key);
    await press();
    expect(await windowNow()).not.toHaveTextContent('did not finish');
    await go();
    await waitFor(() => expect(recorded()).toHaveLength(3));
    expect(recorded()[2].p_idempotency_key).not.toBe(recorded()[0].p_idempotency_key);
  });

  it('a send by somebody else after a lost answer is warned about, also when the lost request was never saved', async () => {
    record = async (args) => { await accept(args); return LOST; };
    await open();
    await press();
    await go();
    await waitFor(() => expect(said()).toContain('Failed to send post-notification'));
    m.tables.job_notifications.unshift(notice('x', 'c-B', 'sent', { idempotency_key: 'theirs:c-B' }));
    await press();
    expect(await windowNow()).toHaveTextContent('This finishes it for Farm A, Farm B;');
    expect(await windowNow()).toHaveTextContent('Already told: Farm B (Dec 28). They can get it a second time.');
    fireEvent.click(within(await windowNow()).getByRole('button', { name: 'Cancel' }));
    m.tables.job_notifications = m.tables.job_notifications.filter((row) => row.id === 'x');
    await press();
    expect(await windowNow()).not.toHaveTextContent('did not finish');
    expect(await windowNow()).toHaveTextContent('Already told: Farm B (Dec 28). They get it a second time.');
  });

  it('a try from 20 hours ago is dropped: a new key, with the warning', async () => {
    record = async (args) => { await accept(args); return LOST; };
    await open();
    await press();
    await go();
    await waitFor(() => expect(said()).toContain('Failed to send post-notification'));
    record = accept;
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 20 * 3600 * 1000);
    try {
      await press();
      expect(await windowNow()).toHaveTextContent('An earlier try to Farm A, Farm B is marked Failed, but its email may have gone out.');
      expect(await windowNow()).not.toHaveTextContent('did not finish');
      await go();
      await waitFor(() => expect(recorded()).toHaveLength(2));
      expect(recorded()[1].p_idempotency_key).not.toBe(recorded()[0].p_idempotency_key);
    } finally { later.mockRestore(); }
  });

  it.each([
    ['a farm\'s day', () => { sprayed.B = '2026-12-27'; }, 'the farms or their spray days changed. Check the new list.'],
    ['the wording in Settings', () => { m.tables.app_settings = [{ setting_key: 'post_application_notice_template', setting_value: JSON.stringify({ subject: 'New {{job_date}}', body: 'New' }) }]; }, OTHER],
    ['the job number', () => { m.tables.jobs[0].job_number = 'J-9'; }, OTHER],
    ['a farm\'s name in the list', () => { m.tables.job_notifications[0].customer = { farm_name: 'Farm Z' }; }, OTHER],
  ])('%s changed while the window is open: it asks again, then sends what it asked', async (_what, change, says) => {
    m.tables.job_notifications = [notice('x', 'c-B', 'sent')];
    await open();
    await press();
    await windowNow();
    change();
    await go();
    expect(await windowNow()).toHaveTextContent(`Nothing was sent yet: ${says}`);
    expect(recorded()).toHaveLength(0);
    await go();
    await waitFor(() => expect(recorded()).toHaveLength(1));
  });

  it.each<[string, () => void]>([
    ['the database does not give the list yet', () => { preview = () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }); }],
    ['the list cannot be read', () => { preview = () => ({ data: null, error: { message: 'down' } }); }],
  ])('%s: nothing is sent, at the button and at Send', async (_what, change) => {
    const before = preview;
    await open();
    await press();
    await windowNow();
    change();
    await go();
    await waitFor(() => expect(said()).toEqual(["We couldn't check who would be told, so nothing was sent. Try again."]));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await press();
    await waitFor(() => expect(said()).toHaveLength(2));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(recorded()).toHaveLength(0);
    preview = before;
    await press();
    expect(await windowNow()).toBeInTheDocument();
  });

  it('a slow first request saved after somebody else has sent emails nobody; the window shows their notice', async () => {
    record = async (args) => { const saved = await accept(args); m.tables.job_notifications.unshift(notice('x', 'c-B', 'sent')); return saved; };
    await open();
    await press();
    await go();
    await waitFor(async () => expect(await windowNow()).toHaveTextContent('Already told: Farm B (Dec 28)'));
    expect(m.sendEmail).not.toHaveBeenCalled();
    expect(said()).toEqual(['0 sent. Not tried: Farm A, Farm B, because the list changed.']);
    record = accept;
    await go();
    await waitFor(() => expect(m.sendEmail).toHaveBeenCalledTimes(2));
    expect(recorded()[1].p_idempotency_key).toBe(recorded()[0].p_idempotency_key);
  });

  it('the wording changed after a partial send: a new try, and the window says who was told', async () => {
    m.sendEmail.mockResolvedValueOnce({ success: true }).mockRejectedValueOnce(new Error('refused'));
    await open();
    await press();
    await go();
    await waitFor(() => expect(said()).toEqual(['1 sent. The email service would not send to Farm B. Call them, or fix it and press Send again on this page.']));
    m.tables.app_settings = [{ setting_key: 'post_application_notice_template', setting_value: JSON.stringify({ subject: 'New', body: 'New' }) }];
    await press();
    expect(await windowNow()).toHaveTextContent('Already told: Farm A (Dec 29). They get it a second time.');
    expect(await windowNow()).not.toHaveTextContent('did not finish');
    await go();
    await waitFor(() => expect(recorded()).toHaveLength(2));
    expect(recorded()[1].p_idempotency_key).not.toBe(recorded()[0].p_idempotency_key);
    expect(recorded()[1].p_message).not.toBe(recorded()[0].p_message);
  });

  it('the job and the log that never answer end in "could not check", with Try again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      for (const columns of ['field_ended_unsprayed_at', 'recipient_email']) {
        holdReadsOf(columns);
        router = createMemoryRouter([{ path: '/field-invoices/:id', element: <InvoiceDetail routeArea="field" /> }], { initialEntries: ['/field-invoices/inv-1'] });
        const page = render(<RouterProvider router={router} />);
        await screen.findByText('Checking previous notices…');
        await act(() => vi.advanceTimersByTimeAsync(21_000));
        expect(screen.getByText("We couldn't check previous notices. Try again before sending.")).toBeInTheDocument();
        m.hold = null;
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(await button()).toBeEnabled();
        page.unmount();
      }
    } finally { vi.useRealTimers(); }
  });

  it('a refresh after the send that never answers does not leave the old list on screen', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let emails = 0;
      m.sendEmail.mockImplementation(async () => { emails += 1; return { success: true }; });
      const marked = m.rpc.getMockImplementation()!;
      m.rpc.mockImplementation(async (fn: string, args: Record<string, string>) => {
        if (fn === 'confirm_job_notification_sent' && emails === 2) holdReadsOf('recipient_email');
        return marked(fn, args);
      });
      await open();
      await press();
      await go();
      await waitFor(() => expect(said()).toContain('Post-notification sent to 2 customer(s).'));
      await act(() => vi.advanceTimersByTimeAsync(21_000));
      expect(screen.getByText("We couldn't check previous notices. Try again before sending.")).toBeInTheDocument();
      expect(screen.queryByText(/No spraying notice has been sent/)).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it('an older answer about the job does not undo Try again', async () => {
    m.down.add('job_notifications');
    m.tables.jobs[0].status = 'in_progress';
    const answerTheFirst = holdReadsOf('field_ended_unsprayed_at');
    await open();
    await screen.findByText("We couldn't check previous notices. Try again before sending.");
    m.hold = null;
    m.down.clear();
    m.tables.jobs[0].status = 'invoiced';
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await button()).toBeEnabled();
    await answerTheFirst();
    expect(await button()).toBeEnabled();
  });

  it('a credit lookup that comes back late does not open on top of the notice window', async () => {
    m.role.value = 'admin';
    Object.assign(m.tables.invoices[0], { status: 'posted', total_amount_cents: 5000, balance_cents: 5000 });
    m.tables.invoices.push(invoice('9', { invoice_type: 'credit_memo', status: 'posted', balance_cents: -5000, job_id: null }));
    await open();
    const answerCredits = holdReadsOf('id, invoice_number, balance_cents, salesman_id, created_by');
    fireEvent.click(await screen.findByRole('button', { name: 'More actions' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Apply credit/ }));
    await press();
    await windowNow();
    await answerCredits();
    expect(screen.queryByRole('dialog', { name: /credit/i })).toBeNull();
    expect(said()).toContain('The credit memos did not open because another window is open. Click Apply credit again.');
    expect(await windowNow()).toBeInTheDocument();
  });

  it('asks the server for no saved email text', async () => {
    await open();
    await button();
    const list = m.asked.find((one) => one.startsWith('job_notifications'))!;
    expect(list).not.toMatch(/message|subject|sent_by/);
    expect(list).toMatch(/recipient_email.*idempotency_key/);
  });

  it('while it is being sent the window stays, cannot be closed and blocks the page; two presses send once', async () => {
    let answer!: () => void;
    record = (args) => new Promise((resolve) => { answer = () => resolve(accept(args)); });
    await open();
    await press();
    await go();
    await waitFor(() => expect(recorded()).toHaveLength(1));
    const sending = await windowNow();
    expect(sending).toHaveTextContent('Sending… Keep this page open until it is done.');
    expect(sending).toHaveAttribute('aria-modal', 'true');
    for (const one of within(sending).getAllByRole('button')) expect(one).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(sending.querySelector('[aria-hidden="true"]')!); // beside the window
    fireEvent.keyDown(document, { key: 's', ctrlKey: true });
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 5); }); });
    expect(await windowNow()).toBe(sending);
    expect(m.rpc.mock.calls.some(([fn]) => /save/.test(fn))).toBe(false);
    await act(async () => { answer(); });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled();
    expect(recorded()).toHaveLength(1);
  });

  it('another invoice closes the window, also after coming back', async () => {
    await open();
    await press();
    await windowNow();
    await act(async () => { await router.navigate('/field-invoices/inv-2'); });
    await screen.findByRole('heading', { level: 1, name: 'INV-2' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await act(async () => { await router.navigate('/field-invoices/inv-1'); });
    await screen.findByRole('heading', { level: 1, name: 'INV-1' });
    await button();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('a send that ends after another job came on screen names its own job and leaves that job\'s try alone', async () => {
    const answers: Array<() => void> = [];
    record = (args) => new Promise((resolve) => { answers.push(() => { const saved = accept(args); resolve(args.p_job_id === 'job-2' ? LOST : saved); }); });
    await open();
    await press();
    await go();
    await waitFor(() => expect(answers).toHaveLength(1));
    await act(async () => { await router.navigate('/field-invoices/inv-2'); });
    await screen.findByRole('heading', { level: 1, name: 'INV-2' });
    await press();
    expect(await windowNow()).toHaveTextContent('job J-2');
    await go();
    await waitFor(() => expect(answers).toHaveLength(2));
    await act(async () => { answers[1](); });
    await waitFor(() => expect(said()).toContain('Failed to send post-notification'));
    await act(async () => { answers[0](); });
    await waitFor(() => expect(said()).toContain('Job J-1: Post-notification sent to 2 customer(s).'));
    expect(screen.getByText('Job J-2')).toBeInTheDocument();
    expect(screen.queryByText(/^Sent Dec/)).toBeNull(); // job J-1's send is not listed here
    await press();
    expect(await windowNow()).toHaveTextContent('did not finish');
    await go();
    await waitFor(() => expect(recorded()).toHaveLength(3));
    expect(recorded()[2].p_idempotency_key).toBe(recorded()[1].p_idempotency_key);
    expect(recorded()[1].p_idempotency_key).not.toBe(recorded()[0].p_idempotency_key);
  });

  it('a slow answer about the first invoice does not take the second one\'s card away', async () => {
    const answer = holdReadsOf('field_ended_unsprayed_at');
    await open();
    m.hold = null;
    await act(async () => { await router.navigate('/field-invoices/inv-2'); });
    expect(await screen.findByText('No spraying notice has been sent for job J-2 yet.')).toBeInTheDocument();
    await answer();
    expect(screen.getByText('No spraying notice has been sent for job J-2 yet.')).toBeInTheDocument();
  });

  it('the list gives each customer once, with the last send and a later failure', async () => {
    m.tables.job_notifications = [notice('c', 'c-A', 'failed'), notice('b', 'c-A', 'sent'), notice('a', 'c-A', 'sent'), notice('d', 'c-B', 'failed', { recipient_email: null })];
    await open();
    const card = (await screen.findByRole('heading', { name: 'Spraying notice' })).closest('section')!;
    await within(card).findByText('Sent Dec 28. A later try: failed');
    expect(within(card).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Farm ASent Dec 28. A later try: failed', 'Farm BNo email on file']);
    expect(card).not.toHaveTextContent('@');
  });

  it.each([
    ['a cancelled invoice', () => { m.tables.invoices[0].status = 'cancelled'; }],
    ['a blend ticket invoice', () => { Object.assign(m.tables.invoices[0], { job_id: null, blend_ticket_id: 'bt' }); }],
    ['a job still in progress', () => { m.tables.jobs[0].status = 'in_progress'; }],
    ['a job ended unsprayed', () => { m.tables.jobs[0].field_ended_unsprayed_at = '2026-12-20'; }],
  ])('%s offers none', async (_what, set) => {
    set();
    await open();
    await waitFor(() => expect(screen.queryByText('Checking previous notices…')).toBeNull());
    expect(screen.queryByRole('heading', { name: 'Spraying notice' })).toBeNull();
  });
});
