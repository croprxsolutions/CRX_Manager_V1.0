import { supabase } from './db';
import { chunkIds } from './dispatchDisplay';
import { formatCents } from './money';

export const DELETED_SHARES_CHECK_FAILED_MESSAGE =
  'The split could not be checked for deleted invoices, so nothing was posted. Try again.';

// Leaves room for about 100 invoices in each split under the 1,000-row cap on a read.
const GROUPS_PER_READ = 10;
const READ_CAP = 1000;

interface SplitMemberRow {
  id: string;
  invoice_number: string;
  invoice_group_id: string;
  customer_id: string;
  total_amount_cents: number;
  status: string;
  deleted_at: string | null;
  customer: { farm_name: string | null } | null;
}

/**
 * What to say before posting these splits when a payer's invoice in one of them was deleted: who, which invoice and how
 * much will not be billed. Null when nobody was left out. A warning, never a gate (Mason, 2027-01-02). Posting a split
 * bills only the invoices still in it, so without this nobody is told that a payer is skipped.
 *
 * A payer who still has an open invoice in the same split is billed, so an older deleted one is not named. Deleting a draft
 * of a sale split by field also cancels it, and the database then refuses to post that split at all, so "post anyway" would
 * be untrue: cancelled ones are not named. Reads with the person's own access: an invoice they cannot open is not named.
 * Throws when the read fails; the caller shows DELETED_SHARES_CHECK_FAILED_MESSAGE and does not ask to post.
 */
export async function deletedShareWarning(groupIds: readonly (string | null | undefined)[]): Promise<string | null> {
  const ids = [...new Set(groupIds.filter((g): g is string => Boolean(g)))];
  const reads = await Promise.all(chunkIds(ids, GROUPS_PER_READ).map(async (chunk) => {
    const { data, error } = await supabase
      .from('invoices')
      .select('id, invoice_number, invoice_group_id, customer_id, total_amount_cents, status, deleted_at, customer:customers!invoices_customer_id_fkey(farm_name)')
      .in('invoice_group_id', chunk)
      .order('invoice_number');
    if (error) throw error;
    if (!Array.isArray(data) || data.length >= READ_CAP) throw new Error('The split could not be read in full');
    return data as unknown as SplitMemberRow[];
  }));
  const rows = reads.flat().filter((r) => r.status !== 'cancelled');
  const payerKey = (r: SplitMemberRow) => `${r.invoice_group_id}:${r.customer_id}`;
  const billed = new Set(rows.filter((r) => !r.deleted_at && r.status !== 'voided').map(payerKey));
  const left = rows.filter((r) => r.deleted_at && !billed.has(payerKey(r)));
  if (left.length === 0) return null;
  const each = left.map((r) => `${r.customer?.farm_name || 'a payer not shown'} ${formatCents(Number(r.total_amount_cents))} (${r.invoice_number})`);
  return left.length === 1
    ? `An invoice in this split was deleted, so this payer will not be billed: ${each[0]}.`
    : `Invoices in the split were deleted, so these will not be billed: ${each.join('; ')}.`;
}
