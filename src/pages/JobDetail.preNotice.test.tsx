/**
 * JobDetail: the notice before spraying (docs/plans/2026-12-29-before-spraying-notice-farms-CONTRACT.md, Screen). The real page and the
 * real retry-key hook against a small stand-in for the server, which keeps its answer per key as the database does. Invented farms.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The page's own time limit for the recording. A case shortens it. */
const limits = vi.hoisted(() => ({ record: 5_000 }));
const { mockFrom, mockRpc, mockToast, mockSend, who } = vi.hoisted(() => ({
  mockFrom: vi.fn(), mockRpc: vi.fn(), mockToast: vi.fn(), mockSend: vi.fn(), who: { role: 'admin', today: '2026-12-29' },
}));

const CHAIN = ['select', 'insert', 'update', 'delete', 'eq', 'neq', 'gte', 'lte', 'is', 'in', 'range', 'not', 'or', 'order', 'limit', 'single', 'maybeSingle', 'abortSignal'];
function chain(result: { data: unknown; error: unknown; count?: number }): Record<string, unknown> {
  const self: Record<string, unknown> = {};
  for (const name of CHAIN) self[name] = () => self;
  const promise = Promise.resolve(result);
  self.then = promise.then.bind(promise);
  self.catch = promise.catch.bind(promise);
  self.finally = promise.finally.bind(promise);
  return self;
}

vi.mock('../lib/jobSourcedFrom', async (orig) => ({ ...(await orig<Record<string, unknown>>()), get FIELD_SOURCED_FROM_DB_READY() { return fieldWork.on; } }));
vi.mock('../lib/jobStaleEdit', async (orig) => ({ ...(await orig<Record<string, unknown>>()), readJobEditVersion: async () => ({ core: 'v', dispatches: [], rev: 'r' }) }));
vi.mock('../lib/db', async (orig) => ({
  ...(await orig<Record<string, unknown>>()), supabase: { from: mockFrom, rpc: mockRpc, storage: { from: vi.fn() } }, supabaseUntyped: { from: mockFrom, rpc: mockRpc },
}));
vi.mock('../lib/jobPostNotice', async (orig) => ({ ...(await orig<Record<string, unknown>>()),
  get RECORD_LIMIT_MS() { return limits.record; } }));
// What the field work on this page tells it when it closed the job, or read it as changed. Its own rules are in FieldWorkReview.test.tsx.
type Tells = (jobId: string, status: string) => void;
const fieldWork = vi.hoisted(() => ({ on: false, writes: null as Tells | null, reads: null as Tells | null }));
vi.mock('../components/jobs/FieldWorkReview', () => ({ default: (props: { onWritten: Tells; onRead: Tells }) => { fieldWork.writes = props.onWritten; fieldWork.reads = props.onRead; return null; } }));
vi.mock('../lib/emailService', async (orig) => ({ ...(await orig<Record<string, unknown>>()), sendEmail: mockSend }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'user-1', role: who.role, full_name: 'Test User' }, role: who.role }) }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast: mockToast }) }));
vi.mock('../hooks/usePageMeta', () => ({ usePageMeta: () => {} }));
vi.mock('../hooks/useUnsavedChanges', () => ({ useUnsavedChanges: () => ({ state: 'unblocked', reset: vi.fn(), proceed: vi.fn() }) }));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn(), captureMessage: vi.fn(), addBreadcrumb: vi.fn() } }));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));
vi.mock('../lib/dateUtils', async (orig) => ({ ...(await orig<Record<string, unknown>>()), todayInBusinessTz: () => who.today }));

import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import JobDetail from './JobDetail';
import { EmailUnconfirmedError } from '../lib/emailService';

type Farm = { id: string; name: string; email: string | null; account?: string };
const jones: Farm = { id: 'c-jones', name: 'Jones Farm', email: 'jones@example.test' };
const west: Farm = { id: 'c-west', name: 'West Farm', email: 'west@example.test' };
const smith: Farm = { id: 'c-smith', name: 'Smith Farm', email: 'smith@example.test' };
type Recipient = { notification_id: string; customer_id: string; farm_name: string; email: string | null; has_email: boolean; email_idempotency_key: string | null };
type Saved = { success: true; job_date?: string; recipients_with_email: number; recipients_without_email: number; recipients: Recipient[] };
type Row = { id: string; notification_type: string; customer_id: string; recipient_email: string | null; channel: string; status: string; sent_at: string | null; idempotency_key: string | null; created_at: string; customer: { farm_name: string }; subject: string; message: string };

/** The server as it is now. A case changes it while the window is open, or between the last look and the recording. */
const db = {
  farms: [] as Farm[], date: '2026-12-30', extra: {} as Record<string, unknown>, rows: [] as Row[], receipts: new Map<string, { text: string; answer: Saved }>(),
  /** Before 20270507020000: no preview, and the recorded answer gives no date. */
  old: false, beforeRecord: null as (() => void) | null, loseAnswer: false, template: 'Hello {{customer}}, job {{job_number}} on {{job_date}}.', logDown: false,
  /** What the recording refuses with, once. */
  refuse: null as string | null, status: 'scheduled', deletedAt: null as string | null, templateGate: null as Promise<void> | null, clock: 0,
};
const no = (message: string) => ({ data: null, error: { code: 'P0001', message } });
const answerOf = (recipients: Recipient[]): Saved => ({ success: true, ...(db.old ? {} : { job_date: db.date }), recipients,
  recipients_with_email: recipients.filter((r) => r.has_email).length, recipients_without_email: recipients.filter((r) => !r.has_email).length });

/** Each recording and each marking is a minute after the last. */
const tick = () => new Date(Date.UTC(2026, 11, 29, 15, ++db.clock)).toISOString();

function preview() {
  if (db.old) return { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.preview_job_pre_notice' } };
  return { error: null, data: { job_id: 'job-x', job_date: db.date, marked_done: false, no_fields: false, double_entry_fields: [], unlinked_acres: 0, split_only_farms: [],
    farms: db.farms.map((f) => ({ customer_id: f.id, farm_name: f.name, account_number: f.account ?? null, has_email: f.email !== null })), ...db.extra } };
}
function record(args: Record<string, string>) {
  db.beforeRecord?.();
  db.beforeRecord = null;
  if (db.refuse) {
    const message = db.refuse;
    db.refuse = null;
    return no(message);
  }
  const key = args.p_idempotency_key;
  const text = `${args.p_subject}|${args.p_message}`;
  const first = db.receipts.get(key);
  if (first && first.text !== text) return no('IDEMPOTENCY_INTENT_MISMATCH: this key was used for something else');
  if (first) {
    const left = first.answer.recipients.filter((r) => db.farms.some((f) => f.id === r.customer_id));
    if (left.length === 0) return no('NO_RECIPIENTS_LEFT: none of the farms in the first try is still on this job\'s list, so nothing more was sent.');
    return { data: { ...answerOf(left), job_date: first.answer.job_date }, error: null };
  }
  if (db.farms.length === 0) return no('NO_RECIPIENTS: No field on this job has acres left to spray. Nothing was sent.');
  const at = tick();
  const recipients = db.farms.map((f) => ({ notification_id: `n-${db.rows.length}-${f.id}`, customer_id: f.id, farm_name: f.name, email: f.email, has_email: f.email !== null, email_idempotency_key: f.email ? `${key}:${f.id}` : null }));
  db.rows.push(...recipients.map((r) => ({ id: r.notification_id, notification_type: 'pre', customer_id: r.customer_id, recipient_email: r.email, channel: 'email', status: 'failed', sent_at: null,
    idempotency_key: r.email_idempotency_key, created_at: at, customer: { farm_name: r.farm_name }, subject: args.p_subject, message: args.p_message })));
  const answer = answerOf(recipients);
  db.receipts.set(key, { text, answer });
  if (db.loseAnswer) {
    db.loseAnswer = false;
    return { data: null, error: { message: 'Failed to fetch' } };
  }
  return { data: answer, error: null };
}
function confirmSent(args: Record<string, string>) {
  Object.assign(db.rows.find((one) => one.id === args.p_notification_id)!, { status: 'sent', sent_at: tick(), subject: args.p_subject, message: args.p_message });
  return { data: { success: true }, error: null };
}

const job = { id: 'job-x', job_number: 'J-0001', job_date: '2026-12-15', customer_id: 'c-smith', applicator_id: null, status: 'scheduled', deleted_at: null, notes: '', loader_tank_capacity: 500,
  customer: { farm_name: 'Smith Farm' }, vehicle: null, quote: null, quote_section: null, job_fields: [], job_chemicals: [], job_field_shares: [], applied_info: null };

beforeEach(() => {
  vi.clearAllMocks();
  who.role = 'admin';
  who.today = '2026-12-29';
  fieldWork.on = false;
  Object.assign(db, { farms: [jones, west], date: '2026-12-30', extra: {}, rows: [], receipts: new Map(), old: false, beforeRecord: null, loseAnswer: false, logDown: false, refuse: null, status: 'scheduled', deletedAt: null, templateGate: null, clock: 0, template: 'Hello {{customer}}, job {{job_number}} on {{job_date}}.' });
  mockSend.mockResolvedValue({ success: true });
  mockRpc.mockImplementation((fn: string, args: Record<string, string>) => Promise.resolve(
    (fn === 'preview_job_pre_notice' || fn === 'record_job_pre_notifications') && args.p_job_id !== 'job-x' ? no('JOB_NOT_FOUND: another job')
      : fn === 'preview_job_pre_notice' ? preview() : fn === 'record_job_pre_notifications' ? record(args) : fn === 'confirm_job_notification_sent' ? confirmSent(args) : { data: null, error: null }));
  mockFrom.mockImplementation((table: string) => {
    if (table === 'jobs') return chain({ data: { ...job, status: db.status, deleted_at: db.deletedAt, ...(fieldWork.on ? { stock_path: 'batch' } : {}) }, error: null });
    if (table === 'app_settings') {
      const answer = { data: { setting_value: JSON.stringify({ subject: 'Notice for {{customer}}', body: db.template }) }, error: null };
      const gate = db.templateGate;
      return gate ? { ...chain(answer), select: () => ({ eq: () => ({ maybeSingle: () => gate.then(() => answer) }) }) } : chain(answer);
    }
    if (table === 'job_notifications') return chain(db.logDown ? { data: null, error: { message: 'down' } } : { data: db.rows.map((one) => ({ ...one })).sort((a, b) => b.created_at.localeCompare(a.created_at)), error: null, count: db.rows.length });
    return chain({ data: [], error: null, count: 0 });
  });
});
afterEach(() => { vi.useRealTimers(); });

const calls = (fn: string) => mockRpc.mock.calls.filter(([name]) => name === fn);
const keyOf = (n: number) => (calls('record_job_pre_notifications')[n][1] as { p_idempotency_key: string }).p_idempotency_key;
const emailedTo = () => mockSend.mock.calls.map(([email]) => (email as { to: string }).to);
const theButton = () => screen.findByRole('button', { name: /^(Re-s|S)end Pre-Notification$/ });
const theWindow = () => screen.findByRole('alertdialog', { name: /Pre-Notification$/ });
async function openPage() {
  const router = createMemoryRouter([{ path: '/jobs/:id', element: <JobDetail /> }, { path: '/away', element: <p>Away</p> }], { initialEntries: ['/jobs/job-x'] });
  render(<RouterProvider router={router} />);
  const button = await theButton();
  await waitFor(() => expect(button).toBeEnabled());
  return router;
}
const press = async () => act(async () => { fireEvent.click(await theButton()); });
async function sayYes() {
  const shown = await theWindow();
  await act(async () => { fireEvent.click(within(shown).getByRole('button', { name: /^(Send Pre-Notification|Re-send Anyway)$/ })); });
}
const said = (part: string) => waitFor(() => expect(mockToast.mock.calls.map(([, text]) => String(text)).join('\n')).toContain(part));
const CHANGED = "Nothing was sent yet: the farms or the job's date changed. Check the new list.";

/** From now on this function answers with what is true when it is asked, but only once let go. */
const hold = (name: string) => {
  const serve = mockRpc.getMockImplementation()!;
  let letGo!: () => void;
  const gate = new Promise<void>((resolve) => { letGo = resolve; });
  mockRpc.mockImplementation(async (fn: string, args: Record<string, string>) => {
    const answer = await serve(fn, args);
    if (fn === name) await gate;
    return answer;
  });
  return () => act(async () => { letGo(); });
};

describe('the window before the notice', () => {
  it("lists the server's farms and saved day, and the email, the log line and the recipient agree with it", async () => {
    await openPage();
    await press();
    expect(await theWindow()).toHaveTextContent('This emails 2 farms with acres still to spray on job J-0001: Jones Farm, West Farm. Job date: Dec 30, 2026.');
    expect(calls('record_job_pre_notifications')).toHaveLength(0);
    await sayYes();
    await said('Pre-notification sent to 2 customer(s).');
    expect(mockSend.mock.calls.map(([email]) => [email.to, email.customer_id, email.subject])).toEqual([
      ['jones@example.test', 'c-jones', 'Notice for Jones Farm'], ['west@example.test', 'c-west', 'Notice for West Farm']]);
    // The form's day is Dec 15; the saved day in the server's answer is what counts.
    for (const [email] of mockSend.mock.calls) {
      expect(email.html).toContain('on 2026-12-30.');
      expect(email.html).not.toContain('2026-12-15');
    }
    expect(db.rows.map((one) => [one.status, one.subject, one.message])).toEqual([
      ['sent', 'Notice for Jones Farm', 'Hello Jones Farm, job J-0001 on 2026-12-30.'], ['sent', 'Notice for West Farm', 'Hello West Farm, job J-0001 on 2026-12-30.']]);
  });

  it('sits with the other windows at the end of the page, outside every section and sticky column', async () => {
    await openPage();
    await press();
    const shown = await theWindow();
    expect(shown.closest('section, aside, [class*="sticky"], #job-notifications')).toBeNull();
  });

  it('a farm without an email keeps a neutral log line that names no other farm', async () => {
    db.farms = [jones, { ...west, email: null }];
    await openPage();
    await press();
    expect(await theWindow()).toHaveTextContent('This emails 1 farm with acres still to spray on job J-0001: Jones Farm. Job date: Dec 30, 2026. No email on file, so only recorded: West Farm.');
    await sayYes();
    await said('1 had no email on file');
    expect(db.rows[1]).toMatchObject({ customer_id: 'c-west', status: 'failed', subject: 'Notice before spraying for job J-0001' });
    expect(db.rows[1].message).not.toMatch(/Smith|Jones/);
  });

  it('no farm on the list has an email: the message is about the list, not about who is billed', async () => {
    db.farms = [{ ...west, email: null }];
    await openPage();
    await press();
    await sayYes();
    await said('No email sent — 1 farm(s) on the list have no email on file. Add an email and try again.');
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('a notice sent by someone else while the page was open is seen at the button', async () => {
    await openPage();
    db.rows = [{ id: 'n-0', notification_type: 'pre', customer_id: 'c-jones', recipient_email: jones.email, channel: 'email', status: 'sent', sent_at: '2026-12-29T14:00:00Z', idempotency_key: 'theirs:c-jones', created_at: '2026-12-29T14:00:00Z', customer: { farm_name: 'Jones Farm' }, subject: '', message: '' }];
    await press();
    expect(await theWindow()).toHaveTextContent('Told before, and told again now: Jones Farm.');
    expect(within(await theWindow()).getByRole('button', { name: 'Re-send Anyway' })).toBeInTheDocument();
  });
});

describe('nothing is sent when the list cannot be read', () => {
  const REFUSED = "We couldn't check who would be told, so nothing was sent. Try again.";
  const nothing = () => {
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(calls('record_job_pre_notifications')).toHaveLength(0);
    expect(mockSend).not.toHaveBeenCalled();
  };

  it('these screens on a database without the preview', async () => {
    db.old = true;
    await openPage();
    await press();
    await said(REFUSED);
    nothing();
  });

  it.each([['no day', { job_date: null }], ['farms not a list', { farms: null }], ['a farm without "has an email"', { farms: [{ customer_id: 'c-1', farm_name: 'X' }] }]])('an answer not understood: %s', async (_what, extra) => {
    db.extra = extra;
    await openPage();
    await press();
    await said(REFUSED);
    nothing();
  });

  it('a read that never answers gives the button back, and pressing again works', async () => {
    await openPage();
    const serve = mockRpc.getMockImplementation()!;
    mockRpc.mockImplementation((fn: string, args: unknown) => (fn === 'preview_job_pre_notice' ? new Promise(() => {}) : serve(fn, args)));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await press();
    await act(() => vi.advanceTimersByTimeAsync(21_000));
    vi.useRealTimers();
    await said(REFUSED);
    nothing();
    mockRpc.mockImplementation(serve);
    expect(await theButton()).toBeEnabled();
    await press();
    expect(await theWindow()).toHaveTextContent('Jones Farm');
  });

  it('a list that fails at Send, after the window was shown', async () => {
    await openPage();
    await press();
    await theWindow();
    db.old = true;
    await sayYes();
    await said(REFUSED);
    nothing();
  });

  it('earlier notices that cannot be read', async () => {
    await openPage();
    db.logDown = true;
    await press();
    await said("We couldn't check previous notices, so nothing was sent. Try again.");
    nothing();
  });

  it.each([
    [0, 'No field on this job has acres left to spray. Nothing was sent.'],
    [25, 'The crew reported 25 acres left, added over all entries on spots with no field linked. Link the fields in Field work review to tell their farms. Nothing was sent.'],
  ])('nobody to tell, with %d acres on unlinked spots: the reason is given', async (acres, says) => {
    db.farms = [];
    db.extra = { unlinked_acres: acres };
    await openPage();
    await press();
    await said(says);
    nothing();
  });

  it('a job that is no longer scheduled', async () => {
    await openPage();
    const serve = mockRpc.getMockImplementation()!;
    mockRpc.mockImplementation((fn: string, args: unknown) => (fn === 'preview_job_pre_notice' ? Promise.resolve(no('JOB_NOT_PRE_NOTIFIABLE: job is completed')) : serve(fn, args)));
    await press();
    await said('A pre-notification can only be sent on a scheduled or in-progress job.');
    nothing();
  });

  it('an unsaved change on the form, at the button and at Send', async () => {
    await openPage();
    await press();
    await theWindow();
    fireEvent.change(screen.getByLabelText('Job Date *'), { target: { value: '2026-12-31' } });
    await sayYes();
    await said('Save the job before sending a pre-notification');
    nothing();
    const looks = calls('preview_job_pre_notice').length;
    await press();
    expect(mockToast.mock.calls.filter(([, text]) => String(text).startsWith('Save the job before sending a pre-notification'))).toHaveLength(2);
    expect(calls('preview_job_pre_notice')).toHaveLength(looks);
    nothing();
  });

  /**
   * Cancel Job is asked for before the notice, because both buttons are off once either is under way. yes: it is confirmed, without an
   * answer yet. land: the answer comes, and the page reloads the job as it is by then.
   */
  const askToCancel = async () => {
    const serve = mockRpc.getMockImplementation()!;
    let land!: () => void;
    mockRpc.mockImplementation((fn: string, args: unknown) => (fn !== 'edit_jobs' ? serve(fn, args) : new Promise((resolve) => {
      land = () => resolve({ data: { updated: [], cancelled: db.deletedAt ? [] : ['job-x'], deleted: [], skipped: db.deletedAt ? [{ id: 'job-x', reason: 'deleted' }] : [] }, error: null });
    })));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel Job' })); });
    return {
      yes: async () => {
        const asked = await screen.findByRole('alertdialog', { name: 'Cancel Job' });
        await act(async () => { fireEvent.click(within(asked).getByRole('button', { name: 'Cancel Job' })); });
      },
      land: async (now: { status?: string; deletedAt?: string }) => {
        Object.assign(db, now);
        await act(async () => { land(); });
        await waitFor(() => expect(screen.queryByRole('button', { name: /Pre-Notification/ })).toBeNull());
      },
    };
  };

  it.each([['cancelled', { status: 'cancelled' }], ['completed', { status: 'completed' }], ['deleted', { deletedAt: '2026-12-29T15:00:00Z' }]])(
    'a job found %s while the list was being read: no window opens', async (_what, now) => {
      await openPage();
      const cancel = await askToCancel();
      const letGo = hold('preview_job_pre_notice');
      await press();
      await cancel.yes();
      await cancel.land(now);
      await letGo();
      nothing();
    });

  it('a job found cancelled while the last check was under way: the old answer sends nothing', async () => {
    await openPage();
    const cancel = await askToCancel();
    await press();
    let letGo!: () => Promise<void>;
    db.beforeRecord = () => { letGo = hold('preview_job_pre_notice'); };
    await sayYes();
    await cancel.yes();
    await cancel.land({ status: 'cancelled' });
    await letGo();
    await said('A pre-notification can only be sent on a scheduled or in-progress job.');
    expect(calls('record_job_pre_notifications')).toHaveLength(1);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it.each([
    ['closes the tank job', () => fieldWork.writes!('job-x', 'completed'), 'A pre-notification can only be sent on a scheduled or in-progress job.'],
    ['reads the tank job as completed', () => fieldWork.reads!('job-x', 'completed'), 'The job was changed somewhere else, so the notice was not sent. Reload the job and check the list.'],
  ])('the field work on the page %s while the last check is under way: nothing is sent', async (_what, tells, says) => {
    fieldWork.on = true;
    await openPage();
    await waitFor(() => expect(fieldWork.writes).not.toBeNull());
    await press();
    let letGo!: () => Promise<void>;
    db.beforeRecord = () => { letGo = hold('preview_job_pre_notice'); };
    await sayYes();
    db.status = 'completed';
    act(() => tells());
    await letGo();
    await said(says);
    expect(mockSend).not.toHaveBeenCalled();
  });

  // The same for Complete Job: JobDetail.completeDialog.test.tsx.
  it.each([
    ['cancelled', 'edit_jobs', async () => (await askToCancel()).yes()],
    ['started', 'start_job', async () => { fireEvent.click(screen.getByRole('button', { name: 'Start Job' })); }],
    ['saved', 'save_job', async () => { fireEvent.click(screen.getByRole('button', { name: 'Save Changes' })); }],
  ])('while the job is being %s, neither the button nor Send in an open window can be pressed', async (_what, fn, begin) => {
    await openPage();
    await press();
    const send = within(await theWindow()).getByRole('button', { name: 'Send Pre-Notification' });
    expect(send).toBeEnabled();
    const letGo = hold(fn);
    await act(async () => { await begin(); });
    await waitFor(() => expect(calls(fn)).toHaveLength(1));
    expect(send).toBeDisabled();
    for (const one of screen.getAllByRole('button', { name: 'Send Pre-Notification' })) expect(one).toBeDisabled();
    await letGo();
    expect(calls('record_job_pre_notifications')).toHaveLength(0);
  });

  const steps: Array<[string, 'button' | 'Send', () => () => Promise<void>]> = [
    ['the first look', 'button', () => hold('preview_job_pre_notice')],
    ['the look at Send', 'Send', () => hold('preview_job_pre_notice')],
    ['the recording', 'Send', () => hold('record_job_pre_notifications')],
    ['the last look', 'Send', () => {
      let letGo!: () => Promise<void>;
      db.beforeRecord = () => { letGo = hold('preview_job_pre_notice'); };
      return () => letGo();
    }],
    ['the email', 'Send', () => {
      let letGo!: () => void;
      const gate = new Promise<void>((resolve) => { letGo = resolve; });
      mockSend.mockImplementation(async () => { await gate; return { success: true }; });
      return () => act(async () => { letGo(); });
    }],
    ['the mark', 'Send', () => hold('confirm_job_notification_sent')],
  ];
  it.each(steps)('during %s the form and the buttons that save or change the job are held', async (_what, at, start) => {
    await openPage();
    const held = () => [...['Save Changes', 'Cancel Job', 'Start Job', 'Complete Job'].map((name) => screen.getByRole('button', { name })), screen.getByLabelText('Job Date *')];
    for (const one of held()) expect(one).toBeEnabled();
    if (at === 'Send') await press();
    const letGo = start();
    await (at === 'Send' ? sayYes() : press());
    for (const one of held()) expect(one).toBeDisabled();
    await letGo();
    await (at === 'Send' ? said('Pre-notification sent to 2 customer(s).') : theWindow());
    await waitFor(() => { for (const one of held()) expect(one).toBeEnabled(); });
  });

  const LEFT = 'Job J-0001: the notice was not sent. Open the job and check the list before you send it again.';
  const waits: Array<[string, () => () => void, number]> = [
    ['the wording is read', () => { let go!: () => void; db.templateGate = new Promise((resolve) => { go = resolve; }); return go; }, 0],
    ['the notice is recorded', () => {
      const serve = mockRpc.getMockImplementation()!;
      let go!: () => void;
      const gate = new Promise<void>((resolve) => { go = resolve; });
      mockRpc.mockImplementation((fn: string, args: Record<string, string>) => (fn === 'record_job_pre_notifications' ? gate.then(() => record(args)) : serve(fn, args)));
      return go;
    }, 1],
  ];
  it.each(waits)('leaving the page while %s sends nothing and says so', async (_what, start, recorded) => {
    const router = await openPage();
    await press();
    const go = start();
    await sayYes();
    await act(async () => { await router.navigate('/away'); });
    await act(async () => { go(); });
    await said(LEFT);
    expect(calls('record_job_pre_notifications')).toHaveLength(recorded);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it.each(waits)('an edit typed while %s sends nothing and asks to save first', async (_what, start, recorded) => {
    await openPage();
    await press();
    const go = start();
    await sayYes();
    // The form is held meanwhile, so nobody can type there; this is the check behind it.
    fireEvent.change(screen.getByLabelText('Job Date *'), { target: { value: '2027-01-02' } });
    await act(async () => { go(); });
    await said('Save the job before sending a pre-notification');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(calls('record_job_pre_notifications')).toHaveLength(recorded);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('leaving the page while Send is checking sends nothing and says so', async () => {
    const router = await openPage();
    await press();
    const serve = mockRpc.getMockImplementation()!;
    let land!: () => void;
    mockRpc.mockImplementation((fn: string, args: unknown) => (fn === 'preview_job_pre_notice' ? new Promise((resolve) => { land = () => resolve(preview()); }) : serve(fn, args)));
    await sayYes();
    await act(async () => { await router.navigate('/away'); });
    await act(async () => { land(); });
    await said('Job J-0001: the notice was not sent. Open the job and check the list before you send it again.');
    nothing();
  });
});

describe('a list that changes', () => {
  const changes: Array<[string, () => void, string]> = [
    ['a farm is replaced', () => { db.farms = [jones, smith]; }, 'Jones Farm, Smith Farm. Job date: Dec 30, 2026.'],
    ['a farm is added', () => { db.farms = [jones, west, smith]; }, 'This emails 3 farms'],
    ['the date moves', () => { db.date = '2027-01-02'; }, 'Job date: Jan 2, 2027.'],
    ['an email is taken off file', () => { db.farms = [jones, { ...west, email: null }]; }, 'No email on file, so only recorded: West Farm.'],
  ];

  it.each(changes)('while the window is open: %s', async (_what, change, shows) => {
    await openPage();
    await press();
    await theWindow();
    change();
    await sayYes();
    expect(await theWindow()).toHaveTextContent(CHANGED);
    expect(await theWindow()).toHaveTextContent(shows);
    expect(calls('record_job_pre_notifications')).toHaveLength(0);
    expect(mockSend).not.toHaveBeenCalled();
    await sayYes();
    await said('Pre-notification sent to');
    expect(emailedTo().sort()).toEqual(db.farms.flatMap((f) => f.email ?? []).sort());
  });

  it.each(changes)('between the last look and the recording: %s', async (_what, change, shows) => {
    await openPage();
    await press();
    db.beforeRecord = change;
    await sayYes();
    const again = await theWindow();
    expect(again).toHaveTextContent(CHANGED);
    expect(again).toHaveTextContent(shows);
    // Its lines stay Failed in the log, but this page knows that nothing left.
    expect(again).not.toHaveTextContent('marked Failed');
    expect(mockSend).not.toHaveBeenCalled();
    await sayYes();
    await said('Pre-notification sent to');
    expect(keyOf(1)).not.toBe(keyOf(0));
    expect(emailedTo().sort()).toEqual(db.farms.flatMap((f) => f.email ?? []).sort());
  });

  it('the database part undone between the last look and the recording: no date in the answer, so no email', async () => {
    await openPage();
    await press();
    db.beforeRecord = () => { db.old = true; };
    await sayYes();
    await said("We couldn't check who would be told, so nothing was sent. Try again.");
    expect(calls('record_job_pre_notifications')).toHaveLength(1);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('a list that was another one only at the moment of recording: what was saved is not sent', async () => {
    await openPage();
    await press();
    const serve = mockRpc.getMockImplementation()!;
    mockRpc.mockImplementation(async (fn: string, args: Record<string, string>) => {
      if (fn !== 'record_job_pre_notifications' || calls(fn).length > 1) return serve(fn, args);
      db.farms = [jones, smith];
      const answer = record(args);
      db.farms = [jones, west];
      return answer;
    });
    await sayYes();
    expect(await theWindow()).toHaveTextContent(CHANGED);
    expect(mockSend).not.toHaveBeenCalled();
    await sayYes();
    await said('Pre-notification sent to 2 customer(s).');
    expect(emailedTo()).toEqual(['jones@example.test', 'west@example.test']);
  });

  it('the list empties just before the recording: the reason is given and the key is let go', async () => {
    await openPage();
    await press();
    db.beforeRecord = () => { db.farms = []; };
    await sayYes();
    await said('No field on this job has acres left to spray. Nothing was sent.');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    db.farms = [jones];
    await press();
    await sayYes();
    await said('Pre-notification sent to 1 customer(s).');
    expect(keyOf(1)).not.toBe(keyOf(0));
  });

  it('someone else sent the same farm another notice while the window was open', async () => {
    const theirs = (n: number): Row => ({ id: `t-${n}`, notification_type: 'pre', customer_id: 'c-jones', recipient_email: jones.email, channel: 'email', status: 'sent', sent_at: '2026-12-29T14:00:00Z',
      idempotency_key: `theirs-${n}:c-jones`, created_at: `2026-12-29T14:0${n}:00Z`, customer: { farm_name: 'Jones Farm' }, subject: '', message: '' });
    db.rows = [theirs(1)];
    await openPage();
    await press();
    expect(await theWindow()).toHaveTextContent('Told before, and told again now: Jones Farm.');
    db.rows = [theirs(2), theirs(1)];
    await sayYes();
    expect(await theWindow()).toHaveTextContent('Nothing was sent yet: something changed while this window was open.');
    expect(calls('record_job_pre_notifications')).toHaveLength(0);
  });

  it('only a warning changed while the notice was recorded: nothing is sent, the window shows it, and Send finishes the same try', async () => {
    await openPage();
    await press();
    db.beforeRecord = () => { db.extra = { marked_done: true }; };
    await sayYes();
    expect(await theWindow()).toHaveTextContent('Nothing was sent yet: something changed while this window was open.');
    expect(await theWindow()).toHaveTextContent('The crew marked this job done.');
    expect(mockSend).not.toHaveBeenCalled();
    await sayYes();
    await said('Pre-notification sent to 2 customer(s).');
    expect(keyOf(1)).toBe(keyOf(0));
    expect(db.rows).toHaveLength(2);
  });

  it('only a warning changed: the window says something changed, not that the farms did', async () => {
    await openPage();
    await press();
    db.extra = { marked_done: true };
    await sayYes();
    expect(await theWindow()).toHaveTextContent('Nothing was sent yet: something changed while this window was open.');
    expect(await theWindow()).toHaveTextContent('The crew marked this job done.');
    expect(mockSend).not.toHaveBeenCalled();
  });
});

describe('a try that did not finish', () => {
  it('a lost answer: pressing again finishes the same try, with the same key', async () => {
    db.loseAnswer = true;
    await openPage();
    await press();
    await sayYes();
    await said('Failed to send pre-notification');
    expect(mockSend).not.toHaveBeenCalled();
    await press();
    expect(await theWindow()).toHaveTextContent('The last try from this page did not finish. This finishes it for Jones Farm, West Farm;');
    await sayYes();
    await said('Pre-notification sent to 2 customer(s).');
    expect(keyOf(1)).toBe(keyOf(0));
    expect(db.rows).toHaveLength(2);
  });

  it("Smith's cut-off try, then Jones instead of Smith: finished on the same page, and Smith gets nothing", async () => {
    db.farms = [smith];
    db.loseAnswer = true;
    await openPage();
    await press();
    await sayYes();
    await said('Failed to send pre-notification');
    db.farms = [jones];
    await press();
    expect(await theWindow()).not.toHaveTextContent('did not finish');
    await sayYes();
    await said('Pre-notification sent to 1 customer(s).');
    expect(keyOf(1)).not.toBe(keyOf(0));
    expect(emailedTo()).toEqual(['jones@example.test']);
  });

  it('none of the farms of the first try is left when it is recorded again: a fresh window with a new key', async () => {
    db.farms = [smith];
    db.loseAnswer = true;
    await openPage();
    await press();
    await sayYes();
    await said('Failed to send pre-notification');
    await press();
    db.beforeRecord = () => { db.farms = [jones]; };
    await sayYes();
    expect(await theWindow()).toHaveTextContent(CHANGED);
    expect(await theWindow()).toHaveTextContent('This emails 1 farm with acres still to spray on job J-0001: Jones Farm.');
    expect(mockSend).not.toHaveBeenCalled();
    await sayYes();
    await said('Pre-notification sent to 1 customer(s).');
    expect(keyOf(2)).not.toBe(keyOf(1));
    expect(emailedTo()).toEqual(['jones@example.test']);
  });

  const cutOff = async () => {
    db.loseAnswer = true;
    await openPage();
    await press();
    await sayYes();
    await said('Failed to send pre-notification');
    await press();
  };

  it.each([
    ['the date moves', () => { db.date = '2027-01-02'; }, 'Job date: Jan 2, 2027.'],
    ['a farm is added', () => { db.farms = [jones, west, smith]; }, 'This emails 3 farms'],
  ])('%s just before a cut-off try is recorded again: the server answers with the first list, and nothing is sent on it', async (_what, change, shows) => {
    await cutOff();
    db.beforeRecord = change;
    await sayYes();
    expect(await theWindow()).toHaveTextContent(CHANGED);
    expect(await theWindow()).toHaveTextContent(shows);
    expect(mockSend).not.toHaveBeenCalled();
    await sayYes();
    await said('Pre-notification sent to');
    expect(keyOf(2)).not.toBe(keyOf(1));
  });

  it.each(['IDEMPOTENCY_RESULT_INVALID', 'IDEMPOTENCY_RECEIPT_MISSING'])('%s: the try is given up and a fresh window sends with a new key', async (code) => {
    await cutOff();
    db.refuse = code;
    await sayYes();
    expect(await theWindow()).toHaveTextContent('Nothing was sent yet: the last try cannot be finished. Check the list.');
    await sayYes();
    await said('Pre-notification sent to 2 customer(s).');
    expect(keyOf(2)).not.toBe(keyOf(1));
  });

  const partlySent = async () => {
    mockSend.mockImplementation((email: { to: string }) => (email.to === west.email ? Promise.reject(new Error('no answer')) : Promise.resolve({ success: true })));
    const router = await openPage();
    await press();
    await sayYes();
    await said('1 sent; 1 email(s) failed.');
    return router;
  };

  it.each([['at the button', 'preview'], ['at the last check', 'late'], ['at the log', 'log']])('one farm was emailed, then the check fails %s: "nothing more was sent"', async (_when, what) => {
    await partlySent();
    if (what === 'late') {
      await press();
      db.beforeRecord = () => { mockRpc.mockImplementation((fn: string, args: Record<string, string>) => Promise.resolve(fn === 'record_job_pre_notifications' ? record(args) : { data: null, error: { message: 'down' } })); };
      await sayYes();
    } else {
      Object.assign(db, what === 'log' ? { logDown: true } : { old: true });
      await press();
    }
    await said(what === 'log' ? "We couldn't check previous notices, so nothing more was sent. Try again." : "We couldn't check who would be told, so nothing more was sent. Try again.");
    expect(mockSend).toHaveBeenCalledTimes(2);
  });

  it('one farm was emailed, then the person left before the rest: the message says so', async () => {
    const router = await partlySent();
    await press();
    let letGo!: () => Promise<void>;
    db.beforeRecord = () => { letGo = hold('preview_job_pre_notice'); };
    await sayYes();
    await act(async () => { await router.navigate('/away'); });
    await letGo();
    await said('Job J-0001: the rest of the notice was not sent. Open the job and check the list before you send it again.');
    expect(mockSend).toHaveBeenCalledTimes(2);
  });

  it.each([['the last check fails', false, 'Job J-0001: the notice was not sent. Open the job and check the list before you send it again.'],
    ['the emails went out', true, 'Job J-0001: Pre-notification sent to 2 customer(s).']])('the person left before %s: the message names the job', async (_what, sent, says) => {
    const router = await openPage();
    await press();
    let letGo!: () => void;
    const gate = new Promise<void>((resolve) => { letGo = resolve; });
    if (sent) mockSend.mockImplementation(async () => { await gate; return { success: true }; });
    else {
      db.beforeRecord = () => {
        const serve = mockRpc.getMockImplementation()!;
        mockRpc.mockImplementation((fn: string, args: unknown) => (fn === 'preview_job_pre_notice' ? gate.then(() => ({ data: null, error: { message: 'down' } })) : serve(fn, args)));
      };
    }
    await sayYes();
    await act(async () => { await router.navigate('/away'); });
    mockToast.mockClear();
    await act(async () => { letGo(); });
    await said(says);
    expect(mockSend).toHaveBeenCalledTimes(sent ? 2 : 0);
    expect(mockToast.mock.calls.every(([, text]) => String(text).startsWith('Job J-0001: '))).toBe(true);
  });

  it.each([['at the button', false], ['just before the recording', true]])('one farm was emailed, then the work is finished %s: not "Nothing was sent"', async (_when, late) => {
    await partlySent();
    const finished = () => { db.farms = []; };
    if (late) {
      await press();
      db.beforeRecord = finished;
      await sayYes();
    } else {
      finished();
      await press();
    }
    await said('No field on this job has acres left to spray. Nothing more was sent.');
  });

  it('the wording changed since the try: refused by the server, then a fresh window with a new key', async () => {
    db.loseAnswer = true;
    await openPage();
    await press();
    await sayYes();
    await said('Failed to send pre-notification');
    db.template = 'New words for {{customer}}.';
    await press();
    await sayYes();
    expect(await theWindow()).toHaveTextContent('Nothing was sent yet: the notice changed since the last try. Check the list.');
    expect(mockSend).not.toHaveBeenCalled();
    await sayYes();
    await said('Pre-notification sent to 2 customer(s).');
    expect(keyOf(2)).not.toBe(keyOf(1));
  });

  it('an email that went out but could not be recorded is not called failed, and Send again records it without a second email key', async () => {
    const answer = mockRpc.getMockImplementation()!;
    mockRpc.mockImplementation((fn: string, args: Record<string, string>) => (fn === 'confirm_job_notification_sent' && args.p_notification_id.endsWith(west.id)
      ? Promise.resolve({ data: null, error: { message: 'connection lost' } }) : answer(fn, args)));
    await openPage();
    await press();
    await sayYes();
    await said('1 sent; 1 went out but could not be recorded as sent. Click Send again on this page to record it. Nobody is emailed twice.');
    mockRpc.mockImplementation(answer);
    const first = keyOf(0);
    await press();
    await sayYes();
    await said('Pre-notification sent to 2 customer(s).');
    expect(keyOf(1)).toBe(first);
  });

  it.each([
    ['the recording', 'record', 'The server did not answer in time, so no email was sent. Try again.'],
    ['an email', 'email', '0 sent; 2 got no clear answer and may have gone out. Click Send again on this page to try those emails again. Nobody is emailed twice.'],
  ])('%s without an answer lets the page go, and the next press finishes the same try', async (_what, step, says) => {
    const answer = mockRpc.getMockImplementation()!;
    await openPage();
    await press();
    if (step === 'record') limits.record = 20;
    mockRpc.mockImplementation((fn: string, args: Record<string, string>) => (step === 'record' && fn === 'record_job_pre_notifications' ? new Promise(() => {}) : answer(fn, args)));
    mockSend.mockRejectedValue(new EmailUnconfirmedError('pending'));
    await sayYes();
    await said(says);
    await waitFor(() => expect(screen.getByLabelText('Job Date *')).toBeEnabled());
    limits.record = 5_000;
    mockRpc.mockImplementation(answer);
    mockSend.mockResolvedValue({ success: true });
    const first = keyOf(0);
    await press();
    await sayYes();
    await said('Pre-notification sent to 2 customer(s).');
    expect(keyOf(1)).toBe(first);
  });

  it.each([
    ['the job is cancelled', () => no('JOB_NOT_PRE_NOTIFIABLE: x'), 'changed, so nobody else was emailed. Open the notice again and check the list.', false],
    ['the list cannot be read', () => no('down'), 'the list could not be checked again, so nobody else was emailed. Click Send again to finish.', true],
  ])('after the first email %s: the second farm gets none', async (_what, reply, says, sameTry) => {
    await openPage();
    await press();
    const answer = mockRpc.getMockImplementation()!;
    mockSend.mockImplementationOnce(async () => {
      mockRpc.mockImplementation((fn: string, args: Record<string, string>) => (fn === 'preview_job_pre_notice' ? Promise.resolve(reply()) : answer(fn, args)));
      return { success: true };
    });
    await sayYes();
    await said(says);
    expect(mockToast.mock.calls.map(([, text]) => String(text)).join()).toContain('1 sent');
    expect(mockSend).toHaveBeenCalledTimes(1);
    mockRpc.mockImplementation(answer);
    await press();
    await sayYes();
    await waitFor(() => expect(calls('record_job_pre_notifications')).toHaveLength(2));
    expect(keyOf(1) === keyOf(0)).toBe(sameTry);
  });

  it('an email that went out but could not be recorded is recorded at the next press, also when the list changed meanwhile', async () => {
    await openPage();
    await press();
    const answer = mockRpc.getMockImplementation()!;
    mockRpc.mockImplementation((fn: string, args: Record<string, string>) => (fn === 'confirm_job_notification_sent' ? Promise.resolve(no('PAGE_ACCESS_DENIED: off')) : answer(fn, args)));
    await sayYes();
    await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByLabelText('Job Date *')).toBeEnabled());
    mockRpc.mockImplementation(answer);
    mockRpc.mockClear();
    db.date = '2026-12-16';
    await press();
    await theWindow();
    expect(calls('confirm_job_notification_sent')).toHaveLength(2);
    expect(mockSend).toHaveBeenCalledTimes(2);
  });

  it('one farm was emailed and one was not, then the list changed: the first is named as told, the other as unsure', async () => {
    mockSend.mockImplementation((email: { to: string }) => (email.to === west.email ? Promise.reject(new Error('no answer')) : Promise.resolve({ success: true })));
    await openPage();
    await press();
    await sayYes();
    await said('1 sent; 1 email(s) failed.');
    await press();
    await theWindow();
    db.date = '2027-01-02';
    await sayYes();
    const again = await theWindow();
    expect(again).toHaveTextContent("Nothing more was sent: the farms or the job's date changed.");
    expect(again).toHaveTextContent('Told before, and told again now: Jones Farm.');
    expect(again).toHaveTextContent('An earlier try to West Farm is marked Failed, but its email may have gone out. Check with them first.');
    expect(emailedTo()).toEqual(['jones@example.test', 'west@example.test']);
  });
});
