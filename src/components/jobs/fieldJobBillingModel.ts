// Field job billing on screen: what the server sends, the calls, and the plain words for every answer it can give.
// Every rule and amount comes from the database (20270504080000, 20270505030000, 20270507023000, 20270508160000). The screen sends ids, the
// state it showed and the answers people give; the only amount it sends is an office price or rate.
// Contract: docs/plans/field-application/CONTRACT-field-billing.md.
import { assertRpcResult, sanitizeError, supabaseUntyped } from '../../lib/db';
import { generateIdempotencyKey, isDefinitiveRpcRejection } from '../../lib/idempotency';
import { formatCents } from '../../lib/money';
import { MONEY_PRECISION_MESSAGE, parseDollarsToCents } from '../../lib/parseCents';
import { Sentry } from '../../lib/sentry';
import { toSentryError } from '../../lib/sentryError';
import type { FieldJobInvoicesMade, FieldJobInvoicesSentBack, FieldJobInvoicesView, FieldJobPostBlocker, FieldJobUsageChange } from '../../types';
import { invoiceStatusBadge } from '../../lib/statusLabel';
import { quantity } from './fieldJobUsageModel';

// ── What preview_field_job_invoices sends ──

interface SavedPick { id: string; reason: string | null; by: string; by_name: string | null; at: string }
type PriceSource = 'job' | 'quote' | 'spray_day' | 'typed' | 'customer_supplied';

export interface BillReason {
  code: string; why?: string[];
  product_id?: string | null; product_name?: string | null;
  service_id?: string | null; service_name?: string | null;
  field_id?: string | null; field_name?: string | null;
  /** The farms whose own Firm quotes do not give one price, or that have no spray rate. */
  payers?: string[];
}

export interface BillLine {
  kind: 'product' | 'service'; product_id: string | null; name: string; customer_supplied: boolean; unit: string | null;
  quantity: number | null; billed_as: string | null; unit_price_cents: number | null; amount_cents: number | null;
}

/** below_cost is null for a sales rep until the job screen's price is saved as this job's price. */
export interface JobBillLine extends BillLine {
  price_source: PriceSource | null; below_cost: boolean | null; shared_by: 'tank' | 'acres';
  /** False when the payers' prices differ: then unit_price_cents is null and each payer's line has its own. Missing before 20270508160000. */
  one_price?: boolean;
}

export interface PriceOption {
  source: 'job' | 'quote' | 'spray_day'; quote_id: string | null; quote_number: string | null; quote_was_sent: boolean | null;
  /** The farm a quote is for: a job's payers can each have one. Missing before 20270508160000. */
  customer_name?: string | null;
  /** Can hold a fraction of a cent, in the unit it was listed in. */
  listed_cents: number; listed_unit: string | null;
  /** Whole cents per stock unit; null when it does not come to that. */
  price_cents: number | null;
}

export interface BillPrice {
  product_id: string; product_name: string; status: 'ok' | 'pick_needed' | 'no_price' | 'unit_changed';
  price_cents: number | null; source: PriceSource | null; source_quote_number: string | null; pick_why: string[];
  price_day: string | null; unit: string | null; pick: SavedPick | null; pick_lapsed: boolean; options: PriceOption[];
}

export interface BillService {
  service_id: string; name: string | null; billed: boolean; acres: number; stored_rate_cents: number | null; rate_cents: number | null;
  source: PriceSource | null; pick: SavedPick | null; pick_lapsed: boolean;
}

interface PayerTotal { customer_id: string; name: string; total_cents: number | null }

export interface BillSplit {
  field_id: string; field_name: string; using: 'job_split' | 'field_setup'; differs: boolean; can_use_job_split: boolean;
  pick: SavedPick | null; pick_lapsed: boolean;
  job_split: { customer_id: string; name: string; percent: number }[];
  field_setup: { spray_day: string; customer_id: string; name: string; product_percent: number; application_percent: number }[];
  payer_totals: PayerTotal[] | null;
  /** Each payer's total with the other choice. */
  payer_totals_other: PayerTotal[] | null;
}

export interface BillPayer {
  customer_id: string; name: string; is_job_customer: boolean; sales_rep_name: string | null; total_cents: number;
  /** null while the bill is not complete. */
  gets_invoice: boolean | null;
  fields: { field_id: string; field_name: string | null; acres: number }[] | null;
  lines: BillLine[];
}

export interface BillPreview {
  job_id: string; status: string; state: string; complete: boolean; ready: boolean; total_cents: number;
  first_spray_day: string | null; invoices_under_name: string | null; reasons: BillReason[];
  lines: JobBillLine[]; prices: BillPrice[]; service: BillService | null; splits: BillSplit[]; payers: BillPayer[];
  /** Admins only; never sent to a sales rep. */
  costs?: { kind: string; product_id: string | null; below_cost: boolean }[];
}

export interface BillingPick { kind: 'price' | 'service_rate' | 'split'; target: string | null; value: string; reason: string | null; source: string | null }

// ── Calls ──

/** The job's invoices, and what it would bill when it has none now. */
export async function readFieldJobBilling(jobId: string): Promise<{ view: FieldJobInvoicesView; preview: BillPreview | null }> {
  const view = await readFieldJobInvoices(jobId);
  if (view.set) return { view, preview: null };
  const { data, error } = await supabaseUntyped.rpc('preview_field_job_invoices', { p_job_id: jobId });
  if (error) throw error;
  return { view, preview: assertRpcResult<BillPreview>(data, 'preview_field_job_invoices') };
}

export async function readFieldJobInvoices(jobId: string): Promise<FieldJobInvoicesView> {
  const { data, error } = await supabaseUntyped.rpc('get_field_job_invoices', { p_job_id: jobId });
  if (error) throw error;
  return assertRpcResult<FieldJobInvoicesView>(data, 'get_field_job_invoices');
}

export async function chooseFieldJobBilling(jobId: string, state: string, pick: BillingPick, key: string) {
  const { data, error } = await supabaseUntyped.rpc('choose_field_job_billing', {
    p_job_id: jobId, p_state: state, p_kind: pick.kind, p_target_id: pick.target, p_value: pick.value, p_reason: pick.reason,
    p_source: pick.source, p_idempotency_key: key,
  });
  if (error) throw error;
  return assertRpcResult<{ success: true; choice_id: string }>(data, 'choose_field_job_billing');
}

export async function makeFieldJobInvoices(jobId: string, state: string, belowCostReason: string | null, key: string) {
  const { data, error } = await supabaseUntyped.rpc('invoice_field_job', {
    p_job_id: jobId, p_state: state, p_below_cost_reason: belowCostReason, p_idempotency_key: key,
  });
  if (error) throw error;
  return assertRpcResult<FieldJobInvoicesMade>(data, 'invoice_field_job');
}

export async function sendFieldJobInvoicesBack(jobId: string, set: { invoice_group_id: string; group_state: string }, reason: string, key: string) {
  const { data, error } = await supabaseUntyped.rpc('return_field_job_invoices', {
    p_job_id: jobId, p_invoice_group_id: set.invoice_group_id, p_group_state: set.group_state, p_reason: reason, p_idempotency_key: key,
  });
  if (error) throw error;
  return assertRpcResult<FieldJobInvoicesSentBack>(data, 'return_field_job_invoices');
}

export async function setFieldBillingStartDate(date: string | null, shownUpdatedAt: string, key: string) {
  const { data, error } = await supabaseUntyped.rpc('set_field_billing_start_date', {
    p_start_date: date, p_shown_updated_at: shownUpdatedAt, p_idempotency_key: key,
  });
  if (error) throw error;
  return assertRpcResult<{ success: true; start_date: string | null }>(data, 'set_field_billing_start_date');
}

// One retry key per action and everything it sends, kept until its success is confirmed: after a lost reply the same press sends
// the same key, and the server answers with what it already did. It outlives the panel, which a failed reload takes off the screen.
const retryKeys = new Map<string, string>();

export type Outcome<T> = { ok: true; result: T } | { ok: false; problem: BillingProblem };

export async function sendWithRetryKey<T extends { success: boolean }>(actorId: string, action: string, sent: unknown[], call: (key: string) => Promise<T>): Promise<Outcome<T>> {
  const id = JSON.stringify([actorId, action, ...sent]);
  const key = retryKeys.get(id) ?? generateIdempotencyKey(action, actorId);
  retryKeys.set(id, key);
  try {
    const result = await call(key);
    if (result.success !== true) throw new Error(`${action} gave no confirmation`);
    retryKeys.delete(id);
    return { ok: true, result };
  } catch (error) {
    const problem = billingProblem(error);
    // The key belongs to something else for good: the next press needs a new one.
    if (problem.code === 'IDEMPOTENCY_KEY_REUSED') retryKeys.delete(id);
    return { ok: false, problem };
  }
}

// ── Words: refusals ──

export interface BillingProblem {
  code: string | null; text: string;
  /** No answer came back, so it may have gone through: keep the dialog, and the same press again is safe. */
  unanswered: boolean;
}

/** Refusals whose own sentence is already written for the person reading it. */
const SERVER_SENTENCE = new Set([
  'FIELD_WORK_AUTH', 'FIELD_WORK_OFFICE_ONLY', 'FIELD_WORK_ACCESS', 'FIELD_WORK_SCOPE', 'FIELD_WORK_JOB_NOT_FOUND', 'FIELD_JOB_INVOICED_ADMIN_ONLY',
  'FIELD_USAGE_JOB_NOT_CLOSED', 'FIELD_BILLING_INVOICED', 'FIELD_BILLING_CHANGED', 'FIELD_BILLING_VALUE_INVALID', 'FIELD_BILLING_TARGET_INVALID',
  'FIELD_BILLING_UNIT_CHANGED', 'FIELD_BILLING_QUANTITY_FIRST', 'FIELD_BILLING_SPLIT_NOT_100', 'FIELD_BILLING_SPLIT_SAME', 'FIELD_BILLING_REASON_REQUIRED',
  'FIELD_BILLING_NOT_STARTED', 'FIELD_BILLING_BEFORE_START', 'FIELD_BILLING_PRICE_NOT_SAVED', 'FIELD_BILLING_BELOW_COST',
  'FIELD_BILLING_TOTAL_MISMATCH', 'FIELD_BILLING_SENT_BACK', 'FIELD_BILLING_POSTED', 'FIELD_BILLING_HAS_MONEY', 'FIELD_BILLING_SET_CHANGED',
  'FIELD_BILLING_BUSY', 'FIELD_BILLING_ADMIN_ONLY', 'FIELD_BILLING_START_DATE_INVALID', 'FIELD_BILLING_START_DATE_CHANGED', 'FIELD_BILLING_OWN_PAGE',
  'FIELD_BILLING_INVALID', 'BLEND_TICKET_ALREADY_BILLED', 'NOTHING_TO_BILL', 'INVOICE_SCOPE_DENIED',
]);
/** Refusals whose own text names a code or a key, or says too little to act on. */
const OUR_SENTENCE: Record<string, string> = {
  FIELD_BILLING_NOT_READY: 'Something on this job has to be finished first. It is on the list now.',
  FIELD_BILLING_START_DATE_LOCKED: 'A field job has been billed already, so the start date can no longer change.',
  FIELD_JOB_USE_SEND_BACK: 'This job takes its stock from tanks. Use Send back on the job instead.',
  JOB_HAS_BATCHED_COMMISSIONS: 'Commissions from these invoices are in a payout that is still open. Void that commission payment first.',
  IDEMPOTENCY_KEY_REUSED: 'This was not sent. Press the button again.',
  FIELD_WORK_IDEMPOTENCY: 'This was not sent. Press the button again.',
};
const TRY_AGAIN = 'This did not go through. Refresh the job and try again. If it stays, tell the office.';

const reported = new Set<string>();
/** The one place field billing reports from, once for each fault. A lost connection is dropped by lib/sentry. */
function reportOnce(fault: string, error: unknown) {
  if (reported.has(fault)) return;
  reported.add(fault);
  Sentry.captureException(error, { tags: { source: 'fieldJobBilling' } });
}
/** An answer this screen has no words for: a plain line for the person, the code for us. */
export function unknownAnswer(where: string, code: string, fallback: string): string {
  reportOnce(`${where}:${code}`, new Error(`Field billing has no words for ${where} ${code}`));
  return fallback;
}
/** An error that is none of the database's own refusals: one report for each database code and wording, without its figures. */
function reportFault(error: unknown) {
  const shown = toSentryError(error);
  reportOnce(`${String((error as { code?: unknown } | null)?.code)}:${shown.message}`, shown);
}
/** Coded, but never a person's doing: something is wrong in the app or the database. */
const FAULTS = new Set(['FIELD_BILLING_TOTAL_MISMATCH', 'IDEMPOTENCY_RESULT_INVALID', 'IDEMPOTENCY_RECEIPT_MISSING', 'IDEMPOTENCY_INTENT_MISMATCH']);

export function billingProblem(error: unknown): BillingProblem {
  const message = error && typeof error === 'object' && 'message' in error ? String((error as { message: unknown }).message) : '';
  const [, code = null, sentence = ''] = /^([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)(?::\s*(.+))?$/s.exec(message) ?? [];
  if (code === null || FAULTS.has(code)) reportFault(error);
  if (!isDefinitiveRpcRejection(error)) {
    return { code, unanswered: true, text: 'No answer came back, so this may already have gone through. Press the button again: it is never done twice.' };
  }
  // Another guard's refusal (a closed month, say) may have words in the shared list, which gives back what it does not know.
  const shared = sanitizeError(error);
  if (code === null) return { code, unanswered: false, text: shared === message ? TRY_AGAIN : shared };
  if (code in OUR_SENTENCE) return { code, unanswered: false, text: OUR_SENTENCE[code] };
  if (SERVER_SENTENCE.has(code) && sentence.trim()) return { code, unanswered: false, text: sentence.trim() };
  if (!shared.includes(code)) return { code, unanswered: false, text: shared };
  return { code, unanswered: false, text: unknownAnswer('a refusal', code, TRY_AGAIN) };
}

/** A failed read changed nothing, so it only says that. */
export const readProblem = (error: unknown) => {
  const problem = billingProblem(error);
  return problem.unanswered ? 'No answer came back.' : problem.text;
};

// ── Words: what the bill still needs ──

const PICK_WHY: Record<string, string> = {
  job_unit: "the job's price does not come to whole cents in the unit it is stocked in",
  two_job_prices: 'the job lists it at two prices',
  customer_changed: "the job's customer was changed after it was priced",
  quote: 'the customer was quoted a different price',
  free_lapsed: 'its $0 was given for a different amount, and it has a price',
};
const pickWhyText = (why: string[] | undefined, payers: string[] | undefined) => (why ?? [])
  .map((code) => (code === 'payer_quotes' ? `the Firm quotes of ${payers?.join(' and ') || 'a farm on this job'} do not give one price`
    : code === 'payer_no_price' ? `there is no price for ${payers?.join(' and ') || 'a farm on this job'}` : PICK_WHY[code]) ?? unknownAnswer('a price question', code, 'its price has to be looked at')).join('; ');

/** A missing rate per acre: whose, when it is not the job customer's. */
function rateNeededText(reason: BillReason): string {
  return reason.payers?.length
    ? `${reason.service_name ?? 'The application'}: no rate per acre for ${reason.payers.join(' and ')}. Set one rate for everyone on the job, or have an admin set theirs on the application service for the job's season, then refresh.`
    : `${reason.service_name ?? 'The application'}: set the rate per acre. It is for everyone on the job.`;
}
export function reasonText(reason: BillReason): string {
  const product = reason.product_name ?? 'A line on this job';
  switch (reason.code) {
    case 'ALREADY_INVOICED': return 'This job is already on an invoice.';
    case 'NOT_CLOSED': return 'The job is not closed yet.';
    case 'ENDED_UNSPRAYED': return 'Nothing was sprayed, so there is nothing to bill.';
    case 'CORRECTION_OPEN': return 'A correction is open. Finish it first.';
    case 'DECISION_NEEDED': return `${product}: choose the amount to bill.`;
    case 'ZERO_PRICE': return `${product}: no price. Set one, or confirm that there is no charge.`;
    case 'PRICE_PICK_NEEDED': return `${product}: ${reason.why?.includes('payer_quotes') ? 'fix or resend the quote, or choose' : 'choose'} one price for everyone on the job, because ${pickWhyText(reason.why, reason.payers)}.`;
    case 'UNIT_CHANGED': return `${product}: its stock unit is not the one its price and tank amounts were recorded in. Put the unit back on the product, or correct the tank that differs.`;
    case 'COST_MISSING': return `${product}: its cost in the catalog is missing or is not whole cents. It has to be fixed on the product first.`;
    case 'SERVICE_RATE_NEEDED': return rateNeededText(reason);
    case 'FIELD_PAYER_MISSING': return `${reason.field_name ?? 'A sprayed field'}: nobody is set to pay for it. Set who pays on the field.`;
    case 'AMOUNT_NOT_SETTLED': return `${product}: its amount is unknown, or too large for an invoice line. Check its rate and its tanks.`;
    case 'NOTHING_TO_BILL': return 'Nothing to bill: everything on this job is $0.';
    default: return unknownAnswer('a question', reason.code, 'Something on this job is not settled yet. Refresh the job; if this stays, tell the office.');
  }
}

const GATE_TEXT: Record<NonNullable<FieldJobInvoicesView['blocked_by']>, string> = {
  NO_START_DATE: 'Field billing has no start date yet, so no invoices can be made.',
  BEFORE_START_DATE: 'This job was first sprayed before the field billing start date, so it is not billed in CRX.',
  BLEND_TICKET_BILLED: 'A blend ticket for this job is already billed. Invoicing the job too would bill the work twice.',
};
/** What keeps the job from being billed. The database names it only once a job is otherwise ready; no start date, or a first spray day before it, is worth saying before anyone answers a question. */
export function billingGate(view: FieldJobInvoicesView, preview: BillPreview): string | null {
  if (view.blocked_by || preview.first_spray_day === null) return view.blocked_by;
  if (view.start_date === null) return 'NO_START_DATE';
  // A job CRX has billed once keeps being billed here, whatever its day.
  return preview.first_spray_day < view.start_date && view.earlier_sets.length === 0 ? 'BEFORE_START_DATE' : null;
}

/** CRX will not bill this job as it is, so nothing is asked about its amounts and prices. */
export const neverBilled = (view: FieldJobInvoicesView, preview: BillPreview) =>
  billingGate(view, preview) === 'BEFORE_START_DATE' || preview.reasons.some((r) => r.code === 'ENDED_UNSPRAYED');
export const gateText = (code: string) => (GATE_TEXT as Record<string, string>)[code]
  ?? unknownAnswer('a billing stop', code, 'This job cannot be invoiced now. Refresh it; if this stays, tell the office.');

// ── Words: prices ──

const cents = (value: number | null | undefined) => (value === null || value === undefined ? null : formatCents(value));
export const priceText = (value: number | null, unit: string | null) => (value === null ? 'Not settled' : `${cents(value)}${unit ? ` per ${unit}` : ''}`);

export function sourceText(source: PriceSource | null, quoteNumber: string | null, service = false): string {
  switch (source) {
    case 'job': return "Job's price";
    case 'quote': return quoteNumber ? `Quote ${quoteNumber}` : 'Own quote';
    case 'spray_day': return service ? 'Rate on the first spray day' : 'List price on the first spray day';
    case 'typed': return 'Typed by the office';
    default: return '';
  }
}

const EACH_OWN = "Each payer's own";
/** What an office price or rate applies to, on one reading of the job. A $0 price is given for this amount. */
export interface PickFacts { state: string; id: string; name: string; amount: string; price: string }
/** The dialog that is open: a product's price, the application's rate, or a product's amount. */
export type Asking = { kind: 'price' | 'amount'; productId: string } | { kind: 'rate' };
/** With the job as it was then: an answer belongs to what the person saw. */
export interface Asked { what: Asking; seen: PickFacts | null }
/** What is filled in in a price dialog. */
export interface PickDraft { choice: string | null; typed: string; reason: string }
/** null when the job no longer has the product, or the application when none is named. */
export function pickFacts(preview: BillPreview, productId: string | null): PickFacts | null {
  const { state, service } = preview;
  if (productId === null) {
    // Rates that differ still differ while one farm's is missing and nothing is settled yet.
    const line = preview.lines.find((l) => l.kind === 'service' && (l.amount_cents !== null || l.one_price === false));
    // One payer may pay all the spraying, at a rate that is not the job's.
    const cents = line?.unit_price_cents ?? service?.rate_cents ?? null;
    return service && { state, id: service.service_id, name: service.name ?? 'the application', amount: quantity(service.acres, 'ac'), price: line?.one_price === false ? EACH_OWN : priceText(cents, 'acre') };
  }
  const price = preview.prices.find((p) => p.product_id === productId);
  if (!price) return null;
  const line = preview.lines.find((l) => l.product_id === productId && !l.customer_supplied);
  return { state, id: productId, name: price.product_name, amount: line && line.quantity !== null ? quantity(line.quantity, line.unit) : 'Not settled', price: price.status === 'ok' && price.price_cents === null ? EACH_OWN : priceText(price.price_cents, price.unit) };
}
/** What changed between two readings, in words. */
export function pickChanges(seen: PickFacts, now: PickFacts): string {
  const changed = [
    seen.id === now.id ? '' : `it is ${now.name} now, not ${seen.name}`,
    seen.amount === now.amount ? '' : `the amount went from ${seen.amount} to ${now.amount}`,
    seen.price === now.price ? '' : `the price went from ${seen.price} to ${now.price}`,
  ].filter(Boolean).join(', and ');
  if (changed) return `The job changed while this was open: ${changed}.`;
  return `Something else on the job changed while this was open. ${now.price === EACH_OWN
    ? 'The amount is the same. Each payer still has their own price or rate, and one of those may be what changed.' : 'The amount and the price are the same.'}`;
}

/** A product marked as given at $0 has no price source and no choice of the office. Only a price above $0 is refused, so there is nothing to change. */
export const alwaysFree = (price: BillPrice) => price.price_cents === 0 && price.source === null && price.pick === null;

export interface PickOption { key: string; label: string; cents: number; source: string }
/** The listed prices of a product that can be clicked. One that does not come to whole cents cannot be, and is only named. */
export function priceOptions(price: BillPrice): { options: PickOption[]; unusable: string[] } {
  const options: PickOption[] = [];
  const unusable: string[] = [];
  for (const o of price.options) {
    const name = `${sourceText(o.source, o.quote_number)}${o.customer_name ? ` for ${o.customer_name}` : ''}${o.source === 'quote' && o.quote_was_sent === false ? ', never sent' : ''}`;
    const value = Number(o.listed_cents) === 0 ? 0 : o.price_cents;
    if (value === 0 && o.source !== 'quote') continue; // A blank job price is "No charge", asked with a reason below.
    const listed = o.listed_unit && o.listed_unit.toLowerCase() !== price.unit?.toLowerCase()
      ? ` (listed ${(Number(o.listed_cents) / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 })} per ${o.listed_unit})` : '';
    const source = o.quote_id ?? o.source;
    if (value === null) unusable.push(`${name}${listed}`);
    else if (!options.some((e) => e.key === `${source}:${value}`)) options.push({ key: `${source}:${value}`, cents: value, source, label: `${priceText(value, price.unit)}: ${name}${listed}` });
  }
  return { options, unusable };
}

/** A typed price in whole cents, or what is wrong with it. Digits only: a price never goes through a rounded number. */
export function typedPrice(text: string): { cents: number } | { problem: string } {
  const shown = text.trim().replace(/^\$/, '');
  if (shown === '') return { problem: 'Enter a price.' };
  // The shared parser drops every comma, so "1,23" would be $123: only commas between thousands are read.
  if (shown.includes(',') && !/^\d{1,3}(,\d{3})+(\.\d*)?$/.test(shown)) return { problem: 'This price is not clear. Enter it such as 1234.50.' };
  const typed = shown.replaceAll(',', '');
  if (!/^\d{1,8}(\.\d*)?$|^\.\d+$/.test(typed)) return { problem: 'Enter a price such as 12.50.' };
  const value = parseDollarsToCents(typed);
  return value === null ? { problem: MONEY_PRECISION_MESSAGE } : { cents: value };
}

/** The longest reason the database keeps. */
export const REASON_LENGTH = 500;
/** The database wants a letter or a number in a reason. */
export const hasWords = (reason: string) => /[\p{L}\p{N}]/u.test(reason);

export const lineKey = (line: { kind: string; product_id: string | null; customer_supplied: boolean }) => `${line.kind}:${line.product_id}:${line.customer_supplied}`;

/** Below cost for whoever looks: an admin's answer is in costs, a sales rep's on the line once its price is saved. */
export const belowCostLines = (preview: BillPreview) => preview.lines.filter((l) => !l.customer_supplied && (l.below_cost === true
  || (preview.costs ?? []).some((c) => c.below_cost && c.kind === l.kind && c.product_id === l.product_id)));

/** The reason already given for each $0 below cost, to start the one reason the whole set needs. Named once there is more than one line. */
export function noChargeReason(preview: BillPreview): string {
  const below = belowCostLines(preview);
  return below.flatMap((line) => {
    const pick = line.kind === 'service' ? preview.service?.pick : preview.prices.find((p) => p.product_id === line.product_id)?.pick;
    const reason = line.unit_price_cents === 0 ? pick?.reason?.trim() : null;
    if (!reason) return [];
    return [below.length > 1 ? `${line.name}: ${reason}` : reason];
  }).join('; ').slice(0, REASON_LENGTH);
}

/** Job screen prices a sales rep still has to save as this job's price; the server asks nobody else. */
export const pricesToSave = (preview: BillPreview, isAdmin: boolean) => (isAdmin ? []
  : preview.lines.filter((l) => l.kind === 'product' && l.below_cost === null && l.unit_price_cents !== null));

/** The job screen's price, saved as the price to bill: the same request from Save price and from Save all prices. */
export const jobPricePick = (line: JobBillLine): BillingPick => ({ kind: 'price', target: line.product_id, value: String(line.unit_price_cents), reason: null, source: 'job' });

/** This reading shows the price a Save price sent as the job's saved one: that product, that figure, from the job screen. */
export const jobPriceSaved = (preview: BillPreview, sent: BillingPick) => sent.kind === 'price' && preview.prices.some((p) => p.product_id === sent.target
  && p.pick !== null && p.pick.reason === sent.reason && p.source === sent.source && p.price_cents === Number(sent.value));

const lineFacts = (l: BillLine) => [l.kind, l.product_id, l.name, l.customer_supplied, l.unit, l.quantity, l.billed_as, l.unit_price_cents, l.amount_cents];
/** Everything on screen that decides the bill. After saves of its own (`saved`: product to choice), what the first read must have become. */
function billFacts(view: FieldJobInvoicesView, preview: BillPreview, saved: ReadonlyMap<string, string>) {
  return JSON.stringify([
    view.set?.billed_at ?? null, view.earlier_sets.length, view.blocked_by, view.start_date, preview.status, preview.complete, preview.total_cents, preview.first_spray_day, preview.invoices_under_name,
    preview.reasons, preview.lines.map((l) => [...lineFacts(l), l.price_source]),
    preview.prices.map((p) => [p.product_id, p.status, p.pick_why, p.source_quote_number, saved.get(p.product_id) ?? p.pick?.id ?? null]),
    preview.service && [preview.service.service_id, preview.service.rate_cents, preview.service.pick?.id],
    preview.payers.map((p) => [p.customer_id, p.name, p.sales_rep_name, p.total_cents, p.gets_invoice, p.fields, p.lines.map(lineFacts)]),
    preview.splits.map((s) => [s.field_id, s.using, s.pick?.id, s.using === 'job_split' ? s.job_split.map((j) => [j.customer_id, j.percent])
      : s.field_setup.map((f) => [f.spray_day, f.customer_id, f.product_percent, f.application_percent])]),
    pricesToSave(preview, false).map((l) => l.product_id).filter((id) => !saved.has(id ?? '')),
  ]);
}

type BillRead = { view: FieldJobInvoicesView; preview: BillPreview | null };
export interface PricesSaved { success: true; /** Confirmed by the database. */ saved: number; /** Why it stopped before the last one; null when the page was left, with nobody to read it. */ stopped: string | null }
/**
 * Saves the prices that were on screen, one after the other, each on the state the one before left. It goes on only while the
 * bill is the one that was shown, and stops at the first refusal, lost answer or failed read. Never throws.
 */
export async function saveShownPrices({ view, preview }: { view: FieldJobInvoicesView; preview: BillPreview }, steps: {
  save: (state: string, pick: BillingPick) => Promise<Outcome<{ choice_id: string }>>; read: () => Promise<BillRead>;
  /** False once the page was left: nothing more is sent. */
  goOn: () => boolean; onStep: (number: number, of: number) => void;
}): Promise<PricesSaved> {
  const lines = pricesToSave(preview, false);
  const saved = new Map<string, string>();
  // Nothing is said about how many when none is confirmed: after a lost answer the first may well be saved.
  const stop = (why: string): PricesSaved => ({ success: true, saved: saved.size, stopped: `${saved.size === 0 ? '' : `${saved.size} of ${lines.length} prices saved. `}${why}` });
  let { state } = preview;
  for (const [i, line] of lines.entries()) {
    if (!steps.goOn()) break;
    if (i > 0) {
      let now: BillRead;
      try { now = await steps.read(); } catch (error) { return stop(`Stopped before ${line.name}, because the job could not be read again. ${readProblem(error)}`); }
      if (!now.preview || billFacts(now.view, now.preview, new Map()) !== billFacts(view, preview, saved)) {
        return stop(`Stopped before ${line.name}, because something on this job changed. Review it again.`);
      }
      ({ state } = now.preview);
    }
    if (!steps.goOn()) break;
    steps.onStep(i + 1, lines.length);
    const outcome = await steps.save(state, jobPricePick(line));
    if (!outcome.ok) {
      return stop(outcome.problem.unanswered ? `No answer came back for ${line.name}, so its price may have been saved${saved.size === 0 ? '' : ' too'}. See what is still on the list.`
        : `Stopped at ${line.name}: ${outcome.problem.text}`);
    }
    saved.set(line.product_id!, outcome.result.choice_id);
  }
  return { success: true, saved: saved.size, stopped: null };
}

// ── Words: after billing ──

/** Said after Make invoices. A repeat of a request answers with the invoices as they are now, which may be gone since. */
export function madeText({ sent_back, invoices }: FieldJobInvoicesMade): { kind: 'success' | 'info'; text: string } {
  if (sent_back) return { kind: 'info', text: 'These invoices were made, and have been sent back since.' };
  if (invoices.every((i) => i.status === 'unposted')) {
    return { kind: 'success', text: invoices.length === 1 ? `Invoice ${invoices[0].invoice_number} made.` : `${invoices.length} invoices made.` };
  }
  return { kind: 'info', text: `These were made earlier. Now: ${invoices.map((i) => `${i.invoice_number} ${invoiceStatusBadge(i.status).label.toLowerCase()}`).join(', ')}.` };
}

const POST_BLOCKED: Record<Exclude<FieldJobPostBlocker, 'POSTED'>, string> = {
  NOTHING_LIVE: 'None of these invoices is left to post.',
  NOT_YOURS: "An invoice of this job is under someone else's name, so an admin posts them.",
  MEMBER_VOIDED: 'One invoice of this job was voided, so the others cannot be posted. Send them back and bill the job again.',
  PERIOD_CLOSED: 'The month of the invoice date is closed. Change the date on the invoice, or have an admin reopen the month.',
  PAYER_INACTIVE: 'A payer on these invoices is no longer an active customer. Make that customer active first.',
};
/** Why the set cannot be posted now, or null when it can or already is. */
export const postBlockedText = (code: string | null) => (code === null || code === 'POSTED' ? null
  : (POST_BLOCKED as Record<string, string>)[code] ?? unknownAnswer('a posting stop', code, 'These invoices cannot be posted now. Refresh; if this stays, tell the office.'));

const SEND_BACK_BLOCKED: Record<NonNullable<Extract<FieldJobInvoicesView['set'], { hidden: false }>['send_back_blocked_by']>, string> = {
  NOTHING_LIVE: 'None of these invoices is left to post or send back.',
  OTHER_SET: 'This job also has an invoice that is not one of these, so they cannot be sent back together. An admin has to look at that invoice first.',
  NOT_YOURS: "An invoice of this job is under someone else's name, so an admin posts them or sends them back.",
  POSTED: 'These invoices are posted. To send them back, open one and unpost it first: that unposts all of them.',
  POSTED_MEMBER_VOIDED: 'One of these invoices was voided, so the others cannot be unposted. An admin voids the others too, after taking any payment off them and reopening the month if it is closed. The job can then be billed again. An invoice a returned check was on cannot be voided: these then stay as they are.',
  HAS_MONEY: 'One of these invoices has a payment, prepay, credit or write-off on it. Take that off first.',
  COMMISSION_BATCHED: 'Commissions from these invoices are in a payout that is still open. Void that commission payment first.',
};
export const sendBackBlockedText = (code: string) => (SEND_BACK_BLOCKED as Record<string, string>)[code]
  ?? unknownAnswer('a send-back stop', code, 'These invoices cannot be sent back now. Refresh the job; if this stays, tell the office.');

const CANNOT_COMPARE: Record<FieldJobUsageChange['unknown'][number]['why'], string> = {
  amount: 'its amount is not known now',
  price: 'it has no price yet for somebody who pays now',
  too_large: 'its amount is too large for an invoice line',
  unit: 'its stock unit changed since it was billed',
  shared_differently: 'its typed amount is not shared between the payers the way it was billed',
};
export const cannotCompareText = ({ name, customer_supplied, why }: FieldJobUsageChange['unknown'][number]) => {
  const because = (CANNOT_COMPARE as Record<string, string>)[why] ?? unknownAnswer('a comparison', why, 'its numbers are not settled');
  return `${name}${customer_supplied ? " (customer's own)" : ''} cannot be compared: ${because}.`;
};
