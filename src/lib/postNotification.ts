/**
 * Field-app parity #41 — post-application customer notification helpers.
 *
 * Close mirror of preNotification.ts (#40). Pure, unit-testable logic for the
 * "Send Post-Notification" action:
 *   - the EDITABLE template lives in app_settings.post_application_notice_template
 *     (owner-configurable; criterion #4 — wording is NOT hard-coded). This module
 *     parses that setting, falls back to a sensible default, and interpolates the
 *     {{customer}} / {{job_number}} / {{job_date}} placeholders.
 *   - buildPostNotificationEmailPayload() centralises the recipient guard + subject
 *     + branded body + idempotency key into one SendEmailParams, mirroring
 *     buildPreNotificationEmailPayload so every send is identical + correctly addressed.
 *
 * The RPC record_job_post_notifications records the per-job log; this module owns
 * only the message construction + the per-recipient email payload, which is the part
 * worth testing without a DB.
 */

import { hasRpcCode, RpcErrorCodes } from './db';
import { buildEmailHtml, type SendEmailParams } from './emailService';
import type { JobNotification } from '../types';

// ── Template ───────────────────────────────────────────────────────────────

export interface PostNotificationTemplate {
  subject: string;
  /** Plain-text body with {{customer}}, {{job_number}}, {{job_date}} tokens. */
  body: string;
}

/**
 * The seeded default (must stay in sync with the seed in
 * 20260628130000_job_post_notifications.sql). Used only when the setting row is
 * missing or unparseable — the live default is the DB-seeded one the owner edits.
 */
export const DEFAULT_POST_NOTIFICATION_TEMPLATE: PostNotificationTemplate = {
  subject: 'Your field application is complete',
  body:
    'Hello {{customer}},\n\n' +
    'This is to confirm that Crop RX Solutions has completed the field application ' +
    'for you (Job {{job_number}}) on {{job_date}}. Please observe any posted ' +
    're-entry (REI) and pre-harvest (PHI) intervals for the products applied.\n\n' +
    'If you have any questions about this application, just reply to this email or ' +
    'give us a call.\n\n' +
    'Thank you,\nCrop RX Solutions',
};

/**
 * Parse the raw app_settings.setting_value JSON into a template, falling back to the
 * default on any missing/blank field or parse error. Never throws — a bad setting
 * must not break the send flow (it just uses the default wording).
 */
export function parsePostNotificationTemplate(
  rawSettingValue: string | null | undefined,
): PostNotificationTemplate {
  if (!rawSettingValue || !rawSettingValue.trim()) {
    return DEFAULT_POST_NOTIFICATION_TEMPLATE;
  }
  try {
    const parsed = JSON.parse(rawSettingValue) as Partial<PostNotificationTemplate>;
    const subject = typeof parsed.subject === 'string' && parsed.subject.trim()
      ? parsed.subject
      : DEFAULT_POST_NOTIFICATION_TEMPLATE.subject;
    const body = typeof parsed.body === 'string' && parsed.body.trim()
      ? parsed.body
      : DEFAULT_POST_NOTIFICATION_TEMPLATE.body;
    return { subject, body };
  } catch {
    return DEFAULT_POST_NOTIFICATION_TEMPLATE;
  }
}

export interface PostNotificationTokens {
  customer: string;
  jobNumber: string;
  jobDate: string;
}

/**
 * Replace ALL occurrences of the supported placeholders. Unknown tokens are left
 * untouched (so a typo'd {{foo}} is visible rather than silently blanked). A blank
 * token value renders as an empty string, not the literal placeholder.
 */
export function interpolatePostNotification(
  template: string,
  tokens: PostNotificationTokens,
): string {
  // Functions, because a name with a $ in it is not a replacement pattern.
  return template
    .replace(/\{\{\s*customer\s*\}\}/g, () => tokens.customer ?? '')
    .replace(/\{\{\s*job_number\s*\}\}/g, () => tokens.jobNumber ?? '')
    .replace(/\{\{\s*job_date\s*\}\}/g, () => tokens.jobDate ?? '');
}

/** Resolve the final subject + plain-text body for ONE recipient. */
export function renderPostNotification(
  template: PostNotificationTemplate,
  tokens: PostNotificationTokens,
): { subject: string; body: string } {
  return {
    subject: interpolatePostNotification(template.subject, tokens),
    body: interpolatePostNotification(template.body, tokens),
  };
}

// ── Email payload builder ────────────────────────────────────────────────────

export interface PostNotificationEmailInput {
  /** The resolved share customer's email — throws if blank (never a silent send). */
  customerEmail: string | null | undefined;
  customerId: string;
  jobId: string;
  subject: string;
  /** Plain-text body (already interpolated); rendered into the branded HTML. */
  body: string;
  /** Unique-per-send token; defaults to a per-job+customer+timestamp key. */
  nowMs?: number;
}

/**
 * Build the SendEmailParams for a single recipient's post-application notice. Throws
 * the honest user-facing error when there is no email on file, so the caller never
 * sends to a blank/wrong address (mirrors buildPreNotificationEmailPayload).
 */
export function buildPostNotificationEmailPayload(
  input: PostNotificationEmailInput,
): SendEmailParams {
  const email = input.customerEmail?.trim();
  if (!email) {
    throw new Error('Customer does not have an email address on file');
  }

  // Render the plain-text body into the branded template, preserving line breaks.
  const htmlBody = input.body
    .split('\n')
    .map((line) =>
      line.trim() === ''
        ? '<p style="margin:0 0 12px;">&nbsp;</p>'
        : `<p style="margin:0 0 8px;color:#374151;">${escapeHtml(line)}</p>`,
    )
    .join('');

  return {
    to: email,
    subject: input.subject,
    html: buildEmailHtml(htmlBody),
    email_type: 'post_application_notice',
    customer_id: input.customerId,
    resource_type: 'customer',
    resource_id: input.customerId,
    idempotency_key: `post-notice-${input.jobId}-${input.customerId}-${input.nowMs ?? Date.now()}`,
  };
}

// ── Re-send safety (#41, mirrors #40 MED) ────────────────────────────────────

/**
 * How many customers have a POST notification confirmed 'sent' for a job. Three sends to one customer are one customer.
 * A row without a customer counts by itself. A 'failed' row is not counted, so it does not trigger the re-send warning.
 * Pure so it's unit-testable without a DB.
 */
export function countSentPostNotifications(
  notifications: ReadonlyArray<{ notification_type: string; status: string; customer_id?: string | null }>,
): number {
  return new Set(notifications.flatMap((n, i) => (n.notification_type === 'post' && n.status === 'sent' ? [n.customer_id ?? i] : []))).size;
}

/**
 * One farm the notice goes to, as the server lists it. day is a calendar date; dayOnRecord: false when the spray record names none.
 * fieldIds: the fields it pays on in every pass; null when the record does not say.
 */
export interface NoticeFarm { customerId: string; name: string; account: string | null; day: string; dayOnRecord: boolean; hasEmail: boolean; fieldIds: string[] | null }
/** The server gives an account number only where two farms on the list share a name. */
export const farmLabel = (farm: NoticeFarm): string => (farm.account ? `${farm.name} (account ${farm.account})` : farm.name);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "Dec 28" for '2026-12-28', read as it is written: a calendar date has no time zone. */
const noticeDay = (day: string): string => `${MONTHS[Number(day.slice(5, 7)) - 1]} ${Number(day.slice(8, 10))}`;

type NoticeRow = Partial<Pick<JobNotification, 'id'>> & Pick<JobNotification, 'notification_type' | 'customer_id' | 'recipient_email' | 'status' | 'sent_at' | 'created_at' | 'customer' | 'idempotency_key'>;
/** One customer in the log of notices after spraying: when it last went out, and how a later try ended. */
export interface ToldCustomer {
  customerId: string | null; name: string; sentAt: string | null; laterTry: 'failed' | 'no email' | null;
  /** Any row marked Failed that had an address, however old: its email may have gone out. */
  mayHaveGone: boolean;
}
/** The post notices of a job, newest first, as one line for each customer. */
export function customersTold(rows: ReadonlyArray<NoticeRow>): ToldCustomer[] {
  const told = new Map<string, ToldCustomer>();
  rows.forEach((row, i) => {
    if (row.notification_type !== 'post') return;
    const key = row.customer_id ?? `row-${i}`;
    let line = told.get(key);
    if (!line) told.set(key, line = { customerId: row.customer_id, name: row.customer?.farm_name ?? 'Customer', sentAt: null, laterTry: null, mayHaveGone: false });
    if (row.status !== 'sent' && row.recipient_email) line.mayHaveGone = true;
    if (line.sentAt) return; // an older row
    if (row.status === 'sent') line.sentAt = row.sent_at ?? row.created_at;
    else line.laterTry ??= row.recipient_email ? 'failed' : 'no email';
  });
  return [...told.values()];
}

/** Said first when the window comes back because what it showed was no longer true. */
export const NOTICE_CHANGED = {
  farms: 'Nothing was sent yet: the farms or their spray days changed. Check the new list. ',
  other: 'Nothing was sent yet: something changed while this window was open. ',
  midway: 'The list changed while the notice was being sent, so the rest was not tried. Check the new list. ',
};
/** What this page still has open: a try whose retry key the next press uses again. unmarked: emails that are out but not recorded. */
export interface OpenNotice { key: string; onlyMark: boolean; unmarked?: ReadonlyArray<{ notificationId: string; customerId: string; outdated?: boolean }> }
const say = (...parts: Array<string | false>) => parts.filter(Boolean).join(' ');
/** That farm has its email and gets no other one. */
const isOut = (open: OpenNotice | null, customerId: string | null) => open?.unmarked?.some((one) => one.customerId === customerId && !one.outdated) === true;

/**
 * What the next press means for the people already in the log. Rows of this page's open try are finished by it, never emailed twice.
 * Every other send or possible send is warned about, also while a try is open.
 */
function noticeStanding({ rows: logged, open, farms }: NoticeWindow) {
  // An email that is out counts as sent, although its line still says Failed.
  const rows = logged.map((row) => (open?.unmarked?.some((one) => one.notificationId === row.id) ? { ...row, status: 'sent' as const } : row));
  const own = (row: NoticeRow) => open !== null && row.idempotency_key?.startsWith(`${open.key}:`) === true;
  /** The account number where the list shows it: two farms with one name. */
  const named = (c: ToldCustomer, more = '') => {
    const account = farms.find((farm) => farm.customerId === c.customerId)?.account;
    const extra = [account && `account ${account}`, more].filter(Boolean).join(', ');
    return extra ? `${c.name} (${extra})` : c.name;
  };
  const names = (list: ToldCustomer[]) => list.map((c) => named(c)).join(', ');
  const mine = customersTold(rows.filter(own));
  // A farm whose email is only waiting to be recorded gets no other one, so there is nothing to warn about.
  const others = customersTold(rows.filter((row) => !own(row))).filter((c) => !isOut(open, c.customerId));
  const sent = others.filter((c) => c.sentAt);
  const onList = (c: ToldCustomer) => farms.some((farm) => farm.customerId === c.customerId);
  const withDay = (list: ToldCustomer[]) => list.map((c) => named(c, noticeDate(c.sentAt!))).join(', ');
  const [again, off] = [sent.filter(onList), sent.filter((c) => !onList(c))];
  const unsure = others.filter((c) => c.mayHaveGone);
  let finish = '';
  if (open?.onlyMark) finish = 'The last email went out but was not recorded. This only records it; nobody is emailed again.';
  else if (mine.length > 0) {
    finish = `The last try from this page did not finish. This finishes it for ${names(mine)}; anyone that try already emailed is not emailed again. If you changed an email address, reload the page first.`;
  }
  return {
    finish, onlyMark: open?.onlyMark === true,
    told: say(again.length > 0 && `Already told: ${withDay(again)}. They ${finish ? 'can ' : ''}get it a second time.`,
      off.length > 0 && `Told before, not on this list now and not emailed again: ${withDay(off)}.`),
    unsure: unsure.length > 0 && `An earlier try to ${names(unsure)} is marked Failed, but its email may have gone out. Check with them first.`,
  };
}

/** Each farm with its own day, who has no email, and a day the spray record does not name. */
function whoIsTold({ jobNumber, farms, open }: NoticeWindow, finishing: boolean): string {
  const list = (some: NoticeFarm[]) => some.map((farm) => `${farm.name} (${farm.account ? `account ${farm.account}, ` : ''}sprayed ${noticeDay(farm.day)})`).join(', ');
  const out = finishing ? [] : farms.filter((farm) => farm.hasEmail && isOut(open, farm.customerId));
  const told = farms.filter((farm) => farm.hasEmail && !out.includes(farm));
  const only = farms.filter((farm) => !farm.hasEmail);
  return say(
    told.length > 0 && (finishing ? `The farms: ${list(told)}.` : `This emails ${told.length} ${told.length === 1 ? 'farm' : 'farms'} sprayed on job ${jobNumber}, the whole job: ${list(told)}.`),
    out.length > 0 && `Already emailed by the last try, so only recorded unless its address was changed: ${list(out)}.`,
    only.length > 0 && `No email on file, so only recorded: ${list(only)}.`,
    ...farms.filter((farm) => !farm.dayOnRecord).map((farm) => `No spray day is on record for ${farmLabel(farm)}; ${noticeDay(farm.day)} is used.`),
  );
}
/** The farm an invoice bills. */
export interface BilledFarm { customerId: string; name: string; account: string | null }
/** What the window stands on. farms is empty while only the button is shown. billed: from an invoice only. */
export interface NoticeWindow { jobNumber: string; farms: NoticeFarm[]; rows: ReadonlyArray<NoticeRow>; open: OpenNotice | null; billed?: BilledFarm }
/** A field can have a new owner since it was sprayed and billed. Said, never refused. */
function billedNotTold({ farms, billed }: NoticeWindow) {
  if (!billed || farms.some((farm) => farm.customerId === billed.customerId)) return false;
  const name = billed.account && farms.some((farm) => farm.name === billed.name) ? `${billed.name} (account ${billed.account})` : billed.name;
  return `The farm billed on this invoice, ${name}, is not on this list. Check who should be told before you send.`;
}

/** The words for sending the notice from the job's invoice. The job page keeps its own (describeJobNoticeSend). */
export function describeInvoiceNoticeSend(shown: NoticeWindow) {
  const isResend = countSentPostNotifications(shown.rows) > 0;
  const { finish, onlyMark, told, unsure } = noticeStanding(shown);
  const label = isResend ? 'Send spraying notice again' : 'Send spraying notice';
  const confirmMessage = onlyMark ? finish : say(finish, whoIsTold(shown, finish !== ''), billedNotTold(shown), told, unsure, 'This does not email the invoice.');
  return { isResend, buttonLabel: label, confirmTitle: `${label}?`, confirmMessage, confirmLabel: label };
}

/** The job page's words: its own buttons, with the same list and warnings as on the invoice. */
export function describeJobNoticeSend(shown: NoticeWindow) {
  const count = countSentPostNotifications(shown.rows);
  const words = describePostNotificationSend(count);
  const { finish, onlyMark, told, unsure } = noticeStanding(shown);
  if (onlyMark) return { ...words, confirmMessage: finish };
  const before = !finish && count > 0 && `This job already has post-notifications sent to ${count} ${count === 1 ? 'customer' : 'customers'}.`;
  return { ...words, confirmMessage: say(finish, whoIsTold(shown, finish !== ''), before, told, unsure) };
}

/** "Dec 28", in the business's time zone. */
export const noticeDate = (at: string) => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/Chicago' });

/** Said before a first send and a re-send. */
export const ZERO_ACRES_LEFT_OUT = 'A customer whose fields were all recorded at 0 acres sprayed is left out.';

/**
 * Resolve the Send-control label + confirm-modal copy for the post-notification
 * action, given how many recipients have ALREADY been notified.
 *
 * When `alreadySentCount > 0` the job has live post-notices: relabel to "Re-send", and
 * the confirm modal must explicitly warn that a customer who already got it can get it a
 * SECOND time. Who gets it is worked out again, so it does not promise the earlier ones. A stray second click sees the warning; a deliberate re-send is an
 * explicit, informed confirmation (mirrors #40's pre-notice re-send safety).
 */
export function describePostNotificationSend(alreadySentCount: number): {
  isResend: boolean;
  buttonLabel: string;
  confirmTitle: string;
  confirmMessage: string;
  confirmLabel: string;
} {
  const baseMessage =
    'Email an after-application notice to this job’s billed customer(s)? '
    + 'Each notification is recorded in the log below. Customers with no email on '
    + `file are logged but not emailed. ${ZERO_ACRES_LEFT_OUT}`;
  if (alreadySentCount > 0) {
    const plural = alreadySentCount === 1 ? 'customer' : 'customers';
    return {
      isResend: true,
      buttonLabel: 'Re-send Post-Notification',
      confirmTitle: 'Re-send Post-Notification',
      confirmMessage:
        `This job already has post-notifications sent to ${alreadySentCount} ${plural}. `
        + 'Sending again goes to the customers this job bills now, and one who already got the notice gets it a second time. '
        + `${ZERO_ACRES_LEFT_OUT} `
        + 'Only continue if you intend a deliberate re-send.',
      confirmLabel: 'Re-send Anyway',
    };
  }
  return {
    isResend: false,
    buttonLabel: 'Send Post-Notification',
    confirmTitle: 'Send Post-Notification',
    confirmMessage: baseMessage,
    confirmLabel: 'Send Post-Notification',
  };
}

/**
 * The two answers that tell nobody and are no fault (20270504130000); null for any other error.
 * `newKey`: the answer is definite, so a later try after a correction is not held to the first try's list. While the record is
 * being corrected the key stays: an earlier try with it may already have recorded the notice.
 */
export function postNoticeRefusal(err: unknown): { message: string; newKey: boolean } | null {
  if (hasRpcCode(err, RpcErrorCodes.APPLICATION_RECORD_BEING_CORRECTED)) {
    return { message: "Nothing was sent. This job's spray record is being corrected. Finish the correction, then send the notice.", newKey: false };
  }
  if (!hasRpcCode(err, RpcErrorCodes.NO_RECIPIENTS)) return null;
  // The server's sentence: nobody was sprayed, or none of the growers of an earlier try was.
  const said = String((err as { message?: unknown }).message).replace(/^NO_RECIPIENTS:\s*/, '');
  return { message: said.charAt(0).toUpperCase() + said.slice(1), newKey: true };
}

/** Minimal HTML escaping so a customer/job value with <, >, & renders safely. */
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
