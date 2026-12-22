import { INVOICES_POSTABLE } from '../../lib/costFields';
import { supabaseUntyped } from '../../lib/db';
import { Sentry } from '../../lib/sentry';
import { toSentryError } from '../../lib/sentryError';
import { isOpenDraft, type SplitMember } from './splitDraftMembers';

export const memberNames = (members: Array<{ invoice_number?: string | null }>) =>
  members.map((m) => m.invoice_number || 'a draft with no number').join(', ');

/** Every invoice still in this split's group right now, cancelled and deleted ones too. Throws when it cannot be read. */
export async function readSplitMembers(setId: string): Promise<SplitMember[]> {
  const { data, error } = await supabaseUntyped
    .from(INVOICES_POSTABLE)
    .select('id, customer_id, invoice_number, status, deleted_at, invoice_post_version:invoice_postable_version')
    .eq('field_app_billing_set_id', setId)
    .not('invoice_group_id', 'is', null);
  if (error) throw error;
  if (!Array.isArray(data)) throw new Error('The split invoice read returned no list');
  return data as SplitMember[];
}

/**
 * Why a saved split must not be saved again, or null when every invoice in it is still an open draft (#4430). A re-save
 * makes new invoices for any that were removed, so an admin's cancel would come undone.
 */
export async function splitResaveProblem(setId: string, hasSourceJob: boolean, shown: Array<{ invoice_number?: string | null }>): Promise<string | null> {
  const which = shown.length > 0 ? ` (${memberNames(shown)})` : '';
  let members: SplitMember[];
  try {
    members = await readSplitMembers(setId);
  } catch (err) {
    Sentry.captureException(toSentryError(err), { tags: { action: 'check_split_before_resave' } });
    return `Nothing was saved, because the saved split${which} could not be checked. Try again.`;
  }
  if (members.length === 0) return `Nothing was saved, because the invoices in this split${which} could not be found. Ask an admin to check it.`;
  const open = members.filter(isOpenDraft);
  if (open.length === members.length) return null;
  const voided = members.filter((m) => m.status === 'voided');
  const cancelled = members.filter((m) => m.status !== 'voided' && (m.deleted_at || m.status === 'cancelled'));
  const posted = members.filter((m) => ![...open, ...voided, ...cancelled].includes(m));
  const found = ([['Cancelled', cancelled], ['Voided', voided], ['Posted', posted]] as const)
    .filter(([, list]) => list.length > 0).map(([word, list]) => `${word}: ${memberNames(list)}.`).join(' ');
  let next = hasSourceJob
    ? 'This job can’t go on a split again; bill it as a regular field invoice.'
    : 'To bill this work, reload this page and start a new split.';
  // Billing it again while part of it is still billed or waiting to be would charge a customer twice.
  if (posted.length > 0) next = 'Check it on Field Invoices before billing this work again.';
  else if (open.length > 0) next = `First ask an admin to cancel the rest (${memberNames(open)}). ${next}`;
  return `Nothing was saved, because this split changed after you saved it. ${found} ${next}`;
}
