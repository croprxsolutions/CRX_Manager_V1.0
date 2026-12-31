/**
 * Saving an edit of one prepay credit. Only what was changed is sent, and a changed balance only while the stored one is still
 * the balance the form shows: edit_prepay_credit stores what it is sent, so an old balance would give back prepay already
 * applied (#4309). Contract: docs/plans/2026-12-31-prepay-credit-edit-CONTRACT.md.
 */
import { supabase } from '../../lib/db';

export interface EditableCredit {
  id: string;
  balance_cents: number;
  reference_number: string | null;
  bucket_label: string | null;
  notes: string | null;
}

export interface CreditEditRequest {
  p_credit_id: string;
  p_new_balance_cents?: number;
  p_reference_number?: string;
  p_bucket_label?: string;
  p_notes?: string;
}

const FIELDS = [
  ['reference_number', 'p_reference_number', 'reference'],
  ['bucket_label', 'p_bucket_label', 'bucket'],
  ['notes', 'p_notes', 'note'],
] as const;

/** The changed fields, and those emptied: the database keeps the old value of an emptied field. */
export function creditEditRequest(credit: EditableCredit, form: { reference_number: string; bucket_label: string; notes: string }, balanceCents: number | null) {
  const request: CreditEditRequest = { p_credit_id: credit.id };
  const notCleared: string[] = [];
  if (balanceCents !== null && balanceCents !== credit.balance_cents) request.p_new_balance_cents = balanceCents;
  for (const [column, param, name] of FIELDS) {
    if (form[column] === (credit[column] ?? '')) continue;
    if (form[column]) request[param] = form[column];
    else notCleared.push(name);
  }
  return { request, notCleared, empty: Object.keys(request).length === 1 };
}

/** The stored balance is neither the form's nor the typed one: nothing was sent. */
export class CreditBalanceMovedError extends Error {
  readonly balanceCents: number;
  constructor(balanceCents: number) {
    super('PREPAY_CREDIT_BALANCE_MOVED');
    this.balanceCents = balanceCents;
  }
}

/** Throws unless a changed balance may still be sent. Checked before every send, repeats included. */
export async function checkStoredBalance(credit: EditableCredit, request: CreditEditRequest): Promise<void> {
  if (request.p_new_balance_cents === undefined) return;
  const { data, error } = await supabase.from('prepay_credits').select('id, balance_cents').eq('id', credit.id).maybeSingle();
  if (error) throw new Error('Nothing was saved, because the current balance could not be read. Try again.');
  if (!data) throw new Error('Nothing was saved: this prepay credit no longer exists.');
  // Already the typed amount: an earlier send lost its reply, and storing it again changes nothing.
  if (data.balance_cents !== credit.balance_cents && data.balance_cents !== request.p_new_balance_cents) {
    throw new CreditBalanceMovedError(data.balance_cents);
  }
}
