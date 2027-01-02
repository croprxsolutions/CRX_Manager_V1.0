/**
 * The notice before spraying: who would be told, and when a try can no longer be finished. Contract:
 * docs/plans/2026-12-29-before-spraying-notice-farms-CONTRACT.md. The server decides; the job page asks, compares and sends.
 */
import { assertRpcResult, hasRpcCode, RpcErrorCodes, supabase } from './db';
import { fingerprintIntentPayload, getIdempotencyBindingRejection } from './idempotency';
import { markSent, NoticeUnread, READ_LIMIT_MS, within } from './jobPostNotice';
import { pageRefusal } from './pageRefusal';
import type { PreNoticeList, PreNotificationTemplate } from './preNotification';

const isText = (value: unknown): value is string => typeof value === 'string';
function farmOf(raw: unknown) {
  const farm = raw as Record<string, unknown> | null;
  if (!isText(farm?.customer_id)) throw new Error('preview_job_pre_notice: farm not understood');
  return { customerId: farm.customer_id, name: isText(farm.farm_name) ? farm.farm_name : 'Customer', account: isText(farm.account_number) ? farm.account_number : null };
}
function listOf(answer: Record<string, unknown>): PreNoticeList {
  const { job_date: jobDate, marked_done: markedDone, no_fields: noFields, double_entry_fields: doubles, unlinked_acres: unlinked, farms, split_only_farms: splitOnly } = answer;
  if (!isText(jobDate) || !/^\d{4}-\d{2}-\d{2}$/.test(jobDate) || typeof markedDone !== 'boolean' || typeof noFields !== 'boolean'
    || !Array.isArray(doubles) || !doubles.every(isText) || typeof unlinked !== 'number' || !Array.isArray(farms) || !Array.isArray(splitOnly)) {
    throw new Error('preview_job_pre_notice: answer not understood');
  }
  return {
    jobDate, markedDone, noFields, doubleEntryFields: doubles, unlinkedAcres: unlinked, splitOnly: splitOnly.map(farmOf),
    farms: farms.map((raw) => {
      const hasEmail = (raw as Record<string, unknown> | null)?.has_email;
      if (typeof hasEmail !== 'boolean') throw new Error('preview_job_pre_notice: farm not understood');
      return { ...farmOf(raw), hasEmail };
    }),
  };
}

export const PRE_NOTICE_TOO_LATE = 'A pre-notification can only be sent on a scheduled or in-progress job.';
/** The server's plain "no", in words; null for anything else. */
export function preNoticeRefusal(error: unknown): string | null {
  if (hasRpcCode(error, RpcErrorCodes.INSUFFICIENT_ROLE)) return 'Only admin or sales can send notifications.';
  if (hasRpcCode(error, RpcErrorCodes.JOB_NOT_PRE_NOTIFIABLE)) return PRE_NOTICE_TOO_LATE;
  return pageRefusal(error);
}

async function askForList(jobId: string): Promise<PreNoticeList> {
  const { data, error } = await supabase.rpc('preview_job_pre_notice', { p_job_id: jobId });
  if (error) throw error;
  return listOf(assertRpcResult<Record<string, unknown>>(data, 'preview_job_pre_notice'));
}
/**
 * Who would be told now. A slow or failed read, a database without this answer, or an answer not understood sends nothing.
 * emailed: some of the try at hand is already out.
 */
export async function readPreNoticeList(jobId: string, emailed: boolean): Promise<PreNoticeList> {
  try {
    return await within(READ_LIMIT_MS, askForList(jobId));
  } catch (error) {
    throw new NoticeUnread(preNoticeRefusal(error) ?? `We couldn't check who would be told, so nothing ${emailed ? 'more ' : ''}was sent. Try again.`, error);
  }
}

/** An email that is out while its line in the log still says Failed. text: null when an earlier press sent it. */
export interface OwedMark { notificationId: string; text: { subject: string; body: string } | null }
/** Marks what an earlier press could not, whatever became of its try. What still fails stays for the next press. */
export async function markOwed(owed: { current: OwedMark[] }, performedBy: string | undefined, report: (error: unknown) => void): Promise<void> {
  for (const one of [...owed.current]) {
    try {
      await markSent(one.notificationId, one.text, performedBy);
      owed.current = owed.current.filter((other) => other !== one);
    } catch (error) {
      report(error);
    }
  }
}

/** What a try stands on: the farms, who has an email, and the job's date. A try whose list differs is never finished. */
export const preNoticeRef = (list: PreNoticeList): string =>
  JSON.stringify([list.jobDate, list.farms.map((farm) => `${farm.customerId}:${farm.hasEmail}`).sort()]);

/**
 * The text saved before any email. It names no farm: each farm's own is saved when its email goes out. Another list or wording is
 * another text, so the server refuses it under an old key.
 */
export function preNoticeLogText(jobNumber: string, list: PreNoticeList, template: PreNotificationTemplate): { subject: string; message: string } {
  const subject = `Notice before spraying for job ${jobNumber}`;
  const ref = fingerprintIntentPayload([preNoticeRef(list), template]).slice(-8);
  return { subject, message: `${subject}, job date ${list.jobDate}. Each farm's own text is saved when its email goes out. Ref ${ref}` };
}

/** What the server saved is exactly what was confirmed. An older database gives no date, and then it is not. */
export const savedAsConfirmed = (saved: { job_date?: string | null; recipients: Array<{ customer_id: string; has_email: boolean }> }, list: PreNoticeList): boolean =>
  saved.job_date === list.jobDate && saved.recipients.length === list.farms.length
  && list.farms.every((farm) => saved.recipients.some((r) => r.customer_id === farm.customerId && r.has_email === farm.hasEmail));

/** Between two emails: why the rest must wait, or null while the farms, who has an email and the job's date are still these. */
export async function preNoticeStopNow(jobId: string, list: PreNoticeList): Promise<{ over: boolean; words: string } | null> {
  const changed = { over: true, words: "Stopped: the farms, the job's date or its status changed, so nobody else was emailed. Open the notice again and check the list." };
  try {
    return preNoticeRef(await readPreNoticeList(jobId, true)) === preNoticeRef(list) ? null : changed;
  } catch (error) {
    const reason = error instanceof NoticeUnread ? error.reason : error;
    if (hasRpcCode(reason, RpcErrorCodes.JOB_NOT_PRE_NOTIFIABLE) || hasRpcCode(reason, RpcErrorCodes.JOB_NOT_FOUND)) return changed;
    return { over: false, words: `Stopped: ${pageRefusal(reason) ?? 'the list could not be checked again, so nobody else was emailed. Click Send again to finish.'}` };
  }
}

/** A definite answer that this try can never be finished with its key: what changed, or null for any other error. */
export function preNoticeTryIsOver(error: unknown): 'farms' | 'wording' | 'receipt' | null {
  if (hasRpcCode(error, RpcErrorCodes.NO_RECIPIENTS) || hasRpcCode(error, RpcErrorCodes.NO_RECIPIENTS_LEFT)) return 'farms';
  if (hasRpcCode(error, RpcErrorCodes.IDEMPOTENCY_INTENT_MISMATCH)) return 'wording';
  // The server's own record of the try is lost, unreadable or another person's: repeating it only repeats the refusal.
  return getIdempotencyBindingRejection(error) ? 'receipt' : null;
}
