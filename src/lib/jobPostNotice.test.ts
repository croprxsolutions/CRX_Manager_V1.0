// One try at the after-spraying notice, and what the person is told about it. Invented data only.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), sendEmail: vi.fn(), capture: vi.fn() }));
vi.mock('./db', async (orig) => ({ ...(await orig<Record<string, unknown>>()), supabase: { rpc: m.rpc, from: m.from } }));
vi.mock('./emailService', async (orig) => ({ ...(await orig<Record<string, unknown>>()), sendEmail: m.sendEmail }));
vi.mock('./sentry', () => ({ Sentry: { captureException: m.capture, captureMessage: vi.fn(), addBreadcrumb: vi.fn() } }));

import { EmailUnconfirmedError } from './emailService';
import {
  endOfNotice, jobTakesNotice, noticeJobOf, noticeRef, readNoticeFarms, readNoticeLog, readNoticeTemplate, sendJobPostNotice, stopOfNotice, takeAlong,
  type NoticeJob, type NoticeTry, type Unmarked,
} from './jobPostNotice';
import type { NoticeFarm } from './postNotification';

const PAGE_OFF = { code: 'P0001', message: 'PAGE_ACCESS_DENIED: jobs, field-invoices' };
const farm = (n: string, over: Record<string, unknown> = {}) => ({ notification_id: `n-${n}`, customer_id: `c-${n}`, farm_name: `Farm ${n}`,
  email: `${n}@example.test`, has_email: true, email_idempotency_key: `key:c-${n}`, spray_day: n === 'A' ? '2026-12-28' : '2026-12-26', field_ids: null, ...over });
const listed = (n: string, over: Record<string, unknown> = {}) => ({ customer_id: `c-${n}`, farm_name: `Farm ${n}`, account_number: null,
  spray_day: n === 'A' ? '2026-12-28' : '2026-12-26', day_source: 'spray_record', has_email: true, field_ids: null, ...over });
const confirmed = (n: string, over: Partial<NoticeFarm> = {}): NoticeFarm => ({ customerId: `c-${n}`, name: `Farm ${n}`,
  day: n === 'A' ? '2026-12-28' : '2026-12-26', account: null, dayOnRecord: true, hasEmail: true, fieldIds: null, ...over });
const SAVED = { subject: 'Sprayed {{job_date}}', body: 'Hi {{customer}}, job {{job_number}} was sprayed {{job_date}}.' };
const row = (id: string, over: Record<string, unknown> = {}) => ({ id, notification_type: 'post', customer_id: 'c-X', status: 'failed', ...over });
let farms: unknown[];
let preview: () => unknown;
let logRows: unknown[];
let log: () => unknown;
let recorded: unknown;
let mark: (id: string) => unknown;
const calls = (fn: string) => m.rpc.mock.calls.filter(([name]) => name === fn);
const run = (over: Partial<NoticeTry> = {}) => sendJobPostNotice({ jobId: 'job-1', key: 'key', performedBy: 'me', unmarked: [], onlyMark: false,
  jobNumber: 'J-1', farms: [confirmed('A'), confirmed('B')], template: SAVED, rows: [], ...over });

beforeEach(() => {
  vi.clearAllMocks();
  recorded = { data: { success: true, recipients_with_email: 2, recipients_without_email: 0, recipients: [farm('A'), farm('B')] }, error: null };
  mark = () => ({ data: { success: true }, error: null });
  farms = [listed('A'), listed('B')];
  preview = () => ({ data: { job_id: 'job-1', farms }, error: null });
  logRows = [row('n-A'), row('n-B')];
  log = () => ({ data: logRows, error: null, count: logRows.length });
  m.rpc.mockImplementation(async (fn: string, args: { p_notification_id: string }) => (fn === 'record_job_post_notifications' ? recorded
    : fn === 'preview_job_post_notice' ? preview() : mark(args.p_notification_id)));
  m.from.mockImplementation(() => {
    const chain: Record<string, unknown> = { maybeSingle: async () => ({ data: null, error: null }), range: async () => log() };
    for (const same of ['select', 'eq', 'order']) chain[same] = () => chain;
    return chain;
  });
  m.sendEmail.mockResolvedValue({ success: true });
});

describe('sendJobPostNotice', () => {
  it('each farm: its address, its key, its own name and day in the saved wording, and the same text in its log line', async () => {
    expect(await run()).toMatchObject({ sent: 2, already: 0, unmarked: [], failed: [], unconfirmed: [], untried: [], stopped: null });
    expect(m.sendEmail.mock.calls.map(([p]) => [p.to, p.customer_id, p.idempotency_key, p.subject])).toEqual([
      ['A@example.test', 'c-A', 'key:c-A', 'Sprayed 2026-12-28'], ['B@example.test', 'c-B', 'key:c-B', 'Sprayed 2026-12-26']]);
    expect(m.sendEmail.mock.calls[0][0].html).toContain('Hi Farm A, job J-1 was sprayed 2026-12-28.');
    expect(m.sendEmail.mock.calls[1][0].html).toContain('Hi Farm B, job J-1 was sprayed 2026-12-26.');
    expect(calls('confirm_job_notification_sent').map(([, a]) => [a.p_notification_id, a.p_subject, a.p_message])).toEqual([
      ['n-A', 'Sprayed 2026-12-28', 'Hi Farm A, job J-1 was sprayed 2026-12-28.'], ['n-B', 'Sprayed 2026-12-26', 'Hi Farm B, job J-1 was sprayed 2026-12-26.']]);
  });

  it('the text saved first names no farm and carries the ref of the list and the wording', async () => {
    await run();
    const [, args] = calls('record_job_post_notifications')[0];
    expect(args.p_subject).toBe('Spraying notice for job J-1');
    expect(args.p_message).toMatch(/^Spraying notice for job J-1\. Each farm's own text is saved when its email goes out\. Ref [0-9a-f]{8}$/);
    const list = [confirmed('A'), confirmed('B')];
    const ref = noticeRef(list, SAVED);
    expect(args.p_message).toContain(`Ref ${ref}`);
    expect(noticeRef([...list].reverse(), SAVED)).toBe(ref);
    for (const other of [[confirmed('A')], [confirmed('A'), confirmed('C')], [confirmed('A'), confirmed('B', { day: '2026-12-27' })], [confirmed('A'), confirmed('B', { hasEmail: false })]]) {
      expect(noticeRef(other, SAVED)).not.toBe(ref);
    }
    expect(noticeRef(list, { ...SAVED, body: 'New' })).not.toBe(ref);
  });

  it.each<[string, Array<Record<string, unknown>>]>([
    ['another day', [farm('A'), farm('B', { spray_day: '2026-12-27' })]],
    ['no day, as from an older database', [farm('A'), farm('B', { spray_day: undefined })]],
    ['another farm', [farm('A'), farm('C', { spray_day: '2026-12-26' })]],
    ['one farm more', [farm('A'), farm('B'), farm('C')]],
    ['one farm less', [farm('A')]],
    ['an address that is gone', [farm('A'), farm('B', { has_email: false, email: null })]],
  ])('the saved list has %s: nobody is emailed', async (_what, recipients) => {
    recorded = { data: { recipients_with_email: 2, recipients_without_email: 0, recipients }, error: null };
    const outcome = await run();
    expect(outcome).toMatchObject({ sent: 0, stopped: 'recorded' });
    expect(outcome.untried[0]).toBe('Farm A');
    expect(m.sendEmail).not.toHaveBeenCalled();
  });

  const NOW: Array<[string, () => void]> = [
    ['a day', () => { farms = [listed('A'), listed('B', { spray_day: '2026-12-27' })]; }],
    ['a farm', () => { farms = [listed('A')]; }],
    ['a name', () => { farms = [listed('A'), listed('B', { farm_name: 'Farm Z' })]; }],
    ['an address', () => { farms = [listed('A'), listed('B', { has_email: false })]; }],
    ['a correction that opened', () => { preview = () => ({ data: null, error: { code: 'P0001', message: 'APPLICATION_RECORD_BEING_CORRECTED: x' } }); }],
    ['a notice somebody else sent', () => { logRows = [row('theirs'), ...logRows]; }],
  ];
  it.each(NOW)('%s changed after the first email: the rest is stopped and named', async (_what, change) => {
    m.sendEmail.mockImplementationOnce(async () => { change(); return { success: true }; });
    const outcome = await run();
    expect(outcome).toMatchObject({ sent: 1, untried: ['Farm B'], stopped: 'changed' });
    expect(m.sendEmail).toHaveBeenCalledTimes(1);
    expect(endOfNotice(outcome)).toMatchObject({ tone: 'error', next: 'open', message: '1 sent. Not tried: Farm B, because the list changed.' });
  });
  it.each(NOW)('%s changed while the list was being saved: nobody is emailed', async (_what, change) => {
    const saved = recorded;
    recorded = new Promise((resolve) => { setTimeout(() => { change(); resolve(saved); }, 0); });
    expect(await run()).toMatchObject({ sent: 0, untried: ['Farm A', 'Farm B'], stopped: 'changed' });
    expect(m.sendEmail).not.toHaveBeenCalled();
  });
  it('rows known at the confirmation, and notices from before spraying, do not stop it', async () => {
    logRows = [row('old', { status: 'sent' }), row('before', { notification_type: 'pre' }), ...logRows];
    expect(await run({ rows: [row('old', { status: 'sent' })] as unknown as NoticeTry['rows'] })).toMatchObject({ sent: 2, stopped: null });
  });
  it('a row of somebody else that goes from Failed to Sent stops it, like a new one; our own rows do not', async () => {
    const theirs = { rows: [row('theirs')] as unknown as NoticeTry['rows'] };
    logRows = [row('theirs'), row('n-A'), row('n-B')];
    m.sendEmail.mockImplementationOnce(async () => { logRows = [row('theirs'), row('n-A', { status: 'sent' }), row('n-B')]; return { success: true }; });
    expect(await run(theirs)).toMatchObject({ sent: 2, stopped: null });
    m.sendEmail.mockClear();
    logRows = [row('theirs', { status: 'sent' }), row('n-A'), row('n-B')];
    expect(await run(theirs)).toMatchObject({ sent: 0, untried: ['Farm A', 'Farm B'], stopped: 'changed' });
    expect(m.sendEmail).not.toHaveBeenCalled();
  });
  it.each<[string, () => void]>([
    ['the list', () => { preview = () => ({ data: null, error: { message: 'down' } }); }],
    ['the log', () => { log = () => ({ data: null, error: { message: 'down' }, count: null }); }],
    ['the log, without an error,', () => { log = () => ({ data: null, error: null, count: null }); }],
  ])('%s cannot be read again: the rest waits, and the reason is said', async (_what, change) => {
    m.sendEmail.mockImplementationOnce(async () => { change(); return { success: true }; });
    const outcome = await run();
    expect(outcome).toMatchObject({ sent: 1, untried: ['Farm B'], stopped: 'unread' });
    expect(endOfNotice(outcome).message).toBe('1 sent. Not tried: Farm B, because the list could not be checked again.');
  });

  it('a farm this try already told is not sent to the email service again, whatever its address is now', async () => {
    const known = { rows: [row('n-A', { status: 'sent' }), row('n-B')] as unknown as NoticeTry['rows'] };
    logRows = [...known.rows];
    const outcome = await run(known);
    expect(m.sendEmail.mock.calls.map(([p]) => p.to)).toEqual(['B@example.test']);
    expect(outcome).toMatchObject({ sent: 1, already: 1, failed: [] });
    // Also when the rest is stopped: it was told, so it is not called untried.
    logRows = [row('theirs'), ...logRows];
    const stopped = await run(known);
    expect(stopped).toMatchObject({ sent: 0, already: 1, untried: ['Farm B'], stopped: 'changed' });
    expect(stopped.reached).toEqual(new Set(['c-A']));
    // Nobody is left to email, so there is nothing to stop and no new list to show.
    const all = [row('n-A', { status: 'sent' }), row('n-B', { status: 'sent' })];
    logRows = [row('theirs'), ...all];
    expect(await run({ rows: all as unknown as NoticeTry['rows'] })).toMatchObject({ already: 2, untried: [], stopped: null });
  });

  it('its line turned Sent only in the last look: the email service is not asked', async () => {
    logRows = [row('n-A', { status: 'sent' }), row('n-B')];
    expect(await run({ rows: [row('n-A'), row('n-B')] as unknown as NoticeTry['rows'] })).toMatchObject({ sent: 1, already: 1, untried: [], stopped: null });
    expect(m.sendEmail.mock.calls.map(([p]) => p.to)).toEqual(['B@example.test']);
  });

  it('an email that went out but could not be marked is tried again at the marking only, and is never called failed', async () => {
    mark = (id) => (id === 'n-A' ? { data: null, error: { message: 'down' } } : { data: { success: true }, error: null });
    const outcome = await run();
    expect(outcome).toMatchObject({ sent: 1, unmarked: [{ notificationId: 'n-A' }], failed: [], unconfirmed: [] });
    expect(m.sendEmail).toHaveBeenCalledTimes(2);
    expect(calls('confirm_job_notification_sent').filter(([, a]) => a.p_notification_id === 'n-A')).toHaveLength(3);
    expect(endOfNotice(outcome)).toEqual({ tone: 'error', next: 'open', message: '1 sent. The email went out to Farm A but could not be recorded as sent. Press Send again on this page to record it; they will not be emailed twice.' });
    // The page that could finish it is gone.
    expect(endOfNotice(outcome, false).message).toBe('1 sent. The email went out to Farm A but could not be recorded as sent. Open the job or its invoice and check the notice list before sending again.');
  });

  it('a marking that works on the second try is an ordinary send', async () => {
    let tries = 0;
    mark = () => (++tries === 1 ? { data: null, error: { message: 'down' } } : { data: { success: true }, error: null });
    expect(await run()).toMatchObject({ sent: 2, unmarked: [] });
    expect(m.sendEmail).toHaveBeenCalledTimes(2);
  });

  it('a page refusal stops the emails that had not started, whether the email or the marking was refused', async () => {
    m.sendEmail.mockRejectedValueOnce(new Error(PAGE_OFF.message));
    const refused = await run();
    expect(refused).toMatchObject({ sent: 0, failed: ['Farm A'], untried: ['Farm B'] });
    expect(m.sendEmail).toHaveBeenCalledTimes(1);
    expect(endOfNotice(refused).message).toBe('0 sent. The email service would not send to Farm A. Call them. Not tried: Farm B. You do not have access to this page. Ask an administrator if you need access');

    m.sendEmail.mockClear();
    m.rpc.mockClear();
    mark = () => ({ data: null, error: PAGE_OFF });
    const unmarked = await run();
    expect(unmarked).toMatchObject({ unmarked: [{ notificationId: 'n-A' }], untried: ['Farm B'], failed: [] });
    expect(m.sendEmail).toHaveBeenCalledTimes(1);
    expect(calls('confirm_job_notification_sent')).toHaveLength(1); // a refusal is an answer
    expect(endOfNotice(unmarked).message).not.toContain('Press Send again');
  });

  it('an ordinary failure of one farm does not stop the next', async () => {
    m.sendEmail.mockRejectedValueOnce(new Error('bounced'));
    expect(await run()).toMatchObject({ sent: 1, failed: ['Farm A'], untried: [] });
  });

  it('an answer that does not say the email went out is a failure and is not marked', async () => {
    m.sendEmail.mockResolvedValue({ success: false });
    expect(await run()).toMatchObject({ sent: 0, failed: ['Farm A', 'Farm B'] });
    expect(calls('confirm_job_notification_sent')).toHaveLength(0);
  });

  it('an email the service had already sent is marked without a text, and reported apart from new ones', async () => {
    m.sendEmail.mockResolvedValueOnce({ success: true, deduplicated: true });
    const outcome = await run();
    expect(outcome).toMatchObject({ sent: 1, already: 1 });
    expect(calls('confirm_job_notification_sent').map(([, a]) => [a.p_notification_id, a.p_subject, a.p_message])).toEqual([
      ['n-A', undefined, undefined], ['n-B', 'Sprayed 2026-12-26', 'Hi Farm B, job J-1 was sprayed 2026-12-26.']]);
    expect(endOfNotice(outcome)).toEqual({ tone: 'success', next: 'done',
      message: 'Post-notification sent to 1 customer(s). 1 had already been emailed by the earlier try and got no second one.' });
  });

  it('a farm without the server key gets no email', async () => {
    recorded = { data: { recipients_with_email: 1, recipients_without_email: 0, recipients: [farm('A', { email_idempotency_key: null })] }, error: null };
    farms = [listed('A')];
    logRows = [row('n-A')];
    expect(await run({ farms: [confirmed('A')] })).toMatchObject({ failed: ['Farm A'] });
    expect(m.sendEmail).not.toHaveBeenCalled();
  });

  it('an email without a definite answer is not a failed one: the farm is named, with what to do', async () => {
    m.sendEmail.mockRejectedValueOnce(new EmailUnconfirmedError('pending')).mockRejectedValueOnce(new Error('Customer has no email on file'));
    const outcome = await run();
    expect(outcome).toMatchObject({ sent: 0, unconfirmed: ['Farm A'], failed: ['Farm B'] });
    expect(endOfNotice(outcome)).toMatchObject({ tone: 'error', next: 'open',
      message: '0 sent. The email service would not send to Farm B. Call them, or fix it and press Send again on this page. We could not confirm the email to Farm A. It may have gone out. Check with them before sending again.' });
    expect(calls('confirm_job_notification_sent')).toHaveLength(0);
  });

  it('an email service that never answers is not waited for past its limit, and counts as may have gone out', async () => {
    vi.useFakeTimers();
    try {
      m.sendEmail.mockReturnValueOnce(new Promise(() => {}));
      const outcome = run();
      await vi.advanceTimersByTimeAsync(31_000);
      expect(m.sendEmail).toHaveBeenCalledTimes(1); // the service itself may take 30 seconds
      await vi.advanceTimersByTimeAsync(15_000);
      expect(await outcome).toMatchObject({ sent: 1, unconfirmed: ['Farm A'], failed: [] });
    } finally { vi.useRealTimers(); }
  });

  it('a recording and a marking that never answer end too', async () => {
    vi.useFakeTimers();
    try {
      mark = () => new Promise(() => {});
      const unmarked = run();
      await vi.advanceTimersByTimeAsync(80_000);
      expect((await unmarked).unmarked).toHaveLength(2);
      recorded = new Promise(() => {});
      const lost = run().catch((e: unknown) => stopOfNotice(e));
      await vi.advanceTimersByTimeAsync(31_000);
      expect(await lost).toMatchObject({ next: 'open', message: 'The server did not answer in time. Press Send again on this page to finish this notice.' });
      const left = run().catch((e: unknown) => stopOfNotice(e, false));
      await vi.advanceTimersByTimeAsync(31_000);
      expect(await left).toMatchObject({ message: 'The server did not answer in time. Open the job or its invoice and check the notice list before sending again.' });
    } finally { vi.useRealTimers(); }
  });

  const owed: Unmarked = { notificationId: 'n-A', customerId: 'c-A', farm: 'Farm A', text: { subject: 'S', body: 'B' }, email: 'A@example.test' };
  it('an email that is out is only marked by the next press, so a changed address cannot stand in the way', async () => {
    const outcome = await run({ unmarked: [owed], onlyMark: true });
    expect(outcome).toMatchObject({ sent: 0, already: 1, unmarked: [] });
    expect(calls('record_job_post_notifications')).toHaveLength(0);
    expect(m.sendEmail).not.toHaveBeenCalled();
    expect(calls('confirm_job_notification_sent')[0][1]).toMatchObject({ p_notification_id: 'n-A', p_subject: 'S', p_message: 'B' });
    expect(endOfNotice(outcome)).toEqual({ tone: 'success', next: 'done', message: 'No new email was needed: 1 had already been emailed by the earlier try and got no second one.' });
  });
  it('with another farm still open, only that farm is emailed, and the two results are kept apart', async () => {
    m.sendEmail.mockRejectedValueOnce(new Error('refused'));
    const outcome = await run({ unmarked: [owed] });
    expect(m.sendEmail.mock.calls.map(([p]) => p.to)).toEqual(['B@example.test']);
    expect(calls('confirm_job_notification_sent').map(([, a]) => a.p_notification_id)).toEqual(['n-A']); // its one line, once
    expect(endOfNotice(outcome).message).toBe('0 sent. 1 had already been emailed by the earlier try and got no second one. The email service would not send to Farm B. Call them, or fix it and press Send again on this page.');
  });

  it('an email that is out from a try with another list: its line is marked, that farm gets no second one, and its new line is marked without a text', async () => {
    const before: Unmarked = { ...owed, notificationId: 'old-A' };
    logRows = [row('old-A', { status: 'sent' }), ...logRows];
    const outcome = await run({ unmarked: [before], rows: [row('old-A')] as unknown as NoticeTry['rows'] });
    expect(calls('confirm_job_notification_sent').map(([, a]) => [a.p_notification_id, a.p_message])).toEqual([
      ['old-A', 'B'], ['n-A', undefined], ['n-B', 'Hi Farm B, job J-1 was sprayed 2026-12-26.']]);
    expect(m.sendEmail.mock.calls.map(([p]) => p.to)).toEqual(['B@example.test']);
    expect(outcome).toMatchObject({ sent: 1, already: 1, unmarked: [], stopped: null });
    // Still not marked: both lines stay owed, and the farm is named once.
    mark = (id) => (id === 'n-B' ? { data: { success: true }, error: null } : { data: null, error: { message: 'down' } });
    const again = await run({ unmarked: [before], rows: [row('old-A', { status: 'sent' })] as unknown as NoticeTry['rows'] });
    expect(again.unmarked.map((one) => one.notificationId)).toEqual(['old-A', 'n-A']);
    expect(again.reached).toEqual(new Set(['c-A', 'c-B'])); // three lines, two farms
    expect(endOfNotice(again).message).toContain('The email went out to Farm A but could not be recorded as sent.');
    mark = () => ({ data: { success: true }, error: null });
    expect(await run({ unmarked: again.unmarked, onlyMark: true })).toMatchObject({ already: 1, withEmail: 1, unmarked: [] });
  });

  it('an email that went to an address that was corrected since: its old line is marked, and the new address gets its own email', async () => {
    const before: Unmarked = { ...owed, notificationId: 'old-A', email: 'wrong@example.test' };
    logRows = [row('old-A', { status: 'sent' }), ...logRows];
    const rows = [row('old-A')] as unknown as NoticeTry['rows'];
    const outcome = await run({ unmarked: [before], rows });
    expect(m.sendEmail.mock.calls.map(([p]) => p.to)).toEqual(['A@example.test', 'B@example.test']);
    expect(calls('confirm_job_notification_sent').map(([, a]) => a.p_notification_id)).toEqual(['old-A', 'n-A', 'n-B']);
    expect(outcome.reached).toEqual(new Set(['c-A', 'c-B']));
    // Refused: only the wrong address has it, so the farm does not count as reached.
    m.sendEmail.mockClear();
    m.sendEmail.mockRejectedValueOnce(new Error('refused'));
    const refused = await run({ unmarked: [before], rows });
    expect(refused).toMatchObject({ failed: ['Farm A'] });
    expect(refused.reached).toEqual(new Set(['c-B']));
    // Capitals and spaces are not another address.
    m.sendEmail.mockClear();
    await run({ unmarked: [{ ...before, email: ' a@EXAMPLE.test ' }], rows });
    expect(m.sendEmail.mock.calls.map(([p]) => p.to)).toEqual(['B@example.test']);
  });

  it('an email that is out no longer says what its farm is told: its line is marked, and the farm gets an ordinary new email', async () => {
    const [now, list] = [{ subject: 'Sprayed 2026-12-28', body: 'Hi Farm A, job J-1 was sprayed 2026-12-28.' }, [confirmed('A'), confirmed('B')]];
    const along = (text: Unmarked['text'], farms = list, template = SAVED) => takeAlong([{ ...owed, notificationId: 'old-A', text }], farms, 'J-1', template)[0].outdated;
    expect(along(now)).toBe(false);
    expect(along(now, [confirmed('A', { day: '2026-12-29' })])).toBe(true);
    expect(along(now, list, { ...SAVED, subject: 'New' })).toBe(true);
    expect(along(null)).toBe(true); // what it said is not known here
    expect(along(now, [confirmed('A'), confirmed('B', { day: '2026-12-29' })])).toBe(false); // only the other farm changed
    expect(along(now, [confirmed('B')])).toBe(false); // not told any more

    const before: Unmarked = { ...owed, notificationId: 'old-A', outdated: true };
    logRows = [row('old-A', { status: 'sent' }), ...logRows];
    const outcome = await run({ unmarked: [before], rows: [row('old-A')] as unknown as NoticeTry['rows'] });
    expect(m.sendEmail.mock.calls.map(([p]) => p.to)).toEqual(['A@example.test', 'B@example.test']);
    expect(calls('confirm_job_notification_sent').map(([, a]) => [a.p_notification_id, a.p_message])).toEqual([
      ['old-A', 'B'], ['n-A', now.body], ['n-B', 'Hi Farm B, job J-1 was sprayed 2026-12-26.']]);
    expect(outcome).toMatchObject({ sent: 2, already: 0, unmarked: [] });
    expect(outcome.reached.size).toBe(2);
    // Refused: the farm has only the old email, so it does not count as reached.
    m.sendEmail.mockRejectedValueOnce(new Error('refused'));
    const refused = await run({ unmarked: [before], rows: [row('old-A')] as unknown as NoticeTry['rows'] });
    expect(refused).toMatchObject({ sent: 1, failed: ['Farm A'] });
    expect(refused.reached).toEqual(new Set(['c-B']));
  });

  it('the wording cannot be read', async () => {
    m.from.mockReturnValueOnce({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: 'down' } }) }) }) });
    await expect(readNoticeTemplate()).rejects.toThrow('Could not load the post-notification message: down');
  });
});

describe('who would be told', () => {
  it('is read as the server lists it; an account number only where it gives one, and whether the day is on record', async () => {
    farms = [listed('A', { account_number: '1042', day_source: 'job_date' }), listed('B', { has_email: false, day_source: 'job_start' })];
    expect(await readNoticeFarms('job-1')).toEqual([confirmed('A', { account: '1042', dayOnRecord: false }), confirmed('B', { hasEmail: false, dayOnRecord: false })]);
    farms = [];
    expect(await readNoticeFarms('job-1')).toEqual([]);
  });
  const UNKNOWN = "We couldn't check who would be told, so nothing was sent. Try again.";
  it.each<[string, () => unknown, string]>([
    ['a database without the list', () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.preview_job_post_notice' } }), UNKNOWN],
    ['no answer', () => ({ data: null, error: null }), UNKNOWN],
    ['an answer without farms', () => ({ data: {}, error: null }), UNKNOWN],
    ['a farm without a day', () => ({ data: { farms: [listed('A', { spray_day: null })] }, error: null }), UNKNOWN],
    ['a timestamp for a day', () => ({ data: { farms: [listed('A', { spray_day: '2026-12-28T00:00:00Z' })] }, error: null }), UNKNOWN],
    ['a day from somewhere unknown', () => ({ data: { farms: [listed('A', { day_source: 'other' })] }, error: null }), UNKNOWN],
    ['an open correction', () => ({ data: null, error: { message: 'APPLICATION_RECORD_BEING_CORRECTED: x' } }), "Nothing was sent. This job's spray record is being corrected. Finish the correction, then send the notice."],
    ['a page switched off', () => ({ data: null, error: PAGE_OFF }), 'You do not have access to this page. Ask an administrator if you need access'],
  ])('%s sends nothing and says so', async (_what, answer, says) => {
    preview = answer;
    await expect(readNoticeFarms('job-1')).rejects.toThrow(says);
  });
  it('a log answer without a list is not an empty log, and one that never comes ends', async () => {
    log = () => ({ data: null, error: null, count: null });
    await expect(readNoticeLog('job-1')).rejects.toBeTruthy();
    vi.useFakeTimers();
    try {
      log = () => new Promise(() => {});
      const read = readNoticeLog('job-1').catch((e: Error) => e.message);
      await vi.advanceTimersByTimeAsync(21_000);
      expect(await read).toBe('No answer in time');
    } finally { vi.useRealTimers(); }
  });
});

describe('stopOfNotice', () => {
  const refusedWith = async (message: string, over: Record<string, unknown> = {}) => {
    recorded = { data: null, error: { code: 'P0001', message, ...over } };
    return stopOfNotice(await run().catch((e: unknown) => e));
  };
  it.each([
    ['NO_RECIPIENTS: no customer on this job had acres sprayed on its spray record. Nothing was sent.', 'No customer on this job had acres sprayed on its spray record. Nothing was sent.', 'done'],
    ['APPLICATION_RECORD_BEING_CORRECTED: x', "Nothing was sent. This job's spray record is being corrected. Finish the correction, then send the notice.", 'same'],
    ['JOB_NOT_POST_NOTIFIABLE: x', 'A post-notification can only be sent on a completed or invoiced job.', 'same'],
    ['INSUFFICIENT_ROLE: x', 'Only admin or sales can send notifications.', 'same'],
    [PAGE_OFF.message, 'You do not have access to this page. Ask an administrator if you need access', 'same'],
    ['connection lost', 'Failed to send post-notification', 'open'],
  ])('%s', async (message, says, next) => {
    expect(await refusedWith(message)).toMatchObject({ tone: 'error', message: says, next });
  });
  // As check_idempotency_intent raises it (20260811130000): the bare code, 22023, and the first try's saved result as the detail.
  it('the same key with another list or wording: that try is over', async () => {
    const details = JSON.stringify({ operation: 'record_job_post_notifications', result: { success: true, recipients: [farm('A')] } });
    expect(await refusedWith('IDEMPOTENCY_INTENT_MISMATCH', { code: '22023', details, hint: null })).toMatchObject({ tone: 'error', next: 'done',
      message: 'Nothing more was sent: the list or the wording changed since the last try. Press Send again to see the new list and who was already told.' });
    expect(m.sendEmail).not.toHaveBeenCalled();
  });
});

describe('which invoices and jobs', () => {
  const invoice = { invoice_type: 'field_application', job_id: 'job-1', blend_ticket_id: null, status: 'draft', deleted_at: null };
  it.each<[string, Record<string, unknown>, string | null]>([
    ...['draft', 'unposted', 'posted', 'overdue', 'paid'].map((status): [string, Record<string, unknown>, string] => [status, { status }, 'job-1']),
    ['voided', { status: 'voided' }, null], ['cancelled', { status: 'cancelled' }, null], ['a status not known here', { status: 'other' }, null],
    ['a split draft', { status: 'draft', field_app_billing_set_id: 's' }, null], ['a split sent back to unposted', { status: 'unposted', field_app_billing_set_id: 's' }, null],
    ['a posted split', { status: 'posted', field_app_billing_set_id: 's' }, 'job-1'], ['deleted', { deleted_at: '2026-12-01' }, null], ['no job', { job_id: null }, null], ['blend ticket', { blend_ticket_id: 'b' }, null],
    ['chemical sale', { invoice_type: 'chemical_sale' }, null], ['credit', { invoice_type: 'credit_memo' }, null],
  ])('an invoice that is %s', (_what, over, job) => { expect(noticeJobOf({ ...invoice, ...over })).toBe(job); });

  const job: NoticeJob = { jobNumber: 'J-1', status: 'completed', jobDate: '2026-12-01', customerId: 'c', endedUnsprayed: false, deleted: false };
  it.each([
    ['completed', {}, true], ['invoiced', { status: 'invoiced' }, true], ['in progress', { status: 'in_progress' }, false],
    ['ended unsprayed', { endedUnsprayed: true }, false], ['deleted', { deleted: true }, false],
  ])('a job that is %s', (_what, over, takes) => { expect(jobTakesNotice({ ...job, ...over })).toBe(takes); });
  it('a job that could not be found takes none', () => { expect(jobTakesNotice(null)).toBe(false); });
});
