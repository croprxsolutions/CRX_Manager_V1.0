import { parseLocalDate } from '../../lib/dateUtils';

/** The payment a leftover credit came from (allocation_sets, through prepay_credits.allocation_set_id). */
export interface PrepaySourcePayment {
  customer_id: string | null;
  payment_method: string | null;
  check_number: string | null;
  reference_number: string | null;
  payment_date: string | null;
}

export interface PrepayOriginFields {
  id: string;
  customer_id: string;
  reference_number: string | null;
  payment_method?: string | null;
  source_type?: string | null;
  source_reference?: string | null;
  allocation_set_id?: string | null;
  payment?: PrepaySourcePayment | null;
}

const METHODS: Record<string, string> = {
  check: 'check', cash: 'cash payment', wire: 'wire transfer', ach: 'ACH payment', credit_card: 'credit card payment',
};
// The whole text is an internal id. A real reference that only contains one is kept.
const INTERNAL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What is left of a payment, named by that payment's own number, method and date. */
function leftoverLabel(payment: PrepaySourcePayment): string {
  const number = payment.check_number?.trim() || payment.reference_number?.trim();
  const received = payment.payment_date ? `, received ${parseLocalDate(payment.payment_date).toLocaleDateString('en-US')}` : '';
  if (payment.payment_method === 'check') return `Left over from ${number ? `check #${number}` : 'a check with no number'}${received}`;
  const method = METHODS[payment.payment_method ?? ''] ?? 'payment';
  return `Left over from ${method === 'ACH payment' ? 'an' : 'a'} ${method}${number ? ` (ref ${number})` : ''}${received}`;
}

function overpaymentLabel(credit: PrepayOriginFields): string {
  // A payment of another customer is never named here.
  if (credit.payment && credit.payment.customer_id === credit.customer_id) return leftoverLabel(credit.payment);
  // Written by allocate_payment as "From payment <number>", or the payment's internal id when it had no number.
  const number = credit.source_reference?.replace(/^From payment /, '').trim();
  return number && !INTERNAL_ID.test(number) ? `Left over from payment ${number}` : 'Left over from a payment with no number';
}

/**
 * Where a prepay credit came from. Only what is recorded: money left over from a payment carries no number of its own,
 * so it is named by that payment, and a credit with nothing recorded says so.
 */
export function prepayOriginLabel(credit: PrepayOriginFields): string {
  // Staff can type a reference on any credit, so it is a check number only where the money came in as a check.
  const reference = credit.reference_number?.trim();
  const origin = credit.source_type === 'overpayment' ? overpaymentLabel(credit)
    : credit.source_type === 'opening_balance' ? 'Opening balance credit' : null;
  if (origin) return reference ? `${origin} · Reference ${reference}` : origin;
  if (reference) return credit.payment_method && credit.payment_method !== 'check' ? `Reference ${reference}` : `Check #${reference}`;
  return 'No check number recorded';
}

/** Credits that came in together share a card: the same payment, else the same check number or kind of source. */
export const prepayOriginKey = (credit: PrepayOriginFields): string =>
  credit.allocation_set_id ? `payment:${credit.allocation_set_id}` : `origin:${prepayOriginLabel(credit)}`;
