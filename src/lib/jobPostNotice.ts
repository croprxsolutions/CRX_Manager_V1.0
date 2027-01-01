/**
 * The after-spraying notice, sent from the job page and from the job's invoice. Contracts: docs/plans/2026-12-29-notice-from-invoice-
 * CONTRACT.md and 2026-12-29-notice-farms-and-days-CONTRACT.md. The server decides who is told and each farm's own spray day; a screen
 * only names the job. This module sends one try and says truthfully how it ended.
 */
import { assertRpcResult, hasRpcCode, RpcErrorCodes, supabase } from './db';
import { EmailUnconfirmedError, sendEmail, type SendEmailParams, type SendEmailResult } from './emailService';
import { fingerprintIntentPayload } from './idempotency';
import { fetchAllRows, pageWithList } from './pagedRead';
import { pageRefusal } from './pageRefusal';
import {
  buildPostNotificationEmailPayload, farmLabel, parsePostNotificationTemplate, postNoticeRefusal, renderPostNotification,
  type BilledFarm, type NoticeFarm, type PostNotificationTemplate,
} from './postNotification';
import { Sentry } from './sentry';
import { toSentryError } from './sentryError';
import type { JobNotification } from '../types';

/** The saved job, as far as its notice goes. */
export interface NoticeJob { jobNumber: string; status: string; jobDate: string; customerId: string | null; endedUnsprayed: boolean; deleted: boolean }
export async function readNoticeJob(jobId: string): Promise<NoticeJob | null> {
  const { data, error } = await supabase.from('jobs').select('job_number, status, job_date, customer_id, field_ended_unsprayed_at, deleted_at').eq('id', jobId).maybeSingle();
  if (error) throw error;
  return data && {
    jobNumber: data.job_number, status: data.status, jobDate: data.job_date, customerId: data.customer_id,
    endedUnsprayed: data.field_ended_unsprayed_at != null, deleted: data.deleted_at != null,
  };
}
/** The job page's own rule for the button: the work happened, and something was sprayed. */
export const jobTakesNotice = (job: NoticeJob | null): job is NoticeJob =>
  !!job && !job.deleted && !job.endedUnsprayed && (job.status === 'completed' || job.status === 'invoiced');

/** What the notice stands on in the job as it was just read. stamp changes when one of them does. billed: the invoice's farm, from an invoice. */
export interface NoticeGround { stamp: string; jobNumber: string; billed?: BilledFarm }
export const noticeGroundOf = (job: NoticeJob, ...more: unknown[]): NoticeGround =>
  ({ stamp: JSON.stringify([job.status, job.jobDate, job.customerId, ...more]), jobNumber: job.jobNumber });

interface NoticeInvoice {
  invoice_type?: string | null; job_id?: string | null; blend_ticket_id?: string | null; status?: string | null; deleted_at?: string | null;
  field_app_billing_set_id?: string | null; customer_id?: string | null; customer?: { farm_name: string | null; account_number?: string | null } | null;
}
/** The job whose notice this invoice may send, or null: a live field invoice made from a job. An unposted split invoice opens in Split Billing. */
export const noticeJobOf = (invoice: NoticeInvoice | null): string | null =>
  (invoice?.job_id && invoice.invoice_type === 'field_application' && !invoice.blend_ticket_id && !invoice.deleted_at
    && [...(invoice.field_app_billing_set_id ? [] : ['draft', 'unposted']), 'posted', 'overdue', 'paid'].includes(invoice.status ?? '') ? invoice.job_id : null);
export async function readNoticeInvoice(invoiceId: string): Promise<NoticeInvoice | null> {
  const { data, error } = await supabase.from('invoices').select('invoice_type, job_id, blend_ticket_id, status, deleted_at, field_app_billing_set_id, customer_id, customer:customers!invoices_customer_id_fkey(farm_name, account_number)').eq('id', invoiceId).maybeSingle();
  if (error) throw error;
  return data;
}

interface Recipient {
  notification_id: string; customer_id: string; farm_name: string | null; email: string | null; has_email: boolean; email_idempotency_key: string | null; spray_day?: string | null;
}
interface Recorded { recipients_with_email: number; recipients_without_email: number; recipients: Recipient[] }
interface EmailText { subject: string; body: string }
/** An email that went out but was not marked as sent. text: null when an earlier request sent it, so its exact text is not known here. */
export interface Unmarked {
  notificationId: string; customerId: string; farm: string; text: EmailText | null;
  /** The address it went to. */
  email: string;
  /** That email no longer says what this farm would be told now, so the farm gets a new one. */
  outdated?: boolean;
  /** Marked by itself since. It stays in its try, so its farm is not emailed again. */
  recorded?: boolean;
}
/** What one farm is told. */
const textOf = (farm: NoticeFarm, jobNumber: string, template: PostNotificationTemplate): EmailText =>
  renderPostNotification(template, { customer: farm.name, jobNumber, jobDate: farm.day });
/** Emails still to be marked, taken along to a try with another list or wording. */
export const takeAlong = (unmarked: Unmarked[], farms: NoticeFarm[], jobNumber: string, template: PostNotificationTemplate): Unmarked[] => unmarked.map((one) => {
  const farm = farms.find((f) => f.customerId === one.customerId);
  return { ...one, outdated: farm !== undefined && JSON.stringify(textOf(farm, jobNumber, template)) !== JSON.stringify(one.text) };
});
export interface NoticeOutcome {
  /** Customers who have the email they should get now, marked or not: from this try, or from an earlier one that said the same. */
  reached: Set<string>;
  sent: number;
  /** Emailed by an earlier press of this try: no new email went out. */
  already: number;
  unmarked: Unmarked[];
  /** Farm names. failed: the email service said no. unconfirmed: it did not say, so the email may have gone out. */
  failed: string[]; unconfirmed: string[];
  untried: string[];
  /**
   * Why the rest was not tried, unless the page was switched off. recorded: the server saved another list than the confirmed one, so
   * this try can never be finished. changed: the list or the log is no longer the confirmed one. unread: it could not be read again.
   */
  stopped: 'recorded' | 'changed' | 'unread' | null;
  withEmail: number; noEmail: number;
  pageOff: string | null;
}

/** A read that gave no answer to send on, with the words for the person. Without a reason it was a plain "not now" from the server. */
export class NoticeUnread extends Error {
  constructor(message: string, readonly reason?: unknown) { super(message); }
}
class NoAnswerInTime extends Error {}
/** A try that reached the server and has no definite answer: the same key finishes it. */
class NoticeUnanswered extends Error {
  constructor(readonly reason: unknown) { super('The notice request has no definite answer'); }
}

/** The window blocks the page while this runs, so nothing may wait for ever. A later answer is not used. */
export function within<T>(ms: number, work: PromiseLike<T>, late: () => Error = () => new NoAnswerInTime('No answer in time')): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const tooLate = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(late()), ms); });
  return Promise.race([work, tooLate]).finally(() => clearTimeout(timer));
}
/** For one read, or a few at once. */
export const READ_LIMIT_MS = 20_000;
export const RECORD_LIMIT_MS = 30_000;
const MARK_LIMIT_MS = 10_000;
/** Longer than the email service's own 30 seconds. */
const EMAIL_LIMIT_MS = 45_000;

/** The wording in Settings. A failed read stops here: the default would email the wrong wording. A missing row uses the default. */
export async function readNoticeTemplate(): Promise<PostNotificationTemplate> {
  const { data, error } = await supabase.from('app_settings').select('setting_value').eq('setting_key', 'post_application_notice_template').maybeSingle();
  if (error) throw new NoticeUnread(`Could not load the post-notification message: ${error.message}`, error);
  return parsePostNotificationTemplate((data as { setting_value?: string } | null)?.setting_value ?? null);
}

const DAY_SOURCES: readonly unknown[] = ['spray_record', 'job_start', 'job_date'];
function noticeFarmOf(raw: unknown): NoticeFarm {
  const farm = raw as Record<string, unknown> | null;
  if (typeof farm?.customer_id !== 'string' || typeof farm.has_email !== 'boolean' || !DAY_SOURCES.includes(farm.day_source)
    || typeof farm.spray_day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(farm.spray_day)
    || !(farm.field_ids === null || (Array.isArray(farm.field_ids) && farm.field_ids.every((id) => typeof id === 'string')))) throw new Error('preview_job_post_notice: answer not understood');
  return {
    customerId: farm.customer_id, name: typeof farm.farm_name === 'string' ? farm.farm_name : 'Customer', day: farm.spray_day,
    account: typeof farm.account_number === 'string' ? farm.account_number : null, dayOnRecord: farm.day_source === 'spray_record', hasEmail: farm.has_email, fieldIds: farm.field_ids,
  };
}
async function askNoticeFarms(jobId: string): Promise<NoticeFarm[]> {
  const { data, error } = await supabase.rpc('preview_job_post_notice', { p_job_id: jobId });
  if (error) throw error;
  return assertRpcResult<{ farms: unknown[] }>(data, 'preview_job_post_notice').farms.map(noticeFarmOf);
}
/** Who would be told now, each with the last day of its own passes. A database without this answer, or an answer not understood, sends nothing. */
export async function readNoticeFarms(jobId: string): Promise<NoticeFarm[]> {
  try {
    return await within(READ_LIMIT_MS, askNoticeFarms(jobId));
  } catch (error) {
    const notNow = postNoticeRefusal(error);
    if (notNow) throw new NoticeUnread(notNow.message);
    throw new NoticeUnread(refusalWords(error) ?? "We couldn't check who would be told, so nothing was sent. Try again.", error);
  }
}
const sameFarms = (now: NoticeFarm[], before: NoticeFarm[]) => JSON.stringify(now) === JSON.stringify(before);
/** While a send is under way: why the rest must wait, or null when the farms, their days and their fields are still these. pageOff: the person lost the page. */
export async function whyStopNow(jobId: string, farms: NoticeFarm[]): Promise<{ why: 'changed' | 'unread'; pageOff: string | null } | null> {
  try {
    return sameFarms(await readNoticeFarms(jobId), farms) ? null : { why: 'changed', pageOff: null };
  } catch (error) {
    const reason = error instanceof NoticeUnread ? error.reason : error;
    return { why: reason === undefined ? 'changed' : 'unread', pageOff: pageRefusal(reason) };
  }
}
/** Short, and the same for the same farms, days, addresses on file and wording. The server refuses a retry with another one. */
export const noticeRef = (farms: NoticeFarm[], template: PostNotificationTemplate): string =>
  fingerprintIntentPayload([farms.map((farm) => JSON.stringify([farm.customerId, farm.day, farm.hasEmail])).sort(), template]).slice(-8);

/** The columns that are used, no more: the saved text of each email stays on the server. */
export type NoticeLogRow = Pick<JobNotification, 'id' | 'notification_type' | 'customer_id' | 'recipient_email' | 'channel' | 'status' | 'sent_at' | 'idempotency_key' | 'created_at' | 'customer'>;
/** The whole log, newest first. It throws rather than return a short one: a missing row would read as "never sent". */
export async function readNoticeLog(jobId: string): Promise<NoticeLogRow[]> {
  const { data, error } = await within(READ_LIMIT_MS, fetchAllRows((from, to) => pageWithList(supabase
    .from('job_notifications')
    .select('id, notification_type, customer_id, recipient_email, channel, status, sent_at, idempotency_key, created_at, customer:customers(farm_name)', { count: 'exact' })
    .eq('job_id', jobId)
    // Not sent_at: a row that was not sent has none, and would float above the real sends.
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .range(from, to))));
  if (error) throw error;
  return (data ?? []) as unknown as NoticeLogRow[];
}

async function markOnce(notificationId: string, text: EmailText | null, performedBy: string | undefined): Promise<void> {
  const { data, error } = await supabase.rpc('confirm_job_notification_sent', {
    p_notification_id: notificationId, p_subject: text?.subject, p_message: text?.body, p_performed_by: performedBy,
    // eslint-disable-next-line local-rules/idempotency-key-from-hook -- fresh per call is intended: marking a marked notice changes nothing (KI-10)
    p_idempotency_key: crypto.randomUUID(),
  });
  if (error) throw error;
  assertRpcResult(data, 'confirm_job_notification_sent');
}
const MARK_WAITS_MS = [0, 300, 1000];
/** Marks one notice as sent. The email is already out, so only this is tried again, a couple of times. */
export async function markSent(notificationId: string, text: EmailText | null, performedBy: string | undefined): Promise<void> {
  let failure: unknown = null;
  for (const wait of MARK_WAITS_MS) {
    if (wait) await new Promise((resolve) => { setTimeout(resolve, wait); });
    try {
      await within(MARK_LIMIT_MS, markOnce(notificationId, text, performedBy));
      return;
    } catch (error) {
      failure = error;
      if (pageRefusal(error)) break;
    }
  }
  throw failure;
}

export interface NoticeTry {
  jobId: string; jobNumber: string; key: string; performedBy: string | undefined;
  /** Exactly what the person confirmed. */
  farms: NoticeFarm[]; template: PostNotificationTemplate; rows: NoticeLogRow[];
  /**
   * Emails that are out, from an earlier press of this try or from the one before it. These are only marked. Their farms are not
   * emailed again, unless the email is outdated.
   */
  unmarked: Unmarked[];
  /** Nothing else was left of that try. */
  onlyMark: boolean;
}

/** Saves who is told. The text names no farm: each farm's own text is saved when its email goes out. */
async function saveNotice({ jobId, jobNumber, farms, template, key, performedBy }: NoticeTry): Promise<Recorded> {
  const subject = `Spraying notice for job ${jobNumber}`;
  const { data, error } = await supabase.rpc('record_job_post_notifications', {
    p_job_id: jobId, p_subject: subject, p_performed_by: performedBy, p_idempotency_key: key,
    p_message: `${subject}. Each farm's own text is saved when its email goes out. Ref ${noticeRef(farms, template)}`,
  });
  if (error) throw error;
  return assertRpcResult<Recorded>(data, 'record_job_post_notifications');
}
async function recordNotice(attempt: NoticeTry): Promise<Recorded> {
  try {
    return await within(RECORD_LIMIT_MS, saveNotice(attempt));
  } catch (error) {
    throw new NoticeUnanswered(error);
  }
}

const savedAsConfirmed = (saved: Recipient[], confirmed: Map<string, NoticeFarm>): boolean =>
  saved.length === confirmed.size && saved.every((r) => {
    const farm = confirmed.get(r.customer_id);
    return farm !== undefined && farm.day === r.spray_day && farm.hasEmail === r.has_email;
  });

const address = (email: string) => email.trim().toLowerCase();
/** Farms whose address was corrected since they were emailed: the email at the old one does not count, and they get an ordinary new one. */
function forgetMoved(recipients: Recipient[], emailed: Map<string, string>, reached: Set<string>) {
  for (const { customer_id: id, email } of recipients) {
    const before = emailed.get(id);
    if (!email || before === undefined || address(before) === address(email)) continue;
    emailed.delete(id);
    reached.delete(id);
  }
}
const nameOf = (r: Recipient, farm: NoticeFarm | undefined): string => (farm ? farmLabel(farm) : r.farm_name ?? 'Customer');

/**
 * One email, given up on after a while. Then, as when the service says so, it may have gone out (EmailUnconfirmedError). One that had
 * not left by then never does: what it says may have been corrected since.
 */
export async function emailInTime(payload: SendEmailParams): Promise<SendEmailResult> {
  const giveUp = new AbortController();
  const answer = await within(EMAIL_LIMIT_MS, sendEmail(payload, giveUp.signal), () => {
    giveUp.abort();
    return new EmailUnconfirmedError('The email service did not answer in time; this email may have been sent');
  });
  if (answer?.success !== true) throw new Error('The email service did not say the email went out');
  return answer;
}

async function emailFarm(r: Recipient, jobId: string, text: EmailText): Promise<SendEmailResult> {
  // The key the server made for this customer, so pressing again cannot email them twice. Without it none is sent.
  if (!r.email_idempotency_key) throw new Error('job post-notification recipient missing email_idempotency_key');
  const payload = buildPostNotificationEmailPayload({ customerEmail: r.email, customerId: r.customer_id, jobId, ...text });
  payload.idempotency_key = r.email_idempotency_key;
  return emailInTime(payload);
}

/** One try: save the list of who is told, email each farm its own day, mark each as sent. It stops as soon as the list is not the confirmed one. */
export async function sendJobPostNotice(attempt: NoticeTry): Promise<NoticeOutcome> {
  const { jobId, jobNumber, farms, template, rows, performedBy, unmarked, onlyMark } = attempt;
  const outcome: NoticeOutcome = { reached: new Set(), sent: 0, already: 0, unmarked: [], failed: [], unconfirmed: [], untried: [], stopped: null, pageOff: null, withEmail: 0, noEmail: 0 };
  const report = (error: unknown, context: string, customerId?: string) => {
    outcome.pageOff ??= pageRefusal(error);
    Sentry.captureException(toSentryError(error), { extra: { context, jobId, customerId } });
  };
  const mark = async (one: Unmarked, as: 'sent' | 'already' | null) => {
    if (!one.outdated) outcome.reached.add(one.customerId);
    try {
      await markSent(one.notificationId, one.text, performedBy);
      if (as) outcome[as] += 1;
    } catch (error) {
      outcome.unmarked.push(one);
      report(error, 'mark_post_notification_sent', one.customerId);
    }
  };
  const emailed = new Map<string, string>(); // the address each farm's email went to
  for (const one of unmarked) {
    await mark(one, one.outdated || emailed.has(one.customerId) ? null : 'already'); // one farm can have two lines to mark
    if (!one.outdated) emailed.set(one.customerId, one.email);
  }
  if (onlyMark) return { ...outcome, withEmail: outcome.reached.size };

  const recorded = await recordNotice(attempt);
  outcome.withEmail = recorded.recipients_with_email;
  outcome.noEmail = recorded.recipients_without_email;
  const confirmed = new Map(farms.map((farm) => [farm.customerId, farm]));
  if (!savedAsConfirmed(recorded.recipients, confirmed)) outcome.stopped = 'recorded';

  forgetMoved(recorded.recipients, emailed, outcome.reached);

  // This page marks its own rows. Any other row that is new, or that went from Failed to Sent, is somebody else's notice going out.
  const mine = { owed: new Set(unmarked.map((one) => one.notificationId)), saved: new Set(recorded.recipients.map((r) => r.notification_id)) };
  const statuses = (of: NoticeLogRow[]) => new Map(of.map((row) => [row.id, row.status]));
  const before = statuses(rows);
  let latest = before;
  /** The last look before one email. False when the rest must wait. */
  const stillSo = async (): Promise<boolean> => {
    if (outcome.stopped || outcome.pageOff) return false;
    try {
      const [farmsNow, rowsNow] = await within(READ_LIMIT_MS, Promise.all([readNoticeFarms(jobId), readNoticeLog(jobId)]));
      latest = statuses(rowsNow);
      const same = sameFarms(farmsNow, farms) && rowsNow.every((row) => row.notification_type !== 'post' || mine.owed.has(row.id) || mine.saved.has(row.id) || before.get(row.id) === row.status);
      if (same) return true;
      outcome.stopped = 'changed';
    } catch (error) {
      const reason = error instanceof NoticeUnread ? error.reason : error;
      outcome.stopped = reason === undefined ? 'changed' : 'unread';
      if (reason !== undefined) report(reason, 'check_post_notification');
    }
    return false;
  };

  for (const r of recorded.recipients) {
    if (!r.has_email || !r.email) continue;
    const farm = confirmed.get(r.customer_id);
    const name = nameOf(r, farm);
    if (emailed.has(r.customer_id)) {
      // Its line in a new list is marked too, without a text: that farm has its email, and the exact one is on the earlier line.
      if (!mine.owed.has(r.notification_id)) await mark({ notificationId: r.notification_id, customerId: r.customer_id, farm: name, text: null, email: r.email }, null);
      continue;
    }
    const told = () => latest.get(r.notification_id) === 'sent';
    const go = told() || await stillSo();
    if (told()) {
      outcome.already += 1; // an earlier press told this farm, also when only the last look shows it
      outcome.reached.add(r.customer_id);
      continue;
    }
    if (!farm || !go) {
      outcome.untried.push(name);
      continue;
    }
    const text = textOf(farm, jobNumber, template);
    let answer: SendEmailResult;
    try {
      answer = await emailFarm(r, jobId, text);
    } catch (error) {
      outcome[error instanceof EmailUnconfirmedError ? 'unconfirmed' : 'failed'].push(farmLabel(farm));
      report(error, 'send_post_notification_email', r.customer_id);
      continue;
    }
    const again = answer.deduplicated === true;
    await mark({ notificationId: r.notification_id, customerId: r.customer_id, farm: farmLabel(farm), text: again ? null : text, email: r.email }, again ? 'already' : 'sent');
  }
  return outcome;
}

export interface NoticeEnd {
  tone: 'success' | 'error'; message: string;
  /** done: nothing is left, so the next try is a new one. open: pressing again finishes this try. same: this try changed nothing. */
  next: 'done' | 'open' | 'same';
  report?: unknown;
}

const ALREADY = 'had already been emailed by the earlier try and got no second one.';
/** Said after the person left: the page that could finish the try is gone. */
const CHECK_THE_LIST = 'Open the job or its invoice and check the notice list before sending again.';
const WHY_STOPPED = { recorded: ', because the list changed', changed: ', because the list changed', unread: ', because the list could not be checked again' };
/** A try that left something undone, farm by farm. */
function unfinishedWords(o: NoticeOutcome, here: boolean): string {
  const again = here && !o.pageOff;
  const farms = (names: string[]) => [...new Set(names)].join(', ');
  return [
    `${o.sent} sent.`,
    o.already > 0 && `${o.already} ${ALREADY}`,
    o.failed.length > 0 && `The email service would not send to ${farms(o.failed)}. Call them${again ? ', or fix it and press Send again on this page' : ''}.`,
    o.unconfirmed.length > 0 && `We could not confirm the email to ${farms(o.unconfirmed)}. It may have gone out. Check with them before sending again.`,
    o.unmarked.length > 0 && `The email went out to ${farms(o.unmarked.map((one) => one.farm))} but could not be recorded as sent.`,
    o.unmarked.length > 0 && again && 'Press Send again on this page to record it; they will not be emailed twice.',
    o.untried.length > 0 && `Not tried: ${farms(o.untried)}${o.stopped && !o.pageOff ? WHY_STOPPED[o.stopped] : ''}.`,
    o.noEmail > 0 && `${o.noEmail} had no email on file.`,
    o.pageOff,
    !here && CHECK_THE_LIST,
  ].filter(Boolean).join(' ');
}
/** What to say about a try that ran. here: its page is still on screen. */
export function endOfNotice(o: NoticeOutcome, here = true): NoticeEnd {
  if (o.failed.length + o.unconfirmed.length + o.unmarked.length + o.untried.length > 0) return { tone: 'error', message: unfinishedWords(o, here), next: 'open' };
  // Every customer told lacks an email: nothing went out, and there is nothing to retry with the same key.
  if (o.sent + o.already === 0) return { tone: 'error', message: `No email sent — ${o.noEmail} billed customer(s) have no email on file. Add an email and try again.`, next: 'done' };
  const suffix = o.noEmail > 0 ? ` ${o.noEmail} had no email on file (logged as failed).` : '';
  const sent = o.sent === 0 ? 'No new email was needed:' : `Post-notification sent to ${o.sent} customer(s).`;
  return { tone: 'success', message: `${sent}${o.already > 0 ? ` ${o.already} ${ALREADY}` : ''}${suffix}`, next: 'done' };
}

/** The server's definite "no", in words; null for anything else. */
function refusalWords(error: unknown): string | null {
  if (hasRpcCode(error, RpcErrorCodes.INSUFFICIENT_ROLE)) return 'Only admin or sales can send notifications.';
  if (hasRpcCode(error, RpcErrorCodes.JOB_NOT_POST_NOTIFIABLE)) return 'A post-notification can only be sent on a completed or invoiced job.';
  return pageRefusal(error);
}

/** What to say about a try that stopped before any email. */
export function stopOfNotice(error: unknown, here = true): NoticeEnd {
  const answered = error instanceof NoticeUnanswered;
  const err = answered ? error.reason : error;
  const refusal = postNoticeRefusal(err);
  if (refusal) return { tone: 'error', message: refusal.message, next: refusal.newKey ? 'done' : 'same' };
  if (hasRpcCode(err, RpcErrorCodes.IDEMPOTENCY_INTENT_MISMATCH)) {
    return { tone: 'error', message: 'Nothing more was sent: the list or the wording changed since the last try. Press Send again to see the new list and who was already told.', next: 'done', report: err };
  }
  const no = refusalWords(err);
  if (no) return { tone: 'error', message: no, next: 'same', report: err };
  const late = err instanceof NoAnswerInTime ? `The server did not answer in time.${here ? ' Press Send again on this page to finish this notice.' : ''}` : null;
  const message = late ?? (err instanceof Error ? err.message : 'Failed to send post-notification');
  return { tone: 'error', message: here ? message : `${message} ${CHECK_THE_LIST}`, next: answered ? 'open' : 'same', report: err };
}
