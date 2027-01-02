// A field invoice typed by hand and a spray job that may be the same work (20270510150000). Advice only: nothing here stops a bill.
// Contract: docs/plans/2027-01-02-hand-made-field-invoice-warning-CONTRACT.md
import { useEffect, useState } from 'react';
import { assertRpcResult, supabase } from '../../lib/db';
import { Sentry } from '../../lib/sentry';
import { toSentryError } from '../../lib/sentryError';
import { day } from '../jobs/fieldWorkReviewModel';

/** Every value is null for an invoice this person may not open. */
export interface HandMadeBill { invoice_id: string | null; invoice_number: string | null; invoice_date: string | null; status: string | null }
export interface LikelyJob { job_id: string; job_number: string; job_date: string; billed: boolean }
/** What a check has to say. Only 'done' with no rows means that nothing was found. */
export type Lookup<T> = { state: 'off' } | { state: 'checking' } | { state: 'failed' } | { state: 'done'; rows: T[] };

export const NOT_CHECKED = 'Could not check whether this work is already billed.';

const isText = (v: unknown): v is string => typeof v === 'string' && v !== '';
function rowsOf<T>(answer: unknown, fits: (row: Record<string, unknown>) => boolean): T[] {
  if (!Array.isArray(answer) || !answer.every((row) => typeof row === 'object' && row !== null && fits(row as Record<string, unknown>))) {
    throw new Error('The hand-made bill check gave an answer that cannot be read');
  }
  return answer as T[];
}

export async function readHandMadeBills(jobId: string): Promise<HandMadeBill[]> {
  const { data, error } = await supabase.rpc('get_hand_made_bills_for_job', { p_job_id: jobId });
  if (error) throw error;
  return rowsOf(assertRpcResult(data, 'get_hand_made_bills_for_job'), (b) => (b.invoice_id === null
    ? b.invoice_number === null
    : isText(b.invoice_id) && isText(b.invoice_number) && isText(b.invoice_date) && isText(b.status)));
}

export async function readLikelyJobs(fieldIds: string[], productIds: string[], invoiceDate: string): Promise<LikelyJob[]> {
  const { data, error } = await supabase.rpc('get_jobs_like_hand_made_invoice', {
    p_field_ids: fieldIds, p_product_ids: productIds, p_invoice_date: invoiceDate,
  });
  if (error) throw error;
  return rowsOf(assertRpcResult(data, 'get_jobs_like_hand_made_invoice'), (j) => isText(j.job_id) && isText(j.job_number)
    && isText(j.job_date) && typeof j.billed === 'boolean');
}

/** Asks again whenever `key` changes or comes back from null, and keeps only the newest answer. `read` is used as it was at that moment. */
export function useLookup<T>(key: string | null, read: () => Promise<T[]>): Lookup<T> {
  const [answer, setAnswer] = useState<{ key: string; lookup: Lookup<T> } | null>(null);
  useEffect(() => {
    if (key === null) return undefined;
    let newest = true;
    read().then(
      (rows) => { if (newest) setAnswer({ key, lookup: { state: 'done', rows } }); },
      (error: unknown) => {
        Sentry.captureException(toSentryError(error), { extra: { context: 'hand_made_bill_check' } });
        if (newest) setAnswer({ key, lookup: { state: 'failed' } });
      },
    );
    return () => { newest = false; setAnswer(null); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- key stands for everything read uses
  }, [key]);
  if (key === null) return { state: 'off' };
  return answer?.key === key ? answer.lookup : { state: 'checking' };
}

export const SHOWN = 3;
/** The first few by name, then how many more. */
export function listed(names: string[]): string {
  const more = names.length - SHOWN;
  return more > 0 ? `${names.slice(0, SHOWN).join(', ')} and ${more} more` : names.join(', ');
}
export const billName = (b: HandMadeBill) => (b.invoice_number === null
  ? 'an invoice you cannot open'
  : `${b.invoice_number} (${b.status}, ${day(b.invoice_date)})`);
export const jobName = (j: LikelyJob) => `${j.job_number} (${day(j.job_date)}, ${j.billed ? 'already billed' : 'not billed yet'})`;

/** The words added to a question that bills a job. Empty when nothing was found. */
export function billingQuestionNote(lookup: Lookup<HandMadeBill>): string {
  if (lookup.state === 'off') return '';
  if (lookup.state === 'checking') return ' Checking whether this work is already billed…';
  if (lookup.state === 'failed') return ` ${NOT_CHECKED}`;
  return lookup.rows.length === 0 ? '' : ` This work may already be on a hand-made invoice: ${listed(lookup.rows.map(billName))}. Check before you bill it again.`;
}
