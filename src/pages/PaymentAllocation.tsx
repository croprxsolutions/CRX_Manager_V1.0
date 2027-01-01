/**
 * Payments — Unified payment entry page (formerly PaymentAllocation).
 * Select a customer, enter a check amount, allocate to invoices (auto or manual),
 * any remainder becomes prepay credit. Calls allocate_payment RPC.
 *
 * Sprint 16: Unified Payment Allocation
 * AR Single Source of Truth: This is now the sole payment entry point.
 */
import { Fragment, type ChangeEvent, useEffect, useLayoutEffect, useState, useMemo, useCallback, useRef } from 'react';
import { Link } from 'react-router-dom';
import {
  DollarSign,
  Zap,
  RotateCcw,
  CheckCircle,
  AlertTriangle,
  ChevronRight,
  ListChecks,
  Tag,
} from 'lucide-react';
import Card from '../components/ui/Card';
import Button from '../components/ui/Button';
import Badge from '../components/ui/Badge';
import ConfirmModal from '../components/ui/ConfirmModal';
import PageHeader from '../components/ui/PageHeader';
import UnsavedChangesModal from '../components/ui/UnsavedChangesModal';
import CustomerSearchPicker, { CUSTOMER_SEARCH_SELECT, type CustomerSearchResult } from '../components/customers/CustomerSearchPicker';
import DatePicker from '../components/ui/DatePicker';
import { LoadFailedState } from '../components/ui/EmptyState';
import { useToast } from '../components/ui/Toast';
import { useAuth } from '../contexts/AuthContext';
import { supabase, assertRpcResult, sanitizeError, hasRpcCode, rpcAuthErrorMessage, RpcErrorCodes } from '../lib/db';
import {
  PAYMENT_RETRY_REFUSED_MESSAGE,
  duplicateCheckMessage,
  readDuplicateOutcome,
  showDuplicateRefusal,
  useTwoTapRecordAnyway,
  type DuplicateOutcome,
} from '../lib/paymentDuplicate';
import {
  closedPeriodMessage,
  findClosedPeriod,
  oldPaymentDateDays,
  oldPaymentDateMessage,
  paymentDateProblem,
  paymentDateRefusal,
} from '../lib/paymentDateCheck';
import { daysSinceBusinessDate, parseLocalDate, todayInBusinessTz } from '../lib/dateUtils';
import { Sentry } from '../lib/sentry';
import { usePaymentRecovery } from '../hooks/usePaymentRecovery';
import { requireConfirmedReceipt } from '../lib/paymentReceipt';
import PaymentRecoveryNotice from '../components/invoices/PaymentRecoveryNotice';
import AccountPositionNote from '../components/invoices/AccountPositionNote';
import { useOpenCredits } from '../hooks/useOpenCredits';
import { useIdempotencyKey } from '../hooks/useIdempotencyKey';
import { isDefinitiveRpcRejection } from '../lib/idempotency';
import { useUnsavedChanges } from '../hooks/useUnsavedChanges';
import { hasPageAccess } from '../lib/pagePermissions';
import { fetchAllRows, pageWithList } from '../lib/pagedRead';
import { isWholeCentDollarInput, MONEY_PRECISION_MESSAGE, parseDollarsToCents } from '../lib/parseCents';
import { centsToDollarInput, formatExactCents } from '../lib/money';
import type { PaymentAllocationEntry, PaymentAllocationResult, InvoiceType } from '../types';
import { toSentryError } from '../lib/sentryError';
import EarlyPayLine from '../components/invoices/EarlyPayLine';
import { readPaymentDiscounts } from '../lib/paymentDiscountReceipt';
import { earlyPayLine, earlyPayMatch, earlyPayMissedText, earlyPayTotal, formatEarlyPayDate, type EarlyPayLineState, type EarlyPayRowInput } from '../lib/earlyPay';

/* ─── Helpers ──────────────────────────────────────────────────────────── */

// allocate_payment records the amount in a numeric(12,2) audit description.
const PAYMENT_MAX_CENTS = 999_999_999_999;
const PAYMENT_LIMIT_MESSAGE = 'Enter $9,999,999,999.99 or less.';
const exceedsLimit = (cents: number) => !Number.isSafeInteger(cents) || cents > PAYMENT_MAX_CENTS;

function paymentLimitProblem(payment: PaymentEntry): string | null {
  if (exceedsLimit(payment.cents)) return PAYMENT_LIMIT_MESSAGE;
  let total = 0;
  for (const { amount_cents } of payment.allocations) {
    if (exceedsLimit(amount_cents)) return PAYMENT_LIMIT_MESSAGE;
    total += amount_cents;
    if (total > PAYMENT_MAX_CENTS) return PAYMENT_LIMIT_MESSAGE;
  }
  return null;
}

const formatPaymentCents = (cents: number): string =>
  Number.isSafeInteger(cents) ? formatExactCents(BigInt(cents)) : 'Amount out of range';

// heldInput: typed text that cannot be allocated yet (over the limit, or a comma group still being typed). It stays on
// the row to finish or correct; allocated_cents keeps the last accepted amount, and nothing can be sent meanwhile.
type PaymentRow = PaymentAllocationEntry & { heldInput?: string };

/** The text of the invoice box being typed in, and the cents it stands for. */
interface LineEdit { id: string; cents: number; text: string }

function allocationDisplay(row: PaymentRow, edit: LineEdit | null): string {
  if (edit?.id === row.invoice_id && edit.cents === row.allocated_cents) return edit.text;
  return row.heldInput ?? (row.allocated_cents > 0 ? centsToDollarInput(row.allocated_cents) : '');
}

// "1," and "1,50" and "1,500,5": a comma group with digits still to come.
const isUnfinishedGroup = (text: string) => /^\d{1,3}(?:,\d{3})*,\d{0,2}$/.test(text.trim().replace(/^\$\s*/, ''));
const heldProblem = (text: string) => (isUnfinishedGroup(text) ? 'Finish the amount, such as 1,500.00.' : PAYMENT_LIMIT_MESSAGE);

function allocationError(row: PaymentRow): string | null {
  if (row.heldInput !== undefined) return heldProblem(row.heldInput);
  return row.allocated_cents > row.balance_cents ? 'Exceeds balance' : null;
}

function allocationColors(row: PaymentRow): string {
  if (row.allocated_cents > row.balance_cents) return 'border-red-300 focus:ring-red-200 bg-red-50';
  return row.allocated_cents > 0
    ? 'border-crx-green focus:ring-crx-green/20 bg-crx-green-light/30'
    : 'border-gray-200 focus:ring-crx-green/20';
}

// Undo, or a Fill the check covers. Without one, the invoice's amount box takes the focus after Undo.
const hasUsableButton = (line: EarlyPayLineState) => line.kind === 'filled' || ('canFill' in line && line.canFill);

// Compare two calendar dates, so a 23- or 25-hour Chicago day still counts as one.
function invoiceAge(invoiceDate: string, businessToday: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(invoiceDate)) return 0;
  const start = Date.parse(invoiceDate);
  if (!Number.isFinite(start) || new Date(start).toISOString().slice(0, 10) !== invoiceDate) return 0;
  return Math.max(0, (Date.parse(businessToday) - start) / 86_400_000);
}

// Check the original sign before the shared positive-only parser can discard it.
function readCheckAmount(input: string) {
  const invalid = { cents: 0, problem: 'Enter a positive check amount, such as $125.00.' };
  if (!input.trim()) return { cents: 0, problem: null };
  const bare = input.trim().replace(/^\$\s*/, '');
  if (bare.includes(',') && !/^\d{1,3}(,\d{3})+(\.\d*)?$/.test(bare)) return invalid;
  const plain = bare.replace(/,/g, '');
  if (/^\d+(?:\.\d{0,2})?$/.test(plain) && exceedsLimit(parseDollarsToCents(plain) ?? 0)) {
    return { cents: 0, problem: PAYMENT_LIMIT_MESSAGE };
  }
  if (!isWholeCentDollarInput(plain)) {
    return /^\d*\.\d{3,}$/.test(plain) ? { cents: 0, problem: MONEY_PRECISION_MESSAGE } : invalid;
  }
  const cents = parseDollarsToCents(plain);
  return cents === null ? { cents: 0, problem: MONEY_PRECISION_MESSAGE } : { cents, problem: null };
}

/** Auto-allocate: distribute check amount across invoices, oldest first */
// eslint-disable-next-line react-refresh/only-export-components
export function autoAllocate(
  checkCents: number,
  invoices: { id: string; balance_cents: number }[],
): Map<string, number> {
  if (exceedsLimit(checkCents) || checkCents <= 0) return new Map();
  const result = new Map<string, number>();
  let remaining = checkCents;
  for (const inv of invoices) {
    if (remaining <= 0) break;
    if (!Number.isFinite(inv.balance_cents) || inv.balance_cents <= 0) continue;
    const apply = Math.min(remaining, inv.balance_cents);
    if (apply > 0) {
      result.set(inv.id, apply);
      remaining -= apply;
    }
  }
  return result;
}

/* ─── Customer Search Result ──────────────────────────────────────────── */

// The shared customer box's columns plus the prepay balance shown beside the chosen customer.
const PAYMENT_CUSTOMER_SELECT = `${CUSTOMER_SEARCH_SELECT}, prepay_balance_cents`;

interface CustomerOption extends CustomerSearchResult {
  prepay_balance_cents: number;
}

/** What Apply Payment validated: the only values the duplicate check reads and the save sends. */
interface PaymentEntry {
  customerId: string;
  cents: number;
  method: string;
  // The one number box: a check's number goes to check_number, any other method's to reference_number.
  checkNumber: string;
  reference: string;
  // The day for the warnings. Sent only when picked: an untouched date is left to the database, which
  // dates it today in Chicago by its own clock and lets an unchanged retry after midnight replay the save.
  paymentDate: string;
  dateChosen: boolean;
  notes: string;
  allocations: { invoice_id: string; amount_cents: number }[];
  // Every open invoice on screen when the check was allocated, at the balance shown (an empty list included):
  // allocate_payment refuses the check if they changed since (Mason, 2026-11-29).
  openInvoices: { invoice_id: string; balance_cents: number }[];
}

/** A validated payment waiting on one warning that names every question it raises (an old date,
 * invoices dated after the payment, an opening balance only the office can settle, all prepay). */
interface PaymentToConfirm {
  payment: PaymentEntry;
  oldDays: number | null;
  laterInvoices: string[];
  /** The opening balance the customer owes that this user cannot record a payment on; 0 when none. */
  officeOnlyCents: number;
  /** An earlier send got no reply, so a check may already be saved: the office must look before recording it. */
  mayBeSaved: boolean;
}

const STALE_LIST_MESSAGE = "This customer's open invoices changed since you allocated. The amounts were cleared: allocate the check again.";

/** A payment whose reply was lost or unusable, so it may be saved. */
interface UncertainPayment { cents: number; hadAllocations: boolean; farm: string; draftCleared: boolean }

// Once its split is cleared, "Apply again" as it stands would send the whole check to prepay.
function uncertainMessage({ cents, hadAllocations, farm, draftCleared }: UncertainPayment, hasAllocations: boolean): string {
  const amount = formatPaymentCents(cents);
  if (draftCleared) {
    return `The ${amount} payment for ${farm} may already be saved. Check with the office before entering any other payment, `
      + `or choose ${farm}, enter that same check exactly as before and click Apply Payment.`;
  }
  return `The ${amount} payment may already be saved. ${hadAllocations && !hasAllocations
    ? `Its invoice amounts were cleared. Allocate the same ${amount} check again, then click Apply Payment,`
    : 'Click Apply Payment again without changing anything,'} or check with the office before entering it again.`;
}

const prepayMessage = (cents: number): string =>
  Number.isSafeInteger(cents)
    ? `No invoices allocated. ${formatPaymentCents(cents)} will be added as prepay credit. Continue?`
    : 'No invoices allocated. The check amount is out of range. Cancel and correct it before continuing.';

// A payment received before its invoice existed is usually a wrong date: the statement would show it first.
const laterInvoiceMessage = (numbers: string[], day: string): string =>
  `${numbers.join(', ')} ${numbers.length === 1 ? 'is' : 'are'} dated after this payment `
  + `(${parseLocalDate(day).toLocaleDateString('en-US')}). Check the payment date before saving.`;

const officeOnlyMessage = (cents: number, mayBeSaved: boolean): string =>
  `This customer also owes an opening balance of ${formatPaymentCents(cents)}. If any of this payment is for it, cancel and ${mayBeSaved
    ? 'tell the office. Say it may already be saved, so they check before recording it.'
    : 'send the whole payment to the office.'}`;

/** The database refused a check it already holds a receipt for. Record Anyway resends this exact attempt. */
interface DuplicateToConfirm {
  payment: PaymentEntry;
  outcome: DuplicateOutcome;
  // The first attempt's day, sent explicitly so the override cannot land on a different date after midnight.
  paymentDate: string;
}

function confirmTitle({ oldDays, laterInvoices, officeOnlyCents }: PaymentToConfirm): string {
  if (oldDays !== null) return `Record a payment dated ${oldDays} days ago?`;
  if (laterInvoices.length > 0) return 'Pay an invoice dated after this payment?';
  return officeOnlyCents > 0 ? 'Is any of this for the opening balance?' : 'Full Prepay Credit';
}

function confirmMessage({ payment, oldDays, laterInvoices, officeOnlyCents, mayBeSaved }: PaymentToConfirm): string {
  const leftOver = payment.cents - payment.allocations.reduce((sum, line) => sum + line.amount_cents, 0);
  return [
    ...(officeOnlyCents > 0 ? [officeOnlyMessage(officeOnlyCents, mayBeSaved)] : []),
    ...(officeOnlyCents > 0 && payment.allocations.length > 0 && leftOver > 0 ? [`Recording it adds ${formatPaymentCents(leftOver)} as prepay credit.`] : []),
    ...(oldDays !== null ? [oldPaymentDateMessage(payment.paymentDate, oldDays)] : []),
    ...(laterInvoices.length > 0 ? [laterInvoiceMessage(laterInvoices, payment.paymentDate)] : []),
    ...(payment.allocations.length === 0 ? [prepayMessage(payment.cents)] : []),
  ].join(' ');
}

function confirmLabel({ oldDays, laterInvoices, officeOnlyCents }: PaymentToConfirm): string {
  return oldDays !== null || laterInvoices.length > 0 || officeOnlyCents > 0 ? 'Record payment' : 'Continue';
}

/** The short line under the payment date: how far back it is, so a carried-over date is noticed. */
function paymentDateHelper(day: string, today: string, keptFromLastCheck: boolean): string {
  if (day === today) return 'The day the payment was received';
  const days = daysSinceBusinessDate(day);
  const back = days === 1 ? '1 day before today' : `${days} days before today`;
  return keptFromLastCheck ? `Kept from the last check: ${back}. Change it if this one came another day.` : back;
}

/* ─── Component ────────────────────────────────────────────────────────── */

function paymentArgs(
  payment: PaymentEntry,
  actor: string,
  idemKey: string,
  paymentDate?: string,
  token?: string,
) {
  return {
    p_customer_id: payment.customerId,
    p_total_cents: payment.cents,
    p_allocations: payment.allocations,
    p_payment_method: payment.method,
    p_reference_number: payment.reference || undefined,
    p_check_number: payment.checkNumber || undefined,
    p_payment_date: paymentDate,
    p_notes: payment.notes || undefined,
    p_expected_open_invoices: payment.openInvoices,
    p_confirm_duplicate_token: token,
    p_performed_by: actor,
    p_idempotency_key: idemKey,
  };
}

export default function PaymentsPage() {
  const { profile } = useAuth();
  const [session, setSession] = useState(0);
  return <PaymentAllocation key={`${profile?.id}:${session}`} focusCustomer={session > 0} onChecked={() => setSession(n => n + 1)} />;
}

function PaymentAllocation({ onChecked, focusCustomer }: { onChecked: () => void; focusCustomer: boolean }) {
  const { profile, role, deniedPages, isSignedInAs } = useAuth();
  // Pay full balance totals the invoices on screen. Only an admin sees all of a customer's
  // invoices; a sales rep sees only their own, so the total could be short of what the farm owes.
  const canPayFullBalance = role === 'admin';
  // Mason, 2026-12-08: only an admin or Office takes a payment on an opening balance (the database refuses anyone else).
  const canPayOpeningBalance = role === 'admin' || role === 'office';
  const { toast } = useToast();
  const allocatePaymentIdem = useIdempotencyKey('allocate_payment', profile?.id || '');
  // True from the first save attempt until one is confirmed: a retry must reach allocate_payment, which
  // replays a save that committed before its reply was lost even if the month has since been closed.
  const saveUnresolvedRef = useRef(false);
  const recovery = usePaymentRecovery(profile?.id ?? '', onChecked);

  // Customer: the shared customer box (type to search, arrow keys, Enter to choose).
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerOption | null>(null);
  // Read when a late refusal lands: it reloads the list only if that customer is still the one on screen.
  // Set with the customer itself (not after render), so a reply landing mid-switch already sees the new one.
  const selectedCustomerIdRef = useRef<string | null>(null);
  // What the customer box shows while it is being edited; null once a pick, blur or Escape settles it.
  const [customerBoxText, setCustomerBoxText] = useState<string | null>(null);
  // A customer chosen in the box sends the cursor straight to the check amount.
  const focusAmountAfterPick = useRef(false);
  const amountInputRef = useRef<HTMLInputElement>(null);
  // The chosen customer's prepay balance, shown beside the box; null = not known (hidden).
  const [prepayBalanceCents, setPrepayBalanceCents] = useState<number | null>(null);
  // Only the newest prepay read, for the customer still chosen, may set the balance.
  const prepayReadSeq = useRef(0);
  // That read is still running: the balance is not known yet, which is not a failed read.
  const [prepayReading, setPrepayReading] = useState(false);
  // The customer's open credit memos, shown beside what they owe. Read again with every invoice load.
  const { credits, loadCredits, clearCredits } = useOpenCredits(role === 'sales_rep' ? profile?.id ?? null : null);

  // Payment fields
  const [checkAmountInput, setCheckAmountInput] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('check');
  // Check # when the method is Check, Reference # otherwise (one box; the method decides where it is saved).
  const [referenceNumber, setReferenceNumber] = useState('');
  const [notes, setNotes] = useState('');
  // The day the payment was received (Central business day). undefined = not changed: it follows
  // today, so a page left open past midnight still dates today; null = the field was emptied.
  const [paymentDateInput, setPaymentDateInput] = useState<string | null | undefined>(undefined);
  // The date this check started with. A date kept from the last check is not an unsaved change.
  const [startingPaymentDate, setStartingPaymentDate] = useState<string | null | undefined>(undefined);
  // Why the database (or the closed-month check) refused this date; cleared when the date changes.
  const [paymentDateRefused, setPaymentDateRefused] = useState<string | null>(null);

  // Invoice list + allocations
  const [invoices, setInvoices] = useState<PaymentRow[]>([]);
  const [lineEdit, setLineEdit] = useState<LineEdit | null>(null);
  const [loadingInvoices, setLoadingInvoices] = useState(false);
  // The last invoice load failed: an error shows instead of "no open invoices".
  const [invoicesFailed, setInvoicesFailed] = useState(false);
  // Only the newest customer's invoice load may set state.
  const invoiceLoadSeq = useRef(0);

  // Submission
  const [submitting, setSubmitting] = useState(false);
  const [lastResult, setLastResult] = useState<PaymentAllocationResult | null>(null);
  // M5: the early-pay discounts the saved check took (read back from the database), for the success card.
  const [discountsTaken, setDiscountsTaken] = useState<Array<{ number: string; cents: number }>>([]);
  // S4 (Taha 2026-12-08): a filled discount the database did not take (offer withdrawn before the save): what is owed.
  const [discountsMissed, setDiscountsMissed] = useState<Array<{ number: string; text: string }>>([]);
  // Fill / Undo move the focus to the line's other button: the payment box can be off-screen in the table.
  const earlyPayFocus = useRef<string | null>(null);
  // Per invoice, what its Fill replaced (that row, and for "Fill <invoice>" from the match hint the rows it cleared),
  // so Undo on one invoice puts back only what its own Fill changed (Sol H5).
  const earlyPayPrior = useRef(new Map<string, Map<string, number>>());
  // Only the newest saved check's discount read may set the success card.
  const discountReadSeq = useRef(0);
  const [discountStatus, setDiscountStatus] = useState<'checking' | 'incomplete' | null>(null);

  // A refused edited retry: stays on screen until the next attempt, a toast is too short for it.
  const [retryRefused, setRetryRefused] = useState(false);
  // The notice about it stays until that payment is settled.
  const [uncertainPayment, setUncertainPayment] = useState<UncertainPayment | null>(null);

  // A payment waiting on the user's answer. Each holds what was validated, so the answer saves exactly that.
  const [paymentToConfirm, setPaymentToConfirm] = useState<PaymentToConfirm | null>(null);
  const [duplicateToConfirm, setDuplicateToConfirm] = useState<DuplicateToConfirm | null>(null);
  const recordAnyway = useTwoTapRecordAnyway(duplicateToConfirm?.outcome);
  // Bumped by every Apply Payment click and by every way out of a warning: a late reply for an earlier attempt
  // may not open a warning (or reuse a token) for the attempt now on screen.
  const submitAttemptRef = useRef(0);
  // The day Record Anyway sent under each retry key: a plain retry after its lost reply must resend it, or the database
  // sees a different request (IDEMPOTENCY_ARGUMENT_MISMATCH) instead of returning the saved receipt.
  const overrideDayByKeyRef = useRef(new Map<string, string>());

  // Mark the page gone during unmount, before a late response can alert the next page.
  const mountedRef = useRef(true);
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // Continue on the earlier-payment notice opens this blank form: start at the Customer box.
  useEffect(() => {
    if (focusCustomer) document.getElementById('payment-customer')?.focus();
  }, [focusCustomer]);

  useEffect(() => {
    if (!selectedCustomer || !focusAmountAfterPick.current) return;
    focusAmountAfterPick.current = false;
    amountInputRef.current?.focus();
  }, [selectedCustomer]);

  /* ── Load invoices when customer selected ──────────────────────────── */

  // The list on screen, read when a same-customer reload lands.
  const invoicesRef = useRef(invoices);
  useEffect(() => { invoicesRef.current = invoices; }, [invoices]);

  // keepAllocations: a reload of the same customer keeps the amounts on screen only when the open invoices
  // and their balances are unchanged; otherwise they clear and the clerk is told to allocate again
  // (Mason, 2026-11-27), so a check is never posted against a list that has since changed.
  const fetchInvoices = useCallback(async (customerId: string, keepAllocations = false) => {
    const seq = ++invoiceLoadSeq.current;
    const isCurrent = () => mountedRef.current && seq === invoiceLoadSeq.current;
    setLoadingInvoices(true);
    void loadCredits(customerId);
    // The previous customer's invoices must never stay on screen to be paid against.
    setLineEdit(null);
    if (!keepAllocations) setInvoices([]);
    // Every open invoice, page by page: a check could only be applied to the
    // customer's first 200 before (2026-10-20 Goal 4 part 2).
    const { data, error } = await fetchAllRows((from, to) => pageWithList(supabase
      .from('invoices')
      .select('id, invoice_number, invoice_date, due_date, invoice_type, total_amount_cents, balance_cents, discount_earned_cents, discount_date', { count: 'exact' })
      .eq('customer_id', customerId)
      // U1 (#41): include 'overdue' — the 6am cron flips past-due posted invoices to
      // 'overdue', which made exactly the invoices checks arrive for vanish from this
      // list. allocate_payment already accepts both statuses.
      .in('status', ['posted', 'overdue'])
      .gt('balance_cents', 0)
      .is('deleted_at', null)
      .order('invoice_date', { ascending: true })
      .order('created_at', { ascending: true })
      .order('id')
      .range(from, to)));
    if (!isCurrent()) return;

    if (error || !data) {
      toast('error', 'Failed to load invoices');
      setInvoicesFailed(true);
      setLoadingInvoices(false);
      return;
    }
    setInvoicesFailed(false);

    const mapped = (data as Array<{ id: string; invoice_number: string; invoice_date: string; due_date: string | null; invoice_type: string; total_amount_cents: number; balance_cents: number; discount_earned_cents: number | null; discount_date: string | null }>).map((inv): PaymentAllocationEntry => ({
      invoice_id: inv.id,
      invoice_number: inv.invoice_number,
      invoice_date: inv.invoice_date,
      due_date: inv.due_date,
      invoice_type: inv.invoice_type as InvoiceType,
      total_amount_cents: inv.total_amount_cents,
      balance_cents: inv.balance_cents,
      allocated_cents: 0,
      discount_earned_cents: inv.discount_earned_cents ?? 0,
      discount_date: inv.discount_date,
    }));

    // M5: what the database says about each offer (an earlier late payment, a write-off, a discount already taken), so
    // the screen never promises a discount the rule will refuse (Sol r1). Read in pages of 500. Before the migration
    // the read does not exist; on any failed read no early-pay line shows (the database still decides).
    const offered = mapped.filter((inv) => inv.invoice_type === 'chemical_sale' && (inv.discount_earned_cents ?? 0) > 0);
    for (let i = 0; i < offered.length; i += 500) {
      const ids = offered.slice(i, i + 500).map((inv) => inv.invoice_id);
      const { data: epData, error: epError } = await supabase.rpc('get_invoice_early_pay', { p_invoice_ids: ids });
      if (!isCurrent()) return;
      let rows: Array<{ invoice_id: string; offer_cents: number; discount_date: string | null; blocked: string | null; taken_cents: number }> | null = null;
      if (!epError) { try { rows = assertRpcResult(epData, 'get_invoice_early_pay'); } catch { rows = null; } }
      for (const inv of mapped) {
        if (!ids.includes(inv.invoice_id)) continue;
        const ep = Array.isArray(rows) ? rows.find((row) => row.invoice_id === inv.invoice_id) : undefined;
        if (!ep) { inv.discount_earned_cents = 0; continue; }
        // The read's offer and date, not the list's: an admin may have changed the offer between the two (Sol H4).
        inv.discount_earned_cents = ep.offer_cents;
        inv.discount_date = ep.discount_date;
        inv.early_pay_blocked = ep.blocked;
        inv.early_pay_taken_cents = ep.taken_cents;
      }
    }

    const prev = invoicesRef.current;
    const unchanged = prev.length === mapped.length
      && mapped.every((inv, i) => prev[i].invoice_id === inv.invoice_id && prev[i].balance_cents === inv.balance_cents);
    if (keepAllocations && unchanged) {
      setInvoices(prev.map((inv, i) => ({ ...mapped[i], allocated_cents: inv.allocated_cents, heldInput: inv.heldInput })));
    } else {
      if (keepAllocations && prev.some((inv) => inv.allocated_cents > 0 || inv.heldInput)) {
        toast('warning', STALE_LIST_MESSAGE);
      }
      earlyPayPrior.current.clear();
      setInvoices(mapped);
    }
    setLoadingInvoices(false);
  }, [toast, loadCredits]);

  const selectCustomer = useCallback((c: CustomerOption) => {
    setCustomerBoxText(null);
    // Re-picking the farm already chosen reloads its invoices (one may have been posted since) and keeps
    // the typed check and the amounts on invoices still open. A saved check still starts fresh.
    if (selectedCustomer?.id === c.id && !lastResult) {
      // The list just searched holds the prepay balance as it is now.
      prepayReadSeq.current += 1;
      setPrepayReading(false);
      setPrepayBalanceCents(c.prepay_balance_cents);
      fetchInvoices(c.id, true);
      return;
    }
    focusAmountAfterPick.current = true;
    // Switching to another farm starts a fresh check, so one farm's check can't be posted to another (Mason, 2026-11-25).
    // The date goes back to the one this check started with, so an abandoned date is not carried.
    if (selectedCustomer && selectedCustomer.id !== c.id) {
      setCheckAmountInput('');
      setReferenceNumber('');
      setNotes('');
      setPaymentDateInput(startingPaymentDate);
      setPaymentDateRefused(null);
    }
    // A warning or question about the earlier farm's check must not stay open for this one.
    submitAttemptRef.current += 1;
    setPaymentToConfirm(null);
    setDuplicateToConfirm(null);
    setUncertainPayment(earlier => earlier && { ...earlier, draftCleared: true });
    selectedCustomerIdRef.current = c.id;
    setSelectedCustomer(c);
    prepayReadSeq.current += 1;
    setPrepayReading(false);
    setPrepayBalanceCents(c.prepay_balance_cents);
    setLastResult(null);
    setRetryRefused(false);
    fetchInvoices(c.id);
  }, [fetchInvoices, selectedCustomer, lastResult, startingPaymentDate]);

  const clearCustomer = useCallback(() => {
    // A load still running for the cleared customer must not refill the list.
    invoiceLoadSeq.current += 1;
    setLoadingInvoices(false);
    setInvoicesFailed(false);
    submitAttemptRef.current += 1;
    setPaymentToConfirm(null);
    setDuplicateToConfirm(null);
    setUncertainPayment(earlier => earlier && { ...earlier, draftCleared: true });
    selectedCustomerIdRef.current = null;
    setSelectedCustomer(null);
    setCustomerBoxText(null);
    prepayReadSeq.current += 1;
    setPrepayReading(false);
    setPrepayBalanceCents(null);
    clearCredits();
    earlyPayPrior.current.clear();
    setLineEdit(null);
    setInvoices([]);
    setCheckAmountInput('');
    setReferenceNumber('');
    setNotes('');
    // An unsaved check's picked date goes with it; a saved check's date is kept for the next one.
    if (!lastResult) {
      setPaymentDateInput(startingPaymentDate);
      setPaymentDateRefused(null);
    }
    setLastResult(null);
    setRetryRefused(false);
  }, [lastResult, startingPaymentDate, clearCredits]);

  // The customer changes only when one is picked from the list. A stray keystroke keeps the
  // chosen customer and the typed allocations; Escape or "keep" puts the name back. While a search
  // is unfinished, nothing that posts or fills allocations runs, so Apply Payment can never
  // post to a customer the box is not showing.
  const customerBeingChanged = selectedCustomer !== null && customerBoxText !== null
    && customerBoxText !== selectedCustomer.farm_name;

  /* ── Allocation helpers ────────────────────────────────────────────── */

  const { cents: checkCents, problem: checkAmountProblem } = readCheckAmount(checkAmountInput);
  const totalAllocated = useMemo(
    () => invoices.reduce((sum, inv) => sum + inv.allocated_cents, 0),
    [invoices],
  );
  const heldText = invoices.find(inv => inv.heldInput !== undefined)?.heldInput;
  // Why nothing can be totalled, filled or sent until an amount is finished or corrected, or null.
  const amountsProblem = checkAmountProblem === PAYMENT_LIMIT_MESSAGE || exceedsLimit(totalAllocated)
    ? PAYMENT_LIMIT_MESSAGE : heldText !== undefined ? heldProblem(heldText) : null;
  const amountsBlocked = amountsProblem !== null;

  // cents null: the text is not a finished amount, so it is only held on the row.
  const setAllocationForInvoice = useCallback((invoiceId: string, cents: number | null, input: string) => {
    // A manual edit supersedes this row's Fill and any amount a different Fill cleared here.
    earlyPayPrior.current.delete(invoiceId);
    for (const prior of earlyPayPrior.current.values()) prior.delete(invoiceId);
    setInvoices((prev) =>
      prev.map((inv) =>
        inv.invoice_id !== invoiceId ? inv : cents === null || exceedsLimit(cents)
          ? { ...inv, heldInput: input }
          : { ...inv, allocated_cents: cents, heldInput: undefined },
      ),
    );
  }, []);

  const handleAllocationInput = (invoiceId: string, e: ChangeEvent<HTMLInputElement>) => {
    // Reject the whole edit before the parser can drop a sign or clear an allocation.
    setLineEdit(null);
    const inputType = (e.nativeEvent as InputEvent).inputType ?? '';
    const input = e.target.value === '.' && inputType === 'insertText' ? '0.' : e.target.value;
    const amount = input.trim().replace(/^\$\s*/, '');
    // Only while typing or deleting: a pasted "25,50" is a malformed amount and is refused below.
    if (/^(?:insertText|insertCompositionText|delete)/.test(inputType) && isUnfinishedGroup(amount)) {
      setAllocationForInvoice(invoiceId, null, e.target.value);
      return;
    }
    if (input !== '' && !/^(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?|\.\d+)$/.test(amount)) {
      toast('error', 'Allocation unchanged. Enter an amount such as 25.00 without a sign, or clear the field.');
      return;
    }
    const cents = parseDollarsToCents(amount);
    if (cents === null) { toast('error', MONEY_PRECISION_MESSAGE); return; }
    setAllocationForInvoice(invoiceId, cents, e.target.value);
    // Keep the commas, decimal point and trailing zeros as typed only during keyboard entry.
    // An amount over the limit keeps its own raw text on the row instead.
    if (!exceedsLimit(cents) && e.currentTarget === document.activeElement) {
      setLineEdit({ id: invoiceId, cents, text: amount });
    }
  };

  const payableHere = useMemo(() => invoices.filter((inv) => canPayOpeningBalance || inv.invoice_type !== 'opening_balance'),
    [invoices, canPayOpeningBalance]);

  const handleAutoAllocate = useCallback(() => {
    if (amountsBlocked) return;
    if (checkAmountProblem) {
      toast('error', checkAmountProblem);
      return;
    }
    if (checkCents <= 0) {
      toast('error', 'Enter a check amount first');
      return;
    }
    const allocMap = autoAllocate(
      checkCents,
      payableHere.map((inv) => ({ id: inv.invoice_id, balance_cents: inv.balance_cents })),
    );
    earlyPayPrior.current.clear();
    setInvoices((prev) =>
      prev.map((inv) => ({
        ...inv,
        allocated_cents: allocMap.get(inv.invoice_id) || 0,
      })),
    );
  }, [checkAmountProblem, checkCents, payableHere, amountsBlocked, toast]);

  // Pays every open invoice in full, in the order and by the rules Auto-Allocate uses. It only
  // fills the screen: nothing is saved until Apply Payment, which checks everything as before.
  const handlePayFullBalance = useCallback(() => {
    if (!canPayFullBalance) return;
    if (amountsBlocked) return;
    if (checkAmountProblem) {
      toast('error', checkAmountProblem);
      return;
    }
    // The check amount always comes from the paper check, never from the balance owed (Mason,
    // 2026-11-25): a filled-in balance could re-book a check already posted for a different amount.
    if (checkCents <= 0) {
      toast('error', 'Enter the check amount first.');
      return;
    }
    const owed = invoices.map((inv) => ({ id: inv.invoice_id, balance_cents: inv.balance_cents }));
    const fullBalanceCents = owed.reduce(
      (s, inv) => s + (Number.isFinite(inv.balance_cents) && inv.balance_cents > 0 ? inv.balance_cents : 0),
      0,
    );
    if (fullBalanceCents <= 0) return;
    if (exceedsLimit(fullBalanceCents)) {
      toast('error', 'The full balance exceeds $9,999,999,999.99. Use Auto-Allocate for this payment.');
      return;
    }
    // A typed check smaller than the balance cannot pay it all; its amount is never changed here.
    if (checkCents < fullBalanceCents) {
      toast('error', `This check is ${formatPaymentCents(fullBalanceCents - checkCents)} short of the full balance of ${formatPaymentCents(fullBalanceCents)}. Use Auto-Allocate to apply it oldest first.`);
      return;
    }
    const allocMap = autoAllocate(fullBalanceCents, owed);
    earlyPayPrior.current.clear();
    setInvoices((prev) =>
      prev.map((inv) => ({
        ...inv,
        allocated_cents: allocMap.get(inv.invoice_id) || 0,
      })),
    );
  }, [canPayFullBalance, checkAmountProblem, checkCents, invoices, amountsBlocked, toast]);

  const handleClearAllocations = useCallback(() => {
    earlyPayPrior.current.clear();
    setLineEdit(null);
    setInvoices((prev) => prev.map((inv) => ({ ...inv, allocated_cents: 0, heldInput: undefined })));
  }, []);

  /* ── Computed values ──────────────────────────────────────────────── */

  // A rep's check meant for an opening balance must not end up as prepay unnoticed.
  const officeOnlyCents = canPayOpeningBalance ? 0
    : invoices.reduce((s, inv) => s + (inv.invoice_type === 'opening_balance' ? inv.balance_cents : 0), 0);
  const remaining = checkCents - totalAllocated;
  const exactBalance = Number.isSafeInteger(checkCents) && Number.isSafeInteger(totalAllocated);
  const hasAllocations = totalAllocated > 0 || heldText !== undefined;
  const hasValidationError = useMemo(() => {
    return invoices.some((inv) => inv.allocated_cents > inv.balance_cents);
  }, [invoices]);

  const businessToday = todayInBusinessTz();
  const paymentDate = paymentDateInput === undefined ? businessToday : paymentDateInput;
  const paymentDateChanged = paymentDate !== (startingPaymentDate === undefined ? businessToday : startingPaymentDate);
  // A date after today or an emptied field: shown under the field, and Apply Payment stays off.
  const paymentDateError = paymentDateProblem(paymentDate, businessToday);
  const isCheck = paymentMethod === 'check';

  // M5: what each invoice's early-pay offer will do with what is allocated now (judged by the payment date).
  const earlyPayRows = (amountsBlocked || checkAmountProblem ? [] : invoices).map((inv): EarlyPayRowInput & { id: string; number: string } => ({
    id: inv.invoice_id,
    number: inv.invoice_number,
    invoiceType: inv.invoice_type,
    balanceCents: inv.balance_cents,
    offerCents: inv.discount_earned_cents ?? 0,
    discountDate: inv.discount_date ?? null,
    paymentDate: paymentDate ?? businessToday,
    allocatedCents: inv.allocated_cents,
    blocked: inv.early_pay_blocked ?? null,
    takenCents: inv.early_pay_taken_cents ?? 0,
  }));
  const earlyPayLines = new Map(earlyPayRows.map((r) => [r.id, earlyPayLine({ ...r, unallocatedCents: checkCents - totalAllocated })]));
  const earlyPayDiscountCents = earlyPayTotal(earlyPayRows);
  const earlyPayCheckMatch = !customerBeingChanged && checkCents > 0 ? earlyPayMatch(checkCents, earlyPayRows) : null;
  // One polite announcement when a discount will be taken or has ended (the rows themselves are not live regions).
  const earlyPayStatus = earlyPayRows.flatMap((r) => {
    const line = earlyPayLines.get(r.id);
    if (line?.kind === 'filled') return [`${r.number}: early-pay discount ${formatPaymentCents(line.offerCents)} will be taken.`];
    if (line?.kind === 'ended') return [`${r.number}: early-pay discount ended (payment date ${formatEarlyPayDate(line.paymentDate)}).`];
    return [];
  }).join(' ');
  // only: the check goes to this invoice alone (the "check matches" hint). Undo puts back what Fill replaced.
  const fillEarlyPay = (invoiceId: string, cents: number, only = false) => {
    earlyPayFocus.current = invoiceId;
    earlyPayPrior.current.set(invoiceId, new Map(invoices
      .filter((inv) => inv.invoice_id === invoiceId || (only && inv.allocated_cents !== 0))
      .map((inv) => [inv.invoice_id, inv.allocated_cents])));
    setInvoices((prev) => prev.map((inv) => (inv.invoice_id === invoiceId ? { ...inv, allocated_cents: cents }
      : only ? { ...inv, allocated_cents: 0 } : inv)));
  };
  const undoEarlyPay = (invoiceId: string) => {
    const prior = earlyPayPrior.current.get(invoiceId) ?? new Map([[invoiceId, 0]]);
    earlyPayPrior.current.delete(invoiceId);
    // A row the Fill cleared is put back only if it is still clear (a later edit to it stays).
    setInvoices((prev) => prev.map((inv) => (!prior.has(inv.invoice_id) ? inv
      : inv.invoice_id === invoiceId || inv.allocated_cents === 0 ? { ...inv, allocated_cents: prior.get(inv.invoice_id) ?? 0 } : inv)));
    earlyPayFocus.current = invoiceId;
  };
  const focusEarlyPayControl = (invoiceId: string) => (el: HTMLButtonElement | HTMLInputElement | null) => {
    if (el && earlyPayFocus.current === invoiceId) {
      earlyPayFocus.current = null;
      el.focus();
    }
  };

  // Typed payment details not yet saved: leaving the page (a link, Back, closing the tab) asks first.
  const hasUnsavedPayment = !recovery.pending && !lastResult
    && (checkAmountInput.trim() !== '' || hasAllocations || referenceNumber.trim() !== '' || notes.trim() !== ''
      || paymentDateChanged);
  const leaveBlocker = useUnsavedChanges(hasUnsavedPayment);
  // Where this customer's prepay credit is applied to invoices (Prepay > Apply), for those who may open it.
  const canApplyPrepay = hasPageAccess(role, deniedPages ?? [], 'prepay');

  /* ── Submit payment ──────────────────────────────────────────────── */

  // Without the customer's open invoices on screen, a check would go entirely to
  // prepay credit by default, so nothing is applied until they have loaded.
  const invoicesNotReady = loadingInvoices || invoicesFailed;

  // Why Apply Payment cannot go ahead with what is on screen, or null.
  const entryProblem = (): string | null => {
    if (invoicesNotReady) return 'Wait for the open invoices to load before applying the check.';
    if (amountsProblem) return amountsProblem;
    if (checkAmountProblem) return checkAmountProblem;
    if (checkCents <= 0) return 'Enter a check amount';
    if (totalAllocated > checkCents) return 'Allocations exceed check amount';
    if (hasValidationError) return 'Some allocations exceed invoice balances';
    return paymentDateError;
  };

  const handleSubmit = async () => {
    if (!selectedCustomer || !profile || customerBeingChanged) return;
    const problem = entryProblem();
    // For the warnings, an untouched date is today as of this click (a page left open past midnight).
    const day = paymentDateInput === undefined ? todayInBusinessTz() : paymentDateInput;
    if (problem || !day) {
      toast('error', problem ?? 'Enter the payment date');
      return;
    }
    const payment: PaymentEntry = {
      customerId: selectedCustomer.id,
      cents: checkCents,
      method: paymentMethod,
      checkNumber: isCheck ? referenceNumber : '',
      reference: isCheck ? '' : referenceNumber,
      paymentDate: day,
      dateChosen: paymentDateInput !== undefined,
      notes,
      allocations: invoices
        .filter((inv) => inv.allocated_cents > 0)
        .map((inv) => ({
          invoice_id: inv.invoice_id,
          amount_cents: inv.allocated_cents,
        })),
      openInvoices: invoices.map((inv) => ({ invoice_id: inv.invoice_id, balance_cents: inv.balance_cents })),
    };
    setRetryRefused(false);
    setPaymentDateRefused(null);
    const attempt = ++submitAttemptRef.current;
    setLineEdit(null);
    setSubmitting(true);
    const closedPeriod = await findClosedPeriod(payment.paymentDate);
    if (!mountedRef.current) return;
    setSubmitting(false);
    if (submitAttemptRef.current !== attempt) return;
    // A closed month: say so plainly instead of letting allocate_payment refuse it.
    if (closedPeriod && !saveUnresolvedRef.current) {
      refuseDate(closedPeriodMessage(payment.paymentDate, closedPeriod));
      return;
    }
    // Ask first for an old date, an invoice dated after the payment, an opening balance the check may be
    // meant for, or a check going 100% to prepay (no invoice allocations).
    const oldDays = oldPaymentDateDays(payment.paymentDate);
    const laterInvoices = invoices
      .filter((inv) => inv.allocated_cents > 0 && inv.invoice_date > payment.paymentDate)
      .map((inv) => inv.invoice_number);
    if (oldDays !== null || laterInvoices.length > 0 || officeOnlyCents > 0 || payment.allocations.length === 0) {
      setPaymentToConfirm({ payment, oldDays, laterInvoices, officeOnlyCents, mayBeSaved: saveUnresolvedRef.current });
      return;
    }

    void executeSubmit(payment, attempt);
  };

  const handleConfirmed = ({ payment, officeOnlyCents: asked, mayBeSaved }: PaymentToConfirm) => {
    // The opening-balance question left open past midnight: the checks above ran for the day before.
    // A payment that may already be saved goes on: its retry returns the saved receipt.
    if (asked > 0 && !mayBeSaved && !payment.dateChosen && payment.paymentDate !== todayInBusinessTz()) {
      setPaymentToConfirm(null);
      toast('warning', 'The day changed while this was open. Nothing was saved. Check the amounts and apply the payment again.');
      return;
    }
    void executeSubmit(payment, submitAttemptRef.current);
  };

  // Under the date field and as a toast: the field can be scrolled away above a long invoice list.
  const refuseDate = (message: string) => {
    setPaymentDateRefused(message);
    toast('error', message);
  };

  // The clerk left before the refusal came back and may believe the payment was recorded. The toast outlives this page,
  // so it is shown only while the clerk who sent the payment is still the one signed in. Nothing else records the
  // refusal, so it stays until dismissed.
  const tellRefusedAfterLeaving = async (cents: number) => {
    try {
      const { data: { session }, error } = await supabase.auth.getSession();
      if (error || !profile || session?.user.id !== profile.id || !isSignedInAs(profile.id)) return;
    } catch { return; }
    // This render belongs to the payment, so its customer is the one the payment was for.
    const farm = selectedCustomer ? ` for ${selectedCustomer.farm_name}` : '';
    toast('error', `The ${formatPaymentCents(cents)} payment${farm} you applied before leaving Payments was refused. It was not saved.`, { sticky: true });
  };

  // Everything a refused or failed Apply Payment does: the warning, the retry-key bookkeeping, the message.
  const handleSaveFailure = (
    err: unknown,
    payment: PaymentEntry,
    attempt: number,
    override: { token: string; paymentDate: string } | undefined,
    earlierAttemptUnresolved: boolean,
  ) => {
    const duplicate = readDuplicateOutcome(err, payment.method);
    // The Record Anyway dialog (kept open, loading, while it was sent) is done; a new warning replaces it below.
    setDuplicateToConfirm(null);
    const staleList = hasRpcCode(err, RpcErrorCodes.STALE_INVOICE_LIST);
    // Expected refusals, not failures: kept out of Sentry.
    if (!staleList && !duplicate && !hasRpcCode(err, RpcErrorCodes.OPENING_BALANCE_OFFICE_ONLY)) Sentry.captureException(toSentryError(err), { tags: { source: 'critical_action', action: 'allocate_payment' } });
    const retryRefused = hasRpcCode(err, RpcErrorCodes.IDEMPOTENCY_ARGUMENT_MISMATCH);
    // A definite refusal of a first attempt means it rolled back: nothing was saved. Any other failure (a lost
    // reply, a connection ended mid-statement) may have saved, and so may an earlier attempt still unanswered.
    // The mismatch refusal arrives as P0001 but says an earlier attempt may have saved, so it is kept out.
    if (!earlierAttemptUnresolved && !retryRefused && isDefinitiveRpcRejection(err)) {
      saveUnresolvedRef.current = false;
      // Rolled back: the day Record Anyway sent no longer binds the next try.
      overrideDayByKeyRef.current.delete(allocatePaymentIdem.getKey());
    }
    const uncertain = saveUnresolvedRef.current;
    if (!mountedRef.current) {
      if (!uncertain) void tellRefusedAfterLeaving(payment.cents);
      return;
    }
    setUncertainPayment(uncertain ? {
      cents: payment.cents, hadAllocations: payment.allocations.length > 0, farm: selectedCustomer?.farm_name ?? 'the earlier farm', draftCleared: false,
    } : null);
    const dateRefusal = paymentDateRefusal(err, payment.paymentDate);
    if (duplicate) {
      // Nothing was saved. Ask only while this is still the attempt on screen and the page is open.
      showDuplicateRefusal(
        duplicate,
        mountedRef.current && submitAttemptRef.current === attempt,
        (outcome) => setDuplicateToConfirm({ payment, outcome, paymentDate: outcome.refusal?.effectivePaymentDate ?? override?.paymentDate ?? payment.paymentDate }),
        toast,
      );
    } else if (staleList) {
      // Nothing was saved. The amounts clear and the list reloads; the check's details stay to allocate again.
      // Only the farm still on screen is cleared and reloaded, so only then does the warning say so.
      if (selectedCustomerIdRef.current === payment.customerId) {
        toast('warning', STALE_LIST_MESSAGE);
        fetchInvoices(payment.customerId);
        void refreshPrepayBalance(payment.customerId);
      } else toast('warning', "Nothing was saved: that customer's open invoices changed since the check was allocated.");
    } else if (retryRefused) setRetryRefused(true);
    else if (dateRefusal) refuseDate(dateRefusal);
    else toast('error', rpcAuthErrorMessage(err) ?? sanitizeError(err));
  };

  // `override` is Record Anyway: the same attempt again with the database's token and the first attempt's day.
  const executeSubmit = async (
    payment: PaymentEntry,
    attempt: number,
    override?: { token: string; paymentDate: string },
  ) => {
    if (!profile || submitAttemptRef.current !== attempt) return;
    const problem = amountsProblem ?? paymentLimitProblem(payment);
    if (problem) {
      toast('error', problem);
      return;
    }
    // Not ready: the open warning stays, with its frozen request, so the next click sends it again.
    if (invoicesNotReady) {
      toast('error', 'Wait for the open invoices to load before applying the check.');
      return;
    }
    setPaymentToConfirm(null);
    setLineEdit(null);
    setSubmitting(true);
    const earlierAttemptUnresolved = saveUnresolvedRef.current;
    const idemKey = allocatePaymentIdem.getKey();
    // Keep the original key and any Record Anyway day so a lost reply replays the same receipt.
    const day = override?.paymentDate ?? (payment.dateChosen ? payment.paymentDate : overrideDayByKeyRef.current.get(idemKey));
    const started = await recovery.begin({
      customerId: payment.customerId,
      cents: payment.cents,
      paymentDate: day ?? todayInBusinessTz(),
      override: !!override,
    }, () => submitAttemptRef.current === attempt);
    if (started === 'busy') return;
    if (!started) {
      setDuplicateToConfirm(null);
      setSubmitting(false);
      return;
    }
    try {
      if (!mountedRef.current || submitAttemptRef.current !== attempt) return;
      if (override) overrideDayByKeyRef.current.set(idemKey, override.paymentDate);
      saveUnresolvedRef.current = true;
      const args = paymentArgs(payment, profile.id, idemKey, day, override?.token);
      const { data, error } = await supabase.rpc('allocate_payment', args);
      if (error) throw error;
      const result = assertRpcResult<PaymentAllocationResult>(data, 'allocate_payment');
      requireConfirmedReceipt(result, { cents: payment.cents, allocatedCents: payment.allocations.reduce((sum, a) => sum + a.amount_cents, 0) });
      recovery.confirmReceipt();
      if (!mountedRef.current) return;
      allocatePaymentIdem.resetKey();
      overrideDayByKeyRef.current.delete(idemKey);
      saveUnresolvedRef.current = false;
      setUncertainPayment(null);
      setDuplicateToConfirm(null);
      setLastResult(result);
      void readDiscountsTaken(payment.allocations.map((a) => a.invoice_id), new Map(earlyPayRows.flatMap((r) => {
        const line = earlyPayLines.get(r.id);
        return line?.kind === 'filled' ? [[r.id, line.offerCents] as const] : [];
      })));

      const parts = [`Applied ${formatPaymentCents(result.total_allocated_cents)} to ${result.invoices_paid} invoice(s)`];
      if (result.prepay_created_cents > 0) {
        parts.push(`${formatPaymentCents(result.prepay_created_cents)} added as prepay credit`);
      }
      toast('success', parts.join('. '));
    } catch (err: unknown) {
      handleSaveFailure(err, payment, attempt, override, earlierAttemptUnresolved);
    } finally {
      recovery.finish(saveUnresolvedRef.current);
      setSubmitting(false);
    }
  };

  // Confirm only the invoices this check was filled to pay with a discount.
  const readDiscountsTaken = async (invoiceIds: string[], filled: Map<string, number>) => {
    const seq = ++discountReadSeq.current;
    setDiscountsTaken([]);
    setDiscountsMissed([]);
    const paid = new Set(invoiceIds);
    const numbers = new Map(invoices
      .filter(inv => paid.has(inv.invoice_id) && filled.has(inv.invoice_id))
      .map(inv => [inv.invoice_id, inv.invoice_number]));
    setDiscountStatus(numbers.size ? 'checking' : null);
    if (!numbers.size) return;
    const current = () => mountedRef.current && seq === discountReadSeq.current;
    const rows = await readPaymentDiscounts([...numbers.keys()], current);
    if (!rows || !current()) return;
    setDiscountStatus(rows.length === numbers.size ? null : 'incomplete');
    const numberOf = (id: string) => numbers.get(id) ?? '';
    setDiscountsMissed(rows.flatMap((d) => {
      const text = earlyPayMissedText(d, filled.get(d.invoice_id) ?? 0);
      return text ? [{ number: numberOf(d.invoice_id), text }] : [];
    }));
    setDiscountsTaken(rows
      .filter((d) => d.taken_cents > 0)
      .map((d) => ({ number: numberOf(d.invoice_id), cents: d.taken_cents })));
  };

  /* ── Post-success actions ──────────────────────────────────────────── */

  const handleNextCheck = () => {
    if (!recovery.continueReceipt()) return;
    // Keep customer, clear amounts
    startNextCheck();
    if (selectedCustomer) {
      fetchInvoices(selectedCustomer.id);
      void refreshPrepayBalance(selectedCustomer.id);
    }
  };

  // A saved check's date stays for the next check, so a stack received on one day is entered in a row.
  // An unsaved check's date is dropped like its amount.
  const startNextCheck = () => {
    discountReadSeq.current++;
    setCheckAmountInput('');
    setReferenceNumber('');
    setNotes('');
    if (lastResult) setStartingPaymentDate(paymentDateInput);
    else setPaymentDateInput(startingPaymentDate);
    setPaymentDateRefused(null);
    setLastResult(null);
  };

  // The saved check may have added prepay credit: show the balance as it is now, or nothing.
  const refreshPrepayBalance = async (customerId: string) => {
    const seq = ++prepayReadSeq.current;
    setPrepayBalanceCents(null);
    setPrepayReading(true);
    const { data, error } = await supabase.from('customers').select('prepay_balance_cents').eq('id', customerId).maybeSingle();
    if (!mountedRef.current || seq !== prepayReadSeq.current) return;
    setPrepayReading(false);
    if (error || !Number.isSafeInteger(data?.prepay_balance_cents) || !data) return;
    setPrepayBalanceCents(data.prepay_balance_cents);
  };

  const handleNewCustomer = () => {
    if (!recovery.continueReceipt()) return;
    clearCustomer();
    startNextCheck();
    setPaymentMethod('check');
  };

  /* ── Render ──────────────────────────────────────────────────────── */
  if (recovery.pending) {
    return <PaymentRecoveryNotice
      key={recovery.pending.id}
      payment={recovery.pending}
      message={recovery.message}
      canSeeHistory={hasPageAccess(role, deniedPages ?? [], 'payment-history')}
      onChecked={async () => { if (await recovery.acknowledge()) onChecked(); }}
    />;
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title="Payments"
        subtitle="Allocate a check across multiple invoices. Any remainder becomes a prepay credit."
      />

      {/* Success Banner */}
      {lastResult && (
        <Card>
          <div className="flex items-start gap-3">
            <CheckCircle className="w-6 h-6 text-crx-green shrink-0 mt-0.5" />
            <div className="flex-1">
              <p className="font-medium text-nav-dark">Payment Applied Successfully</p>
              {recovery.message && <p role="alert">{recovery.message}</p>}
              <p className="text-sm text-secondary mt-1">
                {formatPaymentCents(lastResult.total_allocated_cents)} applied to {lastResult.invoices_paid} invoice(s)
                {lastResult.prepay_created_cents > 0 && (
                  <> &middot; {formatPaymentCents(lastResult.prepay_created_cents)} added as prepay credit</>
                )}
                {discountsTaken.map((d) => (
                  <span key={d.number} className="font-semibold text-emerald-800"> &middot; early-pay discount {formatPaymentCents(d.cents)} taken on {d.number}</span>
                ))}
              </p>
              {discountStatus && (
                <p role="status" className="text-sm font-medium mt-1">
                  {discountStatus === 'checking' ? 'Checking early-pay discounts…'
                    : 'Payment saved. Some early-pay discounts could not be verified. Check the invoices before following up. Do not enter this payment again.'}
                </p>
              )}
              {discountsMissed.map((d) => (
                <p key={d.number} role="status" className="text-sm font-medium text-amber-800 mt-1">{d.number}: {d.text}</p>
              ))}
              <div className="flex gap-2 mt-3">
                <Button size="sm" variant="primary" onClick={handleNextCheck} icon={<ChevronRight className="w-3 h-3" />}>
                  Next Check (Same Customer)
                </Button>
                <Button size="sm" variant="secondary" onClick={handleNewCustomer}>
                  New Customer
                </Button>
              </div>
            </div>
          </div>
        </Card>
      )}

      {/* Top Bar: Customer + Payment Info, in typing order: customer, amount, method, reference, notes */}
      {!lastResult && (
        <>
          <Card>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
              {/* Customer: the shared customer box */}
              <div
                className="lg:col-span-2"
                onChange={(e) => setCustomerBoxText((e.target as HTMLInputElement).value)}
                // Escape keeps the chosen customer. Leaving the box mid-search does not: posting
                // stays blocked until a customer is picked or "Keep" is pressed.
                onKeyDown={(e) => { if (e.key === 'Escape') setCustomerBoxText(null); }}
              >
                <label htmlFor="payment-customer" className="block text-sm font-medium text-nav-dark mb-1">Customer</label>
                <CustomerSearchPicker<CustomerOption>
                  id="payment-customer"
                  value={selectedCustomer?.id ?? ''}
                  selectedLabel={selectedCustomer?.farm_name ?? ''}
                  onSelect={(customer) => {
                    if (customer) selectCustomer(customer);
                    else clearCustomer();
                  }}
                  // Leaving an emptied box keeps a typed check: the name comes back and posting waits for a
                  // pick or "keep". The X still clears on purpose.
                  keepLabelOnEmptyBlur={hasUnsavedPayment}
                  select={PAYMENT_CUSTOMER_SELECT}
                  disabled={submitting}
                  placeholder="Search by name or account #..."
                  ariaLabel="Customer"
                />
                {/* Two farms can share a name; the account # tells the clerk which one will be paid. */}
                {selectedCustomer?.account_number && (
                  <p className="mt-1 text-xs text-secondary">Account #{selectedCustomer.account_number}</p>
                )}
                {customerBeingChanged && (
                  <p className="mt-1 text-xs text-amber-600">
                    You started a new customer search. Pick a customer from the list to switch, or{' '}
                    <button
                      type="button"
                      className="underline font-medium"
                      // No blur first: an emptied box would clear the farm before the click lands. "Keep" is
                      // Escape in the box, which puts the name back there and here.
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        document.getElementById('payment-customer')
                          ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                        setCustomerBoxText(null);
                      }}
                    >
                      keep {selectedCustomer.farm_name}
                    </button>
                    .
                  </p>
                )}
                {selectedCustomer && prepayBalanceCents !== null && prepayBalanceCents > 0 && (
                  <p className="mt-1 text-xs text-secondary">
                    Prepay on account: <span className="font-medium text-crx-green">{formatPaymentCents(prepayBalanceCents)}</span>
                    {canApplyPrepay && (
                      <>
                        {' · '}
                        <Link
                          to={`/prepay?tab=workspace&customer=${encodeURIComponent(selectedCustomer.id)}`}
                          className="font-medium text-crx-green underline hover:text-crx-green-hover"
                        >
                          Apply prepay to invoices
                        </Link>
                      </>
                    )}
                  </p>
                )}
              </div>

              {/* Check Amount */}
              <div>
                <label htmlFor="payment-check-amount" className="block text-sm font-medium text-nav-dark mb-1">Check Amount</label>
                <div className="relative">
                  <DollarSign className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                  <input
                    id="payment-check-amount"
                    ref={amountInputRef}
                    type="text"
                    inputMode="decimal"
                    placeholder="0.00"
                    value={checkAmountInput}
                    // Choose the customer first: the open invoices to pay come from them.
                    disabled={submitting || !selectedCustomer}
                    onChange={(e) => setCheckAmountInput(e.target.value)}
                    aria-invalid={!!checkAmountProblem}
                    aria-describedby={checkAmountProblem ? 'payment-check-error' : undefined}
                    className={`w-full pl-9 pr-3 py-2 text-sm font-semibold bg-white border rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green disabled:bg-gray-50 ${checkAmountProblem ? 'border-red-400' : 'border-gray-200'}`}
                  />
                </div>
                {checkAmountProblem && (
                  <p id="payment-check-error" role="alert" className="mt-1 text-sm text-red-600">{checkAmountProblem}</p>
                )}
              </div>

              {/* Payment Method */}
              <div>
                <label htmlFor="payment-method" className="block text-sm font-medium text-nav-dark mb-1">Method</label>
                <select
                  id="payment-method"
                  value={paymentMethod}
                  disabled={submitting}
                  onChange={(e) => setPaymentMethod(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
                >
                  <option value="check">Check</option>
                  <option value="cash">Cash</option>
                  <option value="wire">Wire Transfer</option>
                  <option value="ach">ACH</option>
                  <option value="credit_card">Credit Card</option>
                  <option value="other">Other</option>
                </select>
              </div>

              {/* Check # for a check (saved as its check number), Reference # for any other method */}
              <div>
                <label htmlFor="payment-reference" className="block text-sm font-medium text-nav-dark mb-1">
                  {isCheck ? 'Check #' : 'Reference #'}
                </label>
                <input
                  id="payment-reference"
                  type="text"
                  placeholder={isCheck ? 'Check number...' : 'Reference...'}
                  value={referenceNumber}
                  disabled={submitting}
                  onChange={(e) => setReferenceNumber(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
                />
              </div>

              {/* The day the payment was received: a check from the 30th entered on the 1st belongs to the 30th */}
              <div>
                <DatePicker
                  label="Payment date"
                  value={paymentDate}
                  onChange={(day) => {
                    setPaymentDateInput(day);
                    setPaymentDateRefused(null);
                  }}
                  maxValue={businessToday}
                  presets={[{ label: 'Today', value: businessToday }]}
                  disabled={submitting}
                  error={paymentDateError ?? paymentDateRefused ?? undefined}
                  helper={paymentDate
                    ? paymentDateHelper(paymentDate, businessToday, startingPaymentDate !== undefined && !paymentDateChanged)
                    : undefined}
                />
              </div>

              {/* Notes, last in the form */}
              <div className="md:col-span-2 lg:col-span-2">
                <label htmlFor="payment-notes" className="block text-sm font-medium text-nav-dark mb-1">Notes</label>
                <input
                  id="payment-notes"
                  type="text"
                  placeholder="Optional payment notes..."
                  value={notes}
                  disabled={submitting}
                  onChange={(e) => setNotes(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
                />
              </div>
            </div>
          </Card>

          {/* Invoice Table */}
          {selectedCustomer && (
            <Card padding={false}>
              <div className="p-5">
                <div className="flex items-start justify-between gap-3 flex-wrap mb-3">
                  <h2 className="text-sm font-semibold text-nav-dark">
                    Open Invoices for {selectedCustomer.farm_name}
                    {invoices.length > 0 && (
                      <span className="ml-2 text-secondary font-normal">
                        ({invoices.length} invoice{invoices.length !== 1 ? 's' : ''}, {formatPaymentCents(invoices.reduce((s, i) => s + i.balance_cents, 0))} outstanding)
                      </span>
                    )}
                  </h2>
                  <div className="flex gap-2 flex-wrap">
                    <Button
                      variant="primary"
                      size="sm"
                      icon={<Zap className="w-4 h-4" />}
                      onClick={handleAutoAllocate}
                      // Locked while the invoices (re)load: a re-pick keeps the old list on screen until the fresh one lands.
                      disabled={submitting || amountsBlocked || customerBeingChanged || invoicesNotReady || checkCents <= 0 || payableHere.length === 0}
                    >
                      Auto-Allocate
                    </Button>
                    {canPayFullBalance && (
                      <Button
                        variant="secondary"
                        size="sm"
                        icon={<ListChecks className="w-4 h-4" />}
                        onClick={handlePayFullBalance}
                        showChevron={false}
                        disabled={submitting || amountsBlocked || customerBeingChanged || invoicesNotReady || invoices.length === 0 || checkCents <= 0}
                        title="Enter the check amount first. Fills every open invoice with its full balance; any extra becomes prepay credit. Nothing is saved until Apply Payment."
                      >
                        Pay full balance
                      </Button>
                    )}
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={<RotateCcw className="w-4 h-4" />}
                      onClick={handleClearAllocations}
                      showChevron={false}
                      disabled={submitting || customerBeingChanged || invoicesNotReady || !hasAllocations}
                    >
                      Clear
                    </Button>
                  </div>
                </div>

                {exceedsLimit(totalAllocated) && (
                  <p role="alert" className="mb-3 text-sm text-red-600">Combined allocations cannot exceed $9,999,999,999.99.</p>
                )}
                {/* Never another customer's credits: the read names whose they are. */}
                {!invoicesNotReady && credits.customerId === selectedCustomer.id && (
                  <AccountPositionNote
                    owedCents={invoices.reduce((s, i) => s + i.balance_cents, 0)}
                    prepayCents={prepayBalanceCents}
                    prepayLoading={prepayReading}
                    credits={credits}
                    seesWholeAccount={role === 'admin' || role === 'office'}
                    disabled={submitting}
                    // All three figures again, so the net never mixes a fresh credit with an older invoice balance.
                    onRetry={() => { void fetchInvoices(selectedCustomer.id, true); void refreshPrepayBalance(selectedCustomer.id); }}
                  />
                )}
                {officeOnlyCents > 0 && !invoicesNotReady && (
                  <p role="note" className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                    This customer also owes an opening balance of {formatPaymentCents(officeOnlyCents)}. Only an admin or Office can record a payment on it, so send that payment to the office. If one check covers both, send the whole check. Auto-Allocate skips it, and any amount left over here becomes prepay credit.
                  </p>
                )}
                {/* An opening balance kept by an earlier rep is not in this list, so a rep always sees the rule. */}
                {!canPayOpeningBalance && officeOnlyCents === 0 && !invoicesNotReady && (
                  <p role="note" className="mb-3 text-sm text-secondary">Only an admin or Office can record a payment on an opening balance. If this payment is for one, send it to the office.</p>
                )}
                {earlyPayCheckMatch && !invoicesNotReady && (
                  <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] leading-5 text-secondary">
                    <span className="flex min-w-0 flex-[1_1_16rem] items-start gap-1.5">
                      <Tag aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-crx-green" />
                      <span>
                        This check matches <span className="font-semibold text-nav-dark">{earlyPayCheckMatch.number}</span> with its early-pay discount.
                        {invoices.some((inv) => inv.invoice_id !== earlyPayCheckMatch.id && inv.allocated_cents > 0) && ' It is allocated to other invoices now.'}
                      </span>
                    </span>
                    <Button variant="secondary" size="sm" showChevron={false} className="min-h-11 shrink-0 md:min-h-0" disabled={submitting}
                      onClick={() => fillEarlyPay(earlyPayCheckMatch.id, earlyPayCheckMatch.fillCents, true)}>
                      Fill {earlyPayCheckMatch.number}
                    </Button>
                  </div>
                )}
                <p className="sr-only" role="status">{earlyPayStatus}</p>
                {loadingInvoices ? (
                  <div className="flex items-center justify-center py-12">
                    <div className="w-6 h-6 border-3 border-crx-green border-t-transparent rounded-full animate-spin" />
                  </div>
                ) : invoicesFailed ? (
                  // Not "no open invoices": a failed read must not look like a paid-up customer.
                  <LoadFailedState
                    title="Open invoices could not be loaded, so the check cannot be applied"
                    // Retrying keeps any amounts still on screen (a failed re-pick reload keeps them).
                    onRetry={() => { void fetchInvoices(selectedCustomer.id, true); void refreshPrepayBalance(selectedCustomer.id); }}
                  />
                ) : invoices.length === 0 ? (
                  <div className="text-center py-12 text-secondary text-sm">
                    No open invoices for this customer
                  </div>
                ) : (
                  // A size container: the early-pay line stays in view at the card's width while the table scrolls.
                  <div className="@container overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-gray-100">
                          <th className="text-left py-2 px-3 text-xs font-semibold text-secondary uppercase">Invoice #</th>
                          <th className="text-left py-2 px-3 text-xs font-semibold text-secondary uppercase">Date</th>
                          <th className="text-left py-2 px-3 text-xs font-semibold text-secondary uppercase">Due</th>
                          <th className="text-left py-2 px-3 text-xs font-semibold text-secondary uppercase">Days Aged</th>
                          <th className="text-right py-2 px-3 text-xs font-semibold text-secondary uppercase">Total</th>
                          <th className="text-right py-2 px-3 text-xs font-semibold text-secondary uppercase">Balance</th>
                          <th className="text-right py-2 px-3 text-xs font-semibold text-secondary uppercase w-[140px]">Allocate</th>
                        </tr>
                      </thead>
                      <tbody>
                        {invoices.map((inv) => {
                          const age = invoiceAge(inv.invoice_date, businessToday);
                          const amountError = allocationError(inv);
                          const errorId = `allocation-error-${inv.invoice_id}`;
                          const earlyPay = earlyPayLines.get(inv.invoice_id) ?? { kind: 'none' as const };
                          const lineId = `early-pay-${inv.invoice_id}`;
                          const focusAmount = !hasUsableButton(earlyPay);
                          return (
                            <Fragment key={inv.invoice_id}>
                            <tr className={`${earlyPay.kind === 'none' ? 'border-b border-gray-50' : ''} hover:bg-gray-25`}>
                              <td className="py-2.5 px-3 font-medium text-nav-dark">
                                {inv.invoice_number}
                                {inv.invoice_type === 'opening_balance' && <span className="block text-xs font-normal text-secondary">Opening balance</span>}
                              </td>
                              <td className="py-2.5 px-3 text-secondary">{new Date(inv.invoice_date + 'T00:00:00').toLocaleDateString()}</td>
                              <td className="py-2.5 px-3 text-secondary">
                                {inv.due_date ? new Date(inv.due_date + 'T00:00:00').toLocaleDateString() : '—'}
                              </td>
                              <td className="py-2.5 px-3">
                                <Badge variant={age > 90 ? 'danger' : age > 30 ? 'warning' : 'default'}>
                                  {age}d
                                </Badge>
                              </td>
                              <td className="py-2.5 px-3 text-right text-secondary">{formatPaymentCents(inv.total_amount_cents)}</td>
                              <td className="py-2.5 px-3 text-right font-medium text-red-600">{formatPaymentCents(inv.balance_cents)}</td>
                              <td className="py-2.5 px-3 text-right">
                                {inv.invoice_type === 'opening_balance' && !canPayOpeningBalance ? (
                                  <span className="text-xs text-secondary">Send this payment to the office</span>
                                ) : (
                                <div className="relative inline-block">
                                  <span className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-400 text-xs">$</span>
                                  <input
                                    ref={focusAmount ? focusEarlyPayControl(inv.invoice_id) : undefined}
                                    aria-label={`Allocate to ${inv.invoice_number}`}
                                    aria-describedby={[amountError && errorId, earlyPay.kind !== 'none' && lineId].filter(Boolean).join(' ') || undefined}
                                    type="text"
                                    inputMode="decimal"
                                    aria-invalid={amountError !== null}
                                    value={allocationDisplay(inv, lineEdit)}
                                    onFocus={(e) => e.currentTarget.select()}
                                    onBlur={() => setLineEdit(null)}
                                    placeholder={Number.isSafeInteger(inv.allocated_cents) ? '0.00' : 'Out of range'}
                                    disabled={submitting || customerBeingChanged}
                                    onChange={(e) => handleAllocationInput(inv.invoice_id, e)}
                                    className={`w-[120px] pl-5 pr-2 py-1.5 text-sm text-right border rounded-lg focus:outline-none focus:ring-2 ${allocationColors(inv)}`}
                                  />
                                </div>
                                )}
                                {amountError && (
                                  <p id={errorId} role={amountError === PAYMENT_LIMIT_MESSAGE ? 'alert' : undefined} className="text-xs text-red-500 mt-0.5">{amountError}</p>
                                )}
                              </td>
                            </tr>
                            {earlyPay.kind !== 'none' && (
                              <tr className="border-b border-gray-50">
                                <td colSpan={7} className="px-3 pb-3 pt-0">
                                  <div className="sticky left-3 w-[calc(100cqw-24px)]">
                                    <EarlyPayLine
                                      ref={focusAmount ? undefined : focusEarlyPayControl(inv.invoice_id)}
                                      id={lineId}
                                      state={earlyPay}
                                      showPrepay={exactBalance}
                                      invoiceNumber={inv.invoice_number}
                                      disabled={submitting || customerBeingChanged}
                                      onFill={(cents) => fillEarlyPay(inv.invoice_id, cents)}
                                      onUndo={() => undoEarlyPay(inv.invoice_id)}
                                    />
                                  </div>
                                </td>
                              </tr>
                            )}
                            </Fragment>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </Card>
          )}

          {recovery.message && <p role="alert" className="text-sm text-red-600">{recovery.message}</p>}
          {uncertainPayment && !retryRefused && !submitting && (
            <p role="alert" className="text-sm text-red-600">{uncertainMessage(uncertainPayment, hasAllocations)}</p>
          )}
          {retryRefused && (
            <p role="alert" className="text-sm text-red-600">{PAYMENT_RETRY_REFUSED_MESSAGE}</p>
          )}

          {/* Summary Bar: stays on screen (above the phone's bottom bar) while a long invoice list scrolls. */}
          {selectedCustomer && !amountsBlocked && checkCents > 0 && (
            <Card
              role="region"
              aria-label="Payment totals"
              className="sticky bottom-[calc(3.5rem+env(safe-area-inset-bottom))] md:bottom-0 z-20 shadow-lg"
            >
              <div className="flex items-center justify-between flex-wrap gap-4">
                <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
                  <div>
                    <span className="text-secondary">Check Total:</span>{' '}
                    <span className="font-semibold text-nav-dark">{formatPaymentCents(checkCents)}</span>
                  </div>
                  <div>
                    <span className="text-secondary">Allocated:</span>{' '}
                    <span className="font-semibold text-nav-dark">{formatPaymentCents(totalAllocated)}</span>
                  </div>
                  <div>
                    <span className="text-secondary">Remaining:</span>{' '}
                    <span
                      className={`font-semibold ${
                        !exactBalance ? 'text-secondary' : remaining === 0
                          ? 'text-crx-green'
                          : remaining > 0
                            ? 'text-amber-600'
                            : 'text-red-600'
                      }`}
                    >
                      {exactBalance ? formatPaymentCents(Math.abs(remaining)) : 'Amount out of range'}
                      {exactBalance && remaining > 0 && ' → Prepay'}
                      {exactBalance && remaining < 0 && ' over-allocated!'}
                    </span>
                  </div>
                  {earlyPayDiscountCents > 0 && (
                    <div className="text-emerald-800">
                      <span className="hidden sm:inline">Early-pay discount</span><span className="sm:hidden">Discount</span>:{' '}
                      <span className="font-semibold">{formatPaymentCents(earlyPayDiscountCents)}</span>
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {remaining > 0 && (
                    <div className="flex items-center gap-1 text-xs text-amber-600 mr-2">
                      <AlertTriangle className="w-3.5 h-3.5" />
                      <span>{exactBalance
                        ? formatPaymentCents(remaining) + ' will become a prepay credit'
                        : 'Prepay preview unavailable. Amount out of range.'}</span>
                    </div>
                  )}
                  <Button
                    variant="primary"
                    onClick={handleSubmit}
                    loading={submitting}
                    disabled={
                      recovery.reloadRequired ||
                      customerBeingChanged ||
                      invoicesNotReady ||
                      paymentDateError !== null ||
                      remaining < 0 ||
                      hasValidationError ||
                      checkCents <= 0 ||
                      (!hasAllocations && remaining <= 0)
                    }
                    icon={<DollarSign className="w-4 h-4" />}
                  >
                    Apply Payment
                  </Button>
                </div>
              </div>
            </Card>
          )}
        </>
      )}

      <UnsavedChangesModal
        open={leaveBlocker.state === 'blocked'}
        onStay={() => leaveBlocker.reset?.()}
        onLeave={() => leaveBlocker.proceed?.()}
      />

      {/* One warning covers every question: a second modal in the same spot would catch a double tap. */}
      <ConfirmModal
        open={paymentToConfirm !== null}
        onClose={() => { submitAttemptRef.current += 1; setPaymentToConfirm(null); }}
        onConfirm={() => { if (paymentToConfirm) handleConfirmed(paymentToConfirm); }}
        title={paymentToConfirm ? confirmTitle(paymentToConfirm) : ''}
        message={paymentToConfirm ? confirmMessage(paymentToConfirm) : ''}
        confirmLabel={paymentToConfirm ? confirmLabel(paymentToConfirm) : 'Continue'}
        variant="warning"
      />

      {/* The database found this check already recorded for this customer. Hidden without a token: nothing to confirm. */}
      <ConfirmModal
        open={duplicateToConfirm !== null}
        onClose={() => { submitAttemptRef.current += 1; setDuplicateToConfirm(null); }}
        onConfirm={() => recordAnyway.confirm(() => {
          const refusal = duplicateToConfirm?.outcome.refusal;
          if (duplicateToConfirm && refusal) {
            void executeSubmit(duplicateToConfirm.payment, submitAttemptRef.current,
              { token: refusal.token, paymentDate: duplicateToConfirm.paymentDate });
          }
        })}
        title="Possible Duplicate Payment"
        message={duplicateToConfirm
          ? duplicateCheckMessage(duplicateToConfirm.outcome, duplicateToConfirm.payment.checkNumber || duplicateToConfirm.payment.reference)
          : ''}
        confirmLabel={recordAnyway.label}
        variant="warning"
        loading={submitting}
      />
    </div>
  );
}
