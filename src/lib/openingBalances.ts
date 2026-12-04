/**
 * M14 opening balances (20270416190000): a customer's Chem Man balance carried into CRX. Owed = a posted invoice of
 * type opening_balance; credit = a prepay credit with source_type opening_balance. record_opening_balance is the
 * authority (admin only, open month, keyed); this file holds the dialog's preview rules and the reads behind the
 * Financials line.
 */
import { supabase } from './db';
import { fetchAllRows } from './pagedRead';
import { addDaysToDate, parseLocalDate } from './dateUtils';
import { formatCents as fmt } from './money';
import { fingerprintIntentPayload } from './idempotency';
import { businessDay, isInClosedMonth, openWindowText, type ClosedPeriod } from './m9Reversals';

const OPENING_BALANCE_TYPE = 'opening_balance';
const OPENING_BALANCE_LABEL = 'Opening balance';

export type OpeningKind = 'owed' | 'credit';
export interface OpeningBalance {
  kind: OpeningKind;
  cents: number;
  /** The as-of day (invoice date, or the credit's day). */
  day: string;
  createdBy: string | null;
  invoiceId?: string;
  invoiceNumber?: string;
  creditId?: string;
}

const shortDay = (ymd: string) => parseLocalDate(ymd).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const monthName = (ymd: string) => parseLocalDate(ymd).toLocaleDateString('en-US', { month: 'long' });
/** Whole days from one date to another (b − a). */
export const daysBetween = (a: string, b: string) => Math.round((parseLocalDate(b).getTime() - parseLocalDate(a).getTime()) / 86_400_000);

/**
 * The retry key is the entry itself (who, customer, kind, amount, dates, note): the same entry sent again, after a lost
 * reply and even after closing the dialog or reloading, replays its receipt instead of recording it twice. The server
 * binds the key to the actor and the exact values, so other values under it are refused, never recorded.
 */
export function openingRetryKey(r: { actorId: string; customerId: string; kind: OpeningKind; amountCents: number | null; asOf: string | null; due: string | null; note: string }): string {
  return `record_opening_balance:${r.actorId}:${fingerprintIntentPayload([r.customerId, r.kind, r.amountCents, r.asOf, r.due, r.note])}`;
}

export type OpeningErrors = Partial<Record<'amount' | 'asOf', string>>;
export function openingErrors(i: { amountCents: number | null; asOf: string | null; today: string; closed: ClosedPeriod[] }): OpeningErrors {
  const e: OpeningErrors = {};
  if (i.amountCents === null) e.amount = 'Enter an amount with no more than two decimal places.';
  else if (i.amountCents <= 0) e.amount = 'Enter an amount above $0.00.';
  if (!i.asOf) e.asOf = 'Pick the as-of date.';
  else if (i.asOf < '2000-01-01') e.asOf = 'Check the year: dates before 01/01/2000 are not accepted.';
  else if (i.asOf > i.today) e.asOf = "Can't be after today.";
  else if (isInClosedMonth(i.asOf, i.closed)) e.asOf = `${monthName(i.asOf)} is closed. Use ${openWindowText(i.closed, i.today)}.`;
  return e;
}

/** The due-date help: how far past due the typed date is, as of today. */
export function dueHelp(due: string | null, asOf: string | null, today: string): string {
  if (!due || due === asOf) return 'Leave it as the as-of date to age it from today. Type Chem Man\'s oldest unpaid date to keep its age.';
  const late = daysBetween(due, today);
  return late > 0
    ? `${late} day${late === 1 ? '' : 's'} past due. Past due may draw a finance charge if this customer has them on.`
    : `Due ${shortDay(due)}.`;
}

/** The preview line under the form. */
export function previewText(kind: OpeningKind, farmName: string, cents: number | null): string {
  if (cents === null || cents <= 0) return kind === 'owed' ? 'Shows on statements and aging. Not counted as sales.' : 'Becomes prepay credit labelled "Opening balance". Not counted as cash received.';
  return kind === 'owed'
    ? `${farmName} will owe ${fmt(cents)} more. Shows on statements and aging. Not counted as sales.`
    : `Becomes ${fmt(cents)} of prepay credit, labelled "Opening balance". It pays later invoices like any prepay. Not counted as cash received.`;
}

/** "Opening balance $800.00 owed · Dec 14 by Mason Wells": the Financials line (the name only for admins). */
export function openingLineText(o: OpeningBalance, byName: string | null): string {
  const what = `${OPENING_BALANCE_LABEL} ${fmt(o.cents)} ${o.kind === 'owed' ? 'owed' : 'in credit'}`;
  return `${what} · ${shortDay(o.day)}${byName ? ` by ${byName}` : ''}`;
}

/** The warning when the customer already has a CRX invoice dated on or before the as-of date (payments clear oldest first). */
export function earlierInvoiceWarning(firstInvoiceDay: string | null, asOf: string | null, closed: ClosedPeriod[], today: string):
  { text: string; useDay: string | null } | null {
  if (!firstInvoiceDay || !asOf || asOf < firstInvoiceDay) return null;
  const before = addDaysToDate(firstInvoiceDay, -1);
  const open = !isInClosedMonth(before, closed) && before <= today;
  return {
    text: `This customer has a CRX invoice dated ${shortDay(firstInvoiceDay)}. ${open ? `Date this before ${shortDay(firstInvoiceDay)} so payments clear it first.` : 'No earlier date is open: pick the opening balance by hand in Record Payment.'}`,
    useDay: open ? before : null,
  };
}

/** The customer's opening balances (voided ones left out), newest first. */
export async function loadOpeningBalances(customerId: string): Promise<OpeningBalance[]> {
  const invoices = await fetchAllRows<{ id: string; invoice_number: string; total_amount_cents: number; invoice_date: string; created_by: string | null }>(
    (from, to) => supabase.from('invoices').select('id, invoice_number, total_amount_cents, invoice_date, created_by', { count: 'exact' })
      .eq('customer_id', customerId).eq('invoice_type', OPENING_BALANCE_TYPE).neq('status', 'voided').is('deleted_at', null)
      .order('id').range(from, to));
  if (invoices.error) throw new Error(invoices.error.message);
  const credits = await fetchAllRows<{ id: string; original_amount_cents: number; created_at: string; created_by: string | null }>(
    (from, to) => supabase.from('prepay_credits').select('id, original_amount_cents, created_at, created_by', { count: 'exact' })
      .eq('customer_id', customerId).eq('source_type', OPENING_BALANCE_TYPE).gt('original_amount_cents', 0)
      .order('id').range(from, to));
  if (credits.error) throw new Error(credits.error.message);
  return [
    ...(invoices.data ?? []).map((i): OpeningBalance => ({ kind: 'owed', cents: Number(i.total_amount_cents), day: i.invoice_date, createdBy: i.created_by, invoiceId: i.id, invoiceNumber: i.invoice_number })),
    ...(credits.data ?? []).map((c): OpeningBalance => ({ kind: 'credit', cents: Number(c.original_amount_cents), day: businessDay(c.created_at), createdBy: c.created_by, creditId: c.id })),
  ].sort((a, b) => b.day.localeCompare(a.day));
}

/** The customer's earliest posted (not voided) CRX invoice date, opening balances left out; null if none. */
export async function loadFirstInvoiceDay(customerId: string): Promise<string | null> {
  const { data, error } = await supabase.from('invoices').select('invoice_date')
    .eq('customer_id', customerId).neq('invoice_type', OPENING_BALANCE_TYPE).in('status', ['posted', 'overdue', 'paid'])
    .is('deleted_at', null).order('invoice_date', { ascending: true }).limit(1);
  if (error) throw new Error(error.message);
  return (data?.[0] as { invoice_date?: string } | undefined)?.invoice_date ?? null;
}
