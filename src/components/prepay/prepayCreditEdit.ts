/**
 * Saving an edit of one prepay credit. The stored credit is read before every save, and the form is brought up to it: only what
 * the person changed is sent, and a changed balance only while the stored one is still the balance the form shows.
 * edit_prepay_credit stores what it is sent, so an old balance would give back prepay already applied (#4309).
 * Contract: docs/plans/2026-12-31-prepay-credit-edit-CONTRACT.md.
 */
import { supabase } from '../../lib/db';

export interface EditableCredit {
  id: string;
  balance_cents: number;
  reference_number: string | null;
  bucket_label: string | null;
  notes: string | null;
}

export interface CreditEditForm {
  balance: string;
  reference_number: string;
  bucket_label: string;
  notes: string;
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

export const creditEditForm = (credit: EditableCredit): CreditEditForm => ({
  balance: (credit.balance_cents / 100).toFixed(2),
  reference_number: credit.reference_number ?? '',
  bucket_label: credit.bucket_label ?? '',
  notes: credit.notes ?? '',
});

export async function readStoredCredit(id: string): Promise<EditableCredit> {
  const { data, error } = await supabase.from('prepay_credits').select('id, balance_cents, reference_number, bucket_label, notes').eq('id', id).maybeSingle();
  if (error) throw new Error('This save was not sent, because the current balance could not be read. Try again.');
  if (!data) throw new Error('This save was not sent: the prepay credit could not be found, or you no longer have access to it.');
  return data;
}

/**
 * Brings the form up to the stored credit. A field left alone follows the stored value; a typed one stays. `unanswered` holds
 * the sends of this form whose outcome is unknown: a stored value one of them sent is this person's own, so putting the old
 * value back is a change. `balanceCents` is the typed balance, null when the amount is locked.
 */
export function planCreditEdit(shown: EditableCredit, form: CreditEditForm, balanceCents: number | null, unanswered: CreditEditRequest[], stored: EditableCredit) {
  const next = creditEditForm(stored);
  const request: CreditEditRequest = { p_credit_id: stored.id };
  const notCleared: string[] = [];
  // Something an unanswered send wrote, or someone else since: its retry key would only repeat an old answer.
  let changedSince = false;
  for (const [column, param, name] of FIELDS) {
    const old = shown[column] ?? '';
    const now = stored[column] ?? '';
    const sent = unanswered.map((r) => r[param]).filter((value) => value !== undefined);
    if (sent.length && now !== old) changedSince = true;
    if (form[column] === old && !(now !== old && sent.includes(now))) continue;
    next[column] = form[column];
    if (form[column] === now) continue;
    if (form[column]) request[param] = form[column];
    else notCleared.push(name);
  }

  const sentBalances = unanswered.map((r) => r.p_new_balance_cents).filter((value) => value !== undefined);
  const balanceNow = stored.balance_cents;
  const balanceChanged = balanceNow !== shown.balance_cents;
  if (sentBalances.length && balanceChanged) changedSince = true;
  const ownBalance = balanceChanged && sentBalances.includes(balanceNow);
  const typed = balanceCents !== null && (balanceCents !== shown.balance_cents || sentBalances.length > 0);
  let balanceMoved = false;
  if (typed && balanceCents !== balanceNow) {
    if (balanceChanged && !ownBalance) balanceMoved = true;
    else {
      request.p_new_balance_cents = balanceCents;
      next.balance = form.balance;
    }
  }
  return { form: next, request, notCleared, changedSince, balanceMoved, empty: Object.keys(request).length === 1 };
}
