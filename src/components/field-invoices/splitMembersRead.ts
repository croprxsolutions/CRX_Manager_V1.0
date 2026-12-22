import { INVOICES_POSTABLE } from '../../lib/costFields';
import { supabaseUntyped } from '../../lib/db';
import { Sentry } from '../../lib/sentry';
import { toSentryError } from '../../lib/sentryError';
import { isOpenDraft, type SplitMember } from './splitDraftMembers';

export const memberNames = (members: Array<{ invoice_number?: string | null }>) =>
  members.map((m) => m.invoice_number || 'a draft with no number').join(', ');

type MemberWithJob = SplitMember & { job_id: string | null };

/** Every invoice still in this split's group right now, cancelled and deleted ones too. Throws when it cannot be read. */
async function readSplitMembers(setId: string): Promise<MemberWithJob[]> {
  const { data, error } = await supabaseUntyped
    .from(INVOICES_POSTABLE)
    .select('id, customer_id, invoice_number, status, deleted_at, job_id, invoice_post_version:invoice_postable_version')
    .eq('field_app_billing_set_id', setId)
    .not('invoice_group_id', 'is', null)
    .order('invoice_number');
  if (error) throw error;
  if (!Array.isArray(data)) throw new Error('The split invoice read returned no list');
  return data as MemberWithJob[];
}

/**
 * After the server refused to save a split again (#4430): which invoices closed it and what to do next. Null when that
 * can't be read, so the caller shows the server's own message. The job is the saved invoices', not whatever the page's job
 * box says now, and not the split record's: a sales rep can't read that record once every invoice is deleted. `onPage` is asked after the reads: false once the user has left the page the message would point at.
 */
export async function closedSplitMessage(setId: string, onPage: () => boolean): Promise<string | null> {
  let members: MemberWithJob[];
  try {
    members = await readSplitMembers(setId);
  } catch (err) {
    Sentry.captureException(toSentryError(err), { tags: { action: 'read_closed_split' } });
    return null;
  }
  const open = members.filter(isOpenDraft);
  if (open.length === members.length) return null;
  const voided = members.filter((m) => m.status === 'voided');
  const cancelled = members.filter((m) => m.status !== 'voided' && (m.deleted_at || m.status === 'cancelled'));
  const posted = members.filter((m) => ![...open, ...voided, ...cancelled].includes(m));
  const found = ([['Cancelled', cancelled], ['Voided', voided], ['Posted', posted]] as const)
    .filter(([, list]) => list.length > 0).map(([word, list]) => `${word}: ${memberNames(list)}.`).join(' ');
  let next = members.some((m) => m.job_id)
    ? 'This job can’t go on a split again; bill it as a regular field invoice.'
    : `To bill this work, ${onPage() ? 'reload this page and ' : ''}start a new split.`;
  // Billing it again while part of it is still billed or waiting to be would charge a customer twice.
  if (posted.length > 0) next = 'Check it on Field Invoices before billing this work again.';
  else if (open.length > 0) next = `First ask an admin to cancel the rest (${memberNames(open)}). ${next}`;
  return `Nothing was saved, because this split changed after you saved it. ${found} ${next}`;
}
