// Whether a tank-stock job's unposted invoice can be posted. The database looks at every invoice of the job's set, also the ones
// this login cannot open, so what this page can see never decides it.
import { billingProblem, postBlockedText, readFieldJobInvoices } from '../jobs/fieldJobBillingModel';

export interface TankJobPosting { canPost: boolean; why: string | null }
/** Nothing is known against it: posting itself then decides. */
export const POSTING_DECIDES: TankJobPosting = { canPost: true, why: null };

export async function readTankJobPosting(jobId: string | null, invoiceId: string): Promise<TankJobPosting> {
  if (!jobId) return POSTING_DECIDES;
  try {
    const { set } = await readFieldJobInvoices(jobId);
    // Another invoice of the set is not under this person's name, and the set is posted whole.
    if (set?.hidden) return { canPost: false, why: postBlockedText('NOT_YOURS') };
    if (!set?.invoices.some((invoice) => invoice.invoice_id === invoiceId)) return POSTING_DECIDES;
    return { canPost: set.can_post, why: postBlockedText(set.post_blocked_by) };
  } catch (error) {
    // This reports a fault. Posting asks for no Jobs page, so a person who may not read the job may still post.
    billingProblem(error);
    return POSTING_DECIDES;
  }
}
