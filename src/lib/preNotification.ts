/**
 * Field-app parity #40 — pre-application customer notification helpers.
 *
 * Pure, unit-testable logic for the "Send Pre-Notification" action:
 *   - the EDITABLE template lives in app_settings.pre_application_notice_template
 *     (owner-configurable; criterion #5 — wording is NOT hard-coded). This module
 *     parses that setting, falls back to a sensible default, and interpolates the
 *     {{customer}} / {{job_number}} / {{job_date}} placeholders.
 *   - buildPreNotificationEmailPayload() centralises the recipient guard + subject
 *     + branded body + idempotency key into one SendEmailParams, mirroring
 *     buildInvoiceEmailPayload so every send is identical + correctly addressed.
 *
 * The RPC record_job_pre_notifications records the per-job log; this module owns
 * only the message construction + the per-recipient email payload, which is the
 * part worth testing without a DB.
 */

import { buildEmailHtml, type SendEmailParams } from './emailService';
import type { JobNotification } from '../types';

// ── Template ───────────────────────────────────────────────────────────────

export interface PreNotificationTemplate {
  subject: string;
  /** Plain-text body with {{customer}}, {{job_number}}, {{job_date}} tokens. */
  body: string;
}

/**
 * The seeded default (must stay in sync with the seed in
 * 20260628120000_job_notifications.sql). Used only when the setting row is
 * missing or unparseable — the live default is the DB-seeded one the owner edits.
 */
export const DEFAULT_PRE_NOTIFICATION_TEMPLATE: PreNotificationTemplate = {
  subject: 'Upcoming application on your fields',
  body:
    'Hello {{customer}},\n\n' +
    'This is a courtesy notice that Crop RX Solutions has a field application ' +
    'scheduled for you (Job {{job_number}}) on {{job_date}}. Please keep people ' +
    'and livestock clear of the treated fields and observe any posted re-entry ' +
    'intervals.\n\n' +
    'If you have any questions, just reply to this email or give us a call.\n\n' +
    'Thank you,\nCrop RX Solutions',
};

/**
 * Parse the raw app_settings.setting_value JSON into a template, falling back to
 * the default on any missing/blank field or parse error. Never throws — a bad
 * setting must not break the send flow (it just uses the default wording).
 */
export function parsePreNotificationTemplate(
  rawSettingValue: string | null | undefined,
): PreNotificationTemplate {
  if (!rawSettingValue || !rawSettingValue.trim()) {
    return DEFAULT_PRE_NOTIFICATION_TEMPLATE;
  }
  try {
    const parsed = JSON.parse(rawSettingValue) as Partial<PreNotificationTemplate>;
    const subject = typeof parsed.subject === 'string' && parsed.subject.trim()
      ? parsed.subject
      : DEFAULT_PRE_NOTIFICATION_TEMPLATE.subject;
    const body = typeof parsed.body === 'string' && parsed.body.trim()
      ? parsed.body
      : DEFAULT_PRE_NOTIFICATION_TEMPLATE.body;
    return { subject, body };
  } catch {
    return DEFAULT_PRE_NOTIFICATION_TEMPLATE;
  }
}

export interface PreNotificationTokens {
  customer: string;
  jobNumber: string;
  jobDate: string;
}

/**
 * Replace ALL occurrences of the supported placeholders. Unknown tokens are left
 * untouched (so a typo'd {{foo}} is visible rather than silently blanked). A
 * blank token value renders as an empty string, not the literal placeholder.
 */
export function interpolatePreNotification(
  template: string,
  tokens: PreNotificationTokens,
): string {
  // Functions, because a name with a $ in it is not a replacement pattern.
  return template
    .replace(/\{\{\s*customer\s*\}\}/g, () => tokens.customer ?? '')
    .replace(/\{\{\s*job_number\s*\}\}/g, () => tokens.jobNumber ?? '')
    .replace(/\{\{\s*job_date\s*\}\}/g, () => tokens.jobDate ?? '');
}

/** Resolve the final subject + plain-text body for ONE recipient. */
export function renderPreNotification(
  template: PreNotificationTemplate,
  tokens: PreNotificationTokens,
): { subject: string; body: string } {
  return {
    subject: interpolatePreNotification(template.subject, tokens),
    body: interpolatePreNotification(template.body, tokens),
  };
}

// ── Email payload builder ────────────────────────────────────────────────────

export interface PreNotificationEmailInput {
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
 * Build the SendEmailParams for a single recipient's pre-application notice.
 * Throws the honest user-facing error when there is no email on file, so the
 * caller never sends to a blank/wrong address (mirrors buildInvoiceEmailPayload).
 */
export function buildPreNotificationEmailPayload(
  input: PreNotificationEmailInput,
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
    email_type: 'pre_application_notice',
    customer_id: input.customerId,
    resource_type: 'customer',
    resource_id: input.customerId,
    idempotency_key: `pre-notice-${input.jobId}-${input.customerId}-${input.nowMs ?? Date.now()}`,
  };
}

// ── Re-send safety (#40 MED) ─────────────────────────────────────────────────

/**
 * How many PRE notifications for a job have already been confirmed 'sent'.
 * Counts only `notification_type === 'pre'` rows with `status === 'sent'` — a
 * 'failed' row is NOT a prior notification (the customer was never emailed), so it
 * must NOT trigger the re-send warning. Pure so it's unit-testable without a DB.
 */
export function countSentPreNotifications(
  notifications: ReadonlyArray<{ notification_type: string; status: string }>,
): number {
  return notifications.filter(
    (n) => n.notification_type === 'pre' && n.status === 'sent',
  ).length;
}

/**
 * The Send control's label and the window's title, given how many notices ALREADY went out. A job with one says "Re-send", so a stray
 * second click is seen for what it is (#40 MED). Who gets it, and who gets it again, is in the window's text (preNoticeWords).
 */
export function describePreNotificationSend(alreadySentCount: number): {
  isResend: boolean;
  buttonLabel: string;
  confirmTitle: string;
  confirmLabel: string;
} {
  if (alreadySentCount > 0) {
    return { isResend: true, buttonLabel: 'Re-send Pre-Notification', confirmTitle: 'Re-send Pre-Notification', confirmLabel: 'Re-send Anyway' };
  }
  return { isResend: false, buttonLabel: 'Send Pre-Notification', confirmTitle: 'Send Pre-Notification', confirmLabel: 'Send Pre-Notification' };
}

// ── Who is told (docs/plans/2026-12-29-before-spraying-notice-farms-CONTRACT.md) ──

/** account: given by the server only where two farms, on either list, share a name. */
interface NamedFarm { customerId: string; name: string; account: string | null }
export interface PreNoticeFarm extends NamedFarm { hasEmail: boolean }
/** Who the notice would tell now, and what to check first, as the server answers. jobDate is the job's saved calendar date. */
export interface PreNoticeList {
  jobDate: string; markedDone: boolean; noFields: boolean;
  /** Shown as given: the server adds the field's farm where two fields share a name. */
  doubleEntryFields: string[];
  unlinkedAcres: number;
  farms: PreNoticeFarm[];
  splitOnly: NamedFarm[];
}
type PreNoticeRow = Pick<JobNotification, 'notification_type' | 'customer_id' | 'recipient_email' | 'status' | 'sent_at' | 'created_at' | 'customer' | 'idempotency_key'> & { id: string };
export interface PreNoticeWindow {
  jobNumber: string; list: PreNoticeList; rows: ReadonlyArray<PreNoticeRow>;
  /** Today, in the business's time zone. */
  today: string;
  /** The key of a try from this page that did not finish; the next Send finishes it. */
  openKey: string | null;
  /** Keys of tries this page gave up before any email left. Their Failed lines are not a possible earlier email. */
  silentKeys: readonly string[];
}

const label = (farm: NamedFarm) => (farm.account ? `${farm.name} (account ${farm.account})` : farm.name);
const names = (farms: readonly NamedFarm[]) => farms.map(label).join(', ');
const plain = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "Dec 30, 2026" for '2026-12-30', read as it is written: a calendar date has no time zone. */
const calendarDay = (day: string) => `${MONTHS[Number(day.slice(5, 7)) - 1]} ${Number(day.slice(8, 10))}, ${day.slice(0, 4)}`;

const unlinkedWords = (acres: number) =>
  `The crew reported ${acres} ${acres === 1 ? 'acre' : 'acres'} left, added over all entries on spots with no field linked. Link the fields in Field work review to tell their farms.`;
/** Why the notice has nobody to go to. emailed: some of the same try is already out. */
export const preNoticeNobodyWords = ({ unlinkedAcres }: PreNoticeList, emailed: boolean) =>
  `${unlinkedAcres > 0 ? unlinkedWords(unlinkedAcres) : 'No field on this job has acres left to spray.'} ${emailed ? 'Nothing more was sent.' : 'Nothing was sent.'}`;

/** Said first when the window comes back. emailed: an earlier press of this try did email someone. */
export function preNoticeChangedWords(what: 'farms' | 'wording' | 'receipt' | 'other', emailed: boolean): string {
  const why = {
    farms: "the farms or the job's date changed. Check the new list.",
    wording: 'the notice changed since the last try. Check the list.',
    receipt: 'the last try cannot be finished. Check the list.',
    other: 'something changed while this window was open.',
  };
  return `${emailed ? 'Nothing more was sent' : 'Nothing was sent yet'}: ${why[what]} `;
}

function whoIsEmailed({ jobNumber, list }: PreNoticeWindow): string {
  const emailed = list.farms.filter((farm) => farm.hasEmail);
  const day = `Job date: ${calendarDay(list.jobDate)}.`;
  if (emailed.length === 0) return day;
  return `This emails ${emailed.length} ${emailed.length === 1 ? 'farm' : 'farms'} ${list.noFields ? 'on' : 'with acres still to spray on'} job ${jobNumber}: ${names(emailed)}. ${day}`;
}

/** What the office should check first. Warnings only: none of them stops the notice. */
function whatToCheck({ list, today }: PreNoticeWindow): Array<string | false> {
  const doubles = list.doubleEntryFields;
  return [
    list.jobDate < today && `${calendarDay(list.jobDate)} has passed. Check the day before sending.`,
    list.markedDone && 'The crew marked this job done.',
    list.noFields && `This job has no fields, so the notice goes to its customer, ${names(list.farms)}.`,
    doubles.length > 0 && `${doubles.join(', ')} ${doubles.length === 1 ? 'has two entries that may be the same pass, so its' : 'each have two entries that may be the same pass, so their'} acres left are not certain. Check Field work review.`,
    list.unlinkedAcres > 0 && unlinkedWords(list.unlinkedAcres),
    list.splitOnly.length > 0 && `${names(list.splitOnly)} ${list.splitOnly.length === 1 ? 'is' : 'are'} on this job's saved split but ${list.splitOnly.length === 1 ? 'is' : 'are'} not on this list. Check who should pay for the remaining fields before sending.`,
  ];
}

/** One line for each customer in the log. */
function customersOf(rows: readonly PreNoticeRow[], list: PreNoticeList): NamedFarm[] {
  const known = [...list.farms, ...list.splitOnly];
  return [...new Map(rows.map((row) => {
    const customerId = row.customer_id ?? row.id;
    const name = row.customer?.farm_name ?? 'Customer';
    const farm = known.find((one) => one.customerId === customerId);
    // The log has no account number, so a farm that only shares its name with a listed one is called another.
    const shown = known.some((one) => plain(one.name) === plain(name)) ? `another ${name}` : name;
    return [customerId, farm ?? { customerId, name: shown, account: null }] as const;
  })).values()];
}

/** Every notice line before spraying with its state: a new or changed one means that someone else was busy with this notice. */
export const preNoticeLogState = (rows: ReadonlyArray<PreNoticeRow>): string =>
  rows.filter((row) => row.notification_type === 'pre').map((row) => `${row.id}:${row.status}`).sort().join(',');

/** Who was told before. The lines of this page's open try are finished by the next Send, never emailed twice. */
function whoWasTold({ list, rows, openKey, silentKeys }: PreNoticeWindow) {
  const under = (row: PreNoticeRow, key: string | null) => key !== null && row.idempotency_key?.startsWith(`${key}:`) === true;
  const pre = rows.filter((row) => row.notification_type === 'pre');
  const others = pre.filter((row) => !under(row, openKey));
  const mine = customersOf(pre.filter((row) => under(row, openKey)), list);
  const told = customersOf(others.filter((row) => row.status === 'sent'), list);
  const emailedNow = (farm: NamedFarm) => list.farms.some((one) => one.customerId === farm.customerId && one.hasEmail);
  const doneNow = customersOf(pre.filter((row) => under(row, openKey) && row.status === 'sent'), list);
  const again = told.filter((farm) => emailedNow(farm) && !doneNow.some((one) => one.customerId === farm.customerId));
  const gone = told.filter((farm) => !list.farms.some((one) => one.customerId === farm.customerId));
  // An email that went out after the failed try, also by the open one, settles it. By the time it was sent: an older line can be sent later.
  const toldSince = (row: PreNoticeRow) => pre.some((one) => one.status === 'sent' && one.customer_id !== null && one.customer_id === row.customer_id
    && Date.parse(one.sent_at ?? one.created_at) > Date.parse(row.created_at));
  const unsure = customersOf(others.filter((row) => row.status !== 'sent' && row.recipient_email && !silentKeys.some((key) => under(row, key)) && !toldSince(row)), list);
  return {
    finish: mine.length > 0 && `The last try from this page did not finish. This finishes it for ${names(mine)}; anyone that try already emailed is not emailed again. If you changed an email address, reload the page first.`,
    again: again.length > 0 && `Told before, and told again now: ${names(again)}.`,
    gone: gone.length > 0 && `Told before, not on this list: ${names(gone)}.`,
    unsure: unsure.length > 0 && `An earlier try to ${names(unsure)} is marked Failed, but its email may have gone out. Check with them first.`,
  };
}

/** The window before a notice before spraying goes out. */
export function preNoticeWords(shown: PreNoticeWindow): string {
  const noEmail = shown.list.farms.filter((farm) => !farm.hasEmail);
  const told = whoWasTold(shown);
  return [
    told.finish, whoIsEmailed(shown), ...whatToCheck(shown), told.again, told.gone,
    noEmail.length > 0 && `No email on file, so only recorded: ${names(noEmail)}.`,
    told.unsure,
  ].filter(Boolean).join(' ');
}

/** What a send did, in counts. An email that went out but could not be recorded is not a failed one: saying so gets the farm called or emailed again. */
export function sendCounts(sent: number, failed: number, notRecorded: number, unclear = 0): string {
  return `${sent} sent${failed > 0 ? `; ${failed} email(s) failed` : ''}${notRecorded > 0 ? `; ${notRecorded} went out but could not be recorded as sent` : ''}${unclear > 0 ? `; ${unclear} got no clear answer and may have gone out` : ''}.`;
}

/** What to do next. The same try never emails a farm twice. */
export const sendAgainWords = (failed: number, unclear = 0) => (failed > 0 ? 'Fix and click Send again to retry.'
  : unclear > 0 ? 'Click Send again on this page to try those emails again. Nobody is emailed twice.'
    : 'Click Send again on this page to record it. Nobody is emailed twice.');

/** Minimal HTML escaping so a customer/job value with <, >, & renders safely. */
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
