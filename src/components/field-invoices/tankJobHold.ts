// Closed tank-stock jobs with no invoice that are not going to be billed, and why. The unbilled list still shows them, without a
// way to bill them. Contract: docs/plans/field-application/CONTRACT-field-billing.md.
import { assertRpcResult, supabaseUntyped } from '../../lib/db';
import type { FieldJobsOnHold } from '../../types';
import { billingProblem, unknownAnswer } from '../jobs/fieldJobBillingModel';
import { day } from '../jobs/fieldWorkReviewModel';

const HOLD_TEXT: Record<FieldJobsOnHold['jobs'][number]['hold'], string> = { BEFORE_START_DATE: 'Before CRX billing', NOTHING_SPRAYED: 'Nothing was sprayed' };

/** What to show for each job on hold. A failed read, or a hold with no words here, holds nothing: the job itself says why it cannot be billed. */
export async function readTankJobHolds(): Promise<Map<string, { text: string; detail: string | null }>> {
  const holds = new Map<string, { text: string; detail: string | null }>();
  try {
    const { data, error } = await supabaseUntyped.rpc('get_field_jobs_on_hold');
    if (error) throw error;
    const answer = assertRpcResult<FieldJobsOnHold>(data, 'get_field_jobs_on_hold');
    for (const job of answer.jobs) {
      const text = (HOLD_TEXT as Record<string, string>)[job.hold] ?? unknownAnswer('a hold', job.hold, '');
      if (text) holds.set(job.job_id, { text, detail: job.hold === 'BEFORE_START_DATE' && job.first_spray_day ? `First sprayed ${day(job.first_spray_day)}` : null });
    }
  } catch (error) {
    // This reports a fault. Someone who may see invoices but not jobs is refused, as meant.
    billingProblem(error);
  }
  return holds;
}
