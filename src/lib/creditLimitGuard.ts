import { assertRpcResult, supabase, supabaseUntyped } from './db';
import { formatCents, formatExactCents } from './money';
import { Sentry } from './sentry';
import type { CustomerCreditExposure } from '../types';

export interface CreditLimitParams {
  customerId: string;
  newAmountCents: number;
  /** The amount is on saved invoices, which the customer's exposure already includes, so it is not added again. */
  alreadyInExposure?: boolean;
  /** Names the payer in the warning when their customer record cannot be read. */
  payerName?: string;
  /** The payer has more than one invoice in this post, so the warning says "these invoices". */
  severalInvoices?: boolean;
}

export type CreditLimitResult =
  | { status: 'ok' }
  | { status: 'over'; message: string }
  /** A read failed: the limit is unknown, never a pass. */
  | { status: 'unverified' };

export const CREDIT_LIMIT_UNVERIFIED_MESSAGE =
  'Could not verify credit limit. Please refresh and try again before completing this transaction.';

/**
 * The customer's credit limit and whole open exposure in cents, from customer_credit_exposure
 * (draft, unposted, posted and overdue invoices, not deleted, no negative balances). The server
 * reads every rep's invoices: a sales rep's own read only sees the invoices they created or sell,
 * so a draft or invoice held by another rep made the customer look under the limit (Sol on #1132).
 * Throws when the answer is not a whole-cent amount.
 */
export async function creditExposure(customerId: string): Promise<{ limitCents: number | null; exposureCents: number }> {
  // Not in the generated database types yet (added by #1138).
  const { data, error } = await supabaseUntyped.rpc('customer_credit_exposure', { p_customer_id: customerId });
  if (error) throw error;
  const result = assertRpcResult<Partial<CustomerCreditExposure>>(data, 'customer_credit_exposure');
  const exposureCents = result.exposure_cents;
  if (typeof exposureCents !== 'number' || !Number.isSafeInteger(exposureCents) || exposureCents < 0) {
    throw new Error('customer_credit_exposure returned no usable exposure.');
  }
  // Only an explicit null is "no limit" (the server returns a stored 0 or negative limit as null);
  // a missing field is an answer nobody can trust. Anything else must be positive whole cents.
  if (!('credit_limit_cents' in result)) throw new Error('customer_credit_exposure returned no credit limit field.');
  const limitCents = result.credit_limit_cents;
  if (limitCents !== null && (typeof limitCents !== 'number' || !Number.isSafeInteger(limitCents) || limitCents <= 0)) {
    throw new Error('customer_credit_exposure returned a credit limit that is not whole cents.');
  }
  return { limitCents, exposureCents };
}

/** One line for the quote header (To-Do 1.8): open balance against the limit. Money only, never cost or margin. */
// Exact bigint formatting: these are whole cents already checked by creditExposure.
const money = (cents: number) => formatExactCents(BigInt(cents));

export function describeCreditStatus({ limitCents, exposureCents }: { limitCents: number | null; exposureCents: number }): { over: boolean; text: string } {
  if (limitCents === null) return { over: false, text: `No credit limit · ${money(exposureCents)} open` };
  const overBy = exposureCents - limitCents;
  if (overBy > 0) {
    return { over: true, text: `Over credit limit by ${money(overBy)} (${money(exposureCents)} open of ${money(limitCents)})` };
  }
  return { over: false, text: `${money(limitCents - exposureCents)} credit available (${money(exposureCents)} open of ${money(limitCents)})` };
}

/** The customer's name for the warning. The warning still shows if this read fails. */
async function customerName(customerId: string, fallback = 'This customer'): Promise<string> {
  const { data } = await supabase.from('customers').select('farm_name').eq('id', customerId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  return data?.farm_name || fallback;
}

/**
 * Whether a new amount keeps the customer within their credit limit. A read that fails, or
 * answers with no usable limit or exposure, is `unverified` — the old code read a failed customer
 * read as "no limit set" and passed.
 */
export async function evaluateCreditLimit({ customerId, newAmountCents, alreadyInExposure, payerName, severalInvoices }: CreditLimitParams): Promise<CreditLimitResult> {
  // An amount that is not whole cents cannot be compared to the limit, so it is never a pass.
  if (!Number.isSafeInteger(newAmountCents)) return { status: 'unverified' };
  if (!customerId || newAmountCents <= 0) return { status: 'ok' };

  try {
    const { limitCents, exposureCents } = await creditExposure(customerId);
    if (limitCents === null) return { status: 'ok' };

    const overBy = exposureCents + (alreadyInExposure ? 0 : newAmountCents) - limitCents;
    if (overBy > 0) {
      const name = await customerName(customerId, payerName || undefined);
      return {
        status: 'over',
        message: alreadyInExposure
          ? `${name} is ${formatCents(overBy)} over their ${formatCents(limitCents)} credit limit, counting ${severalInvoices ? 'these invoices' : 'this invoice'}.`
          : `This will put ${name} ${formatCents(overBy)} over their ${formatCents(limitCents)} credit limit.`,
      };
    }
    return { status: 'ok' };
  } catch (error) {
    Sentry.captureException(error, { tags: { guardrail: 'credit_limit' } });
    return { status: 'unverified' };
  }
}

/** A saved invoice about to post. */
export interface CreditInvoice {
  customerId: string;
  cents: number;
  payerName?: string;
}

/**
 * One credit check per customer for saved invoices about to post, whose balances their exposure already includes.
 * An invoice of $0 or less is left out: the exposure counts it as nothing, so it must not cancel out another one's check.
 * An amount that is not whole cents makes that customer's check fail instead of adding up to a clean total.
 */
export function creditPayers(invoices: readonly CreditInvoice[]): CreditLimitParams[] {
  const payers = new Map<string, CreditLimitParams>();
  const posting = new Map<string, number>();
  for (const { customerId } of invoices) posting.set(customerId, (posting.get(customerId) ?? 0) + 1);
  for (const { customerId, cents, payerName } of invoices) {
    const wholeCents = Number.isSafeInteger(cents);
    if (wholeCents && cents <= 0) continue;
    const earlier = payers.get(customerId);
    payers.set(customerId, {
      customerId,
      newAmountCents: (earlier?.newAmountCents ?? 0) + (wholeCents ? cents : NaN),
      alreadyInExposure: true,
      payerName: earlier?.payerName || payerName,
      severalInvoices: posting.get(customerId)! > 1 || undefined,
    });
  }
  return [...payers.values()];
}

// How many customers are checked at once when a long list posts.
const CHECKS_AT_ONCE = 10;

/**
 * The credit part of the post question: every customer these saved invoices put, or leave, over their limit. Null when none
 * is. A warning, never a gate (Mason, 2027-01-02: every screen that posts says it, and staff can post anyway). A limit that
 * cannot be read is not a pass: show `message` and do not ask to post.
 */
export async function creditPostWarning(
  invoices: readonly CreditInvoice[],
): Promise<{ ok: true; warning: string | null } | { ok: false; message: string }> {
  const payers = creditPayers(invoices);
  const over: string[] = [];
  const unread: string[] = [];
  for (let i = 0; i < payers.length; i += CHECKS_AT_ONCE) {
    const batch = payers.slice(i, i + CHECKS_AT_ONCE);
    // An invoice that came without its customer was not checked, so it is never a pass.
    const results = await Promise.all(batch.map((p): Promise<CreditLimitResult> | CreditLimitResult => (p.customerId ? evaluateCreditLimit(p) : { status: 'unverified' })));
    for (const [n, r] of results.entries()) {
      if (r.status === 'over') over.push(r.message);
      if (r.status === 'unverified') unread.push(batch[n].payerName || await customerName(batch[n].customerId, 'a customer'));
    }
    if (unread.length > 0) return { ok: false, message: `The credit limit could not be checked for ${unread.join(', ')}, so nothing was posted. Try again.` };
  }
  return { ok: true, warning: over.length > 0 ? over.join(' ') : null };
}
