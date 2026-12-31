/**
 * Saving an edit of one prepay credit. The stored credit is read before every save, and the form is brought up to it: only what
 * the person changed is sent, and a changed balance only while the stored one is still the balance the form shows.
 * edit_prepay_credit stores what it is sent, so an old balance would give back prepay already applied (#4309).
 * Contract: docs/plans/2026-12-31-prepay-credit-edit-CONTRACT.md.
 */
import { supabase } from '../../lib/db';
import { centsToDollarInput } from '../../lib/money';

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

/** A send whose answer never came: the form is held on it until it is settled. */
export interface UnansweredEdit {
  request: CreditEditRequest;
  keptNote: string;
  /** When it was first sent. */
  since: number;
}

const FIELDS = [
  ['reference_number', 'p_reference_number', 'reference'],
  ['bucket_label', 'p_bucket_label', 'bucket'],
  ['notes', 'p_notes', 'note'],
] as const;

export const creditEditForm = (credit: EditableCredit): CreditEditForm => ({
  balance: centsToDollarInput(credit.balance_cents),
  reference_number: credit.reference_number ?? '',
  bucket_label: credit.bucket_label ?? '',
  notes: credit.notes ?? '',
});

export async function readStoredCredit(id: string): Promise<EditableCredit> {
  const { data, error } = await supabase.from('prepay_credits').select('id, balance_cents, reference_number, bucket_label, notes').eq('id', id)
    .abortSignal(AbortSignal.timeout(15_000)).maybeSingle();
  if (error) throw new Error('This save was not sent, because the current balance could not be read. Try again.');
  if (!data) throw new Error('This save was not sent: the prepay credit could not be found, or you no longer have access to it.');
  // The form cannot show such an amount, and must not send 0 for it.
  if (!Number.isSafeInteger(data.balance_cents)) throw new Error('This save was not sent: the balance is too large to edit here.');
  return data;
}

/**
 * Brings the form up to the stored credit: a field left alone follows the stored value, a typed one stays, and only what then
 * differs is sent. `balanceCents` is the typed balance, null when the amount is locked. `balanceMoved`: the balance was changed
 * here and by someone else, so nothing may be sent.
 */
function planNewEdit(shown: EditableCredit, form: CreditEditForm, balanceCents: number | null, stored: EditableCredit) {
  const next = creditEditForm(stored);
  const request: CreditEditRequest = { p_credit_id: stored.id };
  const notCleared: string[] = [];
  for (const [column, param, name] of FIELDS) {
    if (form[column] === (shown[column] ?? '')) continue;
    next[column] = form[column];
    if (form[column] === (stored[column] ?? '')) continue;
    if (form[column]) request[param] = form[column];
    else notCleared.push(name);
  }
  let balanceMoved = false;
  if (balanceCents !== null && balanceCents !== shown.balance_cents) {
    balanceMoved = stored.balance_cents !== shown.balance_cents;
    if (!balanceMoved) {
      request.p_new_balance_cents = balanceCents;
      next.balance = form.balance;
    }
  }
  return {
    form: next,
    request,
    balanceMoved,
    empty: Object.keys(request).length === 1,
    keptNote: notCleared.length ? `The ${notCleared.join(' and ')} was not cleared: it can be replaced, but not emptied.` : '',
  };
}

/**
 * What this press of Save does. A held form repeats its unanswered save, a changed balance only while the stored one is still
 * the form's, or already the one sent. `form` is null when the form stays as it is.
 */
export function planCreditEdit(shown: EditableCredit, form: CreditEditForm, balanceCents: number | null, stored: EditableCredit, unanswered: UnansweredEdit | null) {
  const plan = planNewEdit(shown, form, balanceCents, stored);
  if (!unanswered) return { ...plan, since: Date.now() };
  // The database remembers a save for a day.
  if (Date.now() - unanswered.since > 23 * 60 * 60 * 1000) throw new Error('This save is too old to send again. Cancel, check the credit, and enter it again if needed.');
  const sent = unanswered.request.p_new_balance_cents;
  const balanceMoved = sent !== undefined && stored.balance_cents !== shown.balance_cents && stored.balance_cents !== sent;
  return { ...unanswered, balanceMoved, empty: false, form: balanceMoved ? plan.form : null };
}
