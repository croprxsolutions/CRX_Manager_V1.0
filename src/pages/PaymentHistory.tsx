/**
 * PaymentHistory — View and void past payment allocations
 *
 * Sprint 11: Financial Workflows
 */
import { useEffect, useState, useCallback, useRef, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { DollarSign, XCircle, RefreshCw, ChevronDown, ChevronUp } from 'lucide-react';
import {
  PaymentActions, PaymentMobileRow, PaymentStatus, PaymentTotal, ReturnCheckDialog, type PaymentRow,
} from '../components/prepay/PaymentHistoryParts';
import { Sentry } from '../lib/sentry';
import { toSentryError } from '../lib/sentryError';
import Card from '../components/ui/Card';
import Button from '../components/ui/Button';
import Input from '../components/ui/Input';
import DatePicker from '../components/ui/DatePicker';
import DataTable, { type Column } from '../components/ui/DataTable';
import { LoadFailedState } from '../components/ui/EmptyState';
import Modal from '../components/ui/Modal';
import CustomerSearchPicker from '../components/customers/CustomerSearchPicker';
import { useToast } from '../components/ui/Toast';
import { useAuth } from '../contexts/AuthContext';
import { supabase, assertRpcResult } from '../lib/db';
import { fetchAllRows, pageWithList } from '../lib/pagedRead';
import {
  fetchPaymentsReceived, paymentRowNote, receivedNote, receivedShown, receivedTotals, samePayments, type ReceivedRow,
} from '../lib/paymentsReceived';
import { runCriticalAction } from '../lib/criticalAction';
import { exportToCSV, fmtCSV } from '../lib/csvExport';
import { parseLocalDate, todayInBusinessTz } from '../lib/dateUtils';
import {
  dateRangeCaption,
  dateRangePreset,
  dayParam,
  firstOfBusinessMonth,
  isDayInRange,
  isRangeBackwards,
  paymentBusinessDate,
} from '../lib/paymentDateRange';
import { useIdempotencyKey } from '../hooks/useIdempotencyKey';
import { useCustomerParam } from '../hooks/useCustomerParam';
import { getIdempotencyBindingRejection } from '../lib/idempotency';
import { formatCents as fmt, formatCentsMinus } from '../lib/money';

interface AllocationSet extends PaymentRow {
  [k: string]: unknown;
  id: string;
  customer_id: string;
  farm_name: string;
  total_payment_cents: number;
  total_allocated_cents: number;
  payment_method: string | null;
  check_number: string | null;
  reference_number: string | null;
  payment_date: string | null;
  season: number | null;
  is_active: boolean;
  notes: string | null;
  created_at: string;
}

interface InvoiceAllocation {
  id: string;
  invoice_id: string | null;
  invoice_number?: string;
  amount_cents: number;
  split_percentage: number;
  bill_to_customer_id: string;
  bill_to_farm_name?: string;
}

const QUICK_CHOICES = [
  { key: 'today', label: 'Today' },
  { key: 'month', label: 'This month' },
  { key: 'all', label: 'All dates' },
] as const;

// The customer box, From/To pickers plus Today / This month / All dates. Days are Chicago business days.
function PaymentDateFilter({ customerBox, fromDate, toDate, onChange }: {
  customerBox: ReactNode;
  fromDate: string | null;
  toDate: string | null;
  onChange: (from: string | null, to: string | null) => void;
}) {
  const activePreset = dateRangePreset(fromDate, toDate);
  const choose = (key: (typeof QUICK_CHOICES)[number]['key']) => {
    const today = todayInBusinessTz();
    if (key === 'today') onChange(today, today);
    else if (key === 'month') onChange(firstOfBusinessMonth(), today);
    else onChange(null, null);
  };
  return (
    <Card>
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start">
        {customerBox}
        <div className="w-full sm:w-48">
          <DatePicker label="From" value={fromDate} onChange={(v) => onChange(v, toDate)} />
        </div>
        <div className="w-full sm:w-48">
          <DatePicker
            label="To"
            value={toDate}
            onChange={(v) => onChange(fromDate, v)}
            error={isRangeBackwards(fromDate, toDate) ? 'To is before From' : undefined}
          />
        </div>
        <div className="flex flex-wrap gap-2 sm:pt-6" role="group" aria-label="Quick date choices">
          {QUICK_CHOICES.map(({ key, label }) => (
            <button
              key={key}
              type="button"
              onClick={() => choose(key)}
              aria-pressed={activePreset === key}
              className={`h-11 md:h-10 px-3 rounded-full border text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-crx-green focus-visible:ring-offset-2 ${
                activePreset === key
                  ? 'border-crx-green bg-crx-green-light text-crx-green'
                  : 'border-gray-300 bg-white text-nav-dark hover:bg-gray-50'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
    </Card>
  );
}

const isAdminProfile = (p: { role?: string | null } | null | undefined) => p?.role === 'admin';

/**
 * Payment History's list (Record Payments only, as Month-End counts them) and then the received rows. The second read
 * sees any return recorded during the first, so a returned check never shows as Active (Sol r2 HIGH 2). Read again
 * (up to twice) while another user's payment or void lands between the two reads.
 */
async function readPaymentHistory() {
  for (let attempt = 1; ; attempt += 1) {
    const { data, error } = await fetchAllRows((from, to) => pageWithList(supabase
      .from('allocation_sets')
      .select(`
        id, customer_id, total_payment_cents, total_allocated_cents,
        payment_method, check_number, reference_number, payment_date,
        season, is_active, notes, created_at,
        customers!allocation_sets_customer_id_fkey ( farm_name )
      `, { count: 'exact' })
      .eq('entity_type', 'payment')
      .order('created_at', { ascending: false })
      .order('id')
      .range(from, to)));
    if (error || !data) return { data: null, rows: null, failed: error };
    const { rows, failed } = await fetchPaymentsReceived()
      .then((r) => ({ rows: r, failed: null as unknown }), (err: unknown) => ({ rows: null, failed: err }));
    if (!rows) return { data: null, rows: null, failed };
    if (samePayments(data, rows)) return { data, rows, failed: null };
    if (attempt === 3) return { data: null, rows: null, failed: new Error('payment history kept changing between its two reads') };
  }
}

/** A returned check's negative row, shaped like a listed payment (no expand, no menu). */
function returnRow(r: ReceivedRow): AllocationSet {
  return {
    id: `returned-${r.payment_id ?? r.credit_id}`, customer_id: r.customer_id, farm_name: r.farm_name || 'Unknown',
    total_payment_cents: r.cents, total_allocated_cents: 0, payment_method: 'check', check_number: r.reference,
    reference_number: null, payment_date: r.day, season: null, is_active: true, notes: null, created_at: r.day, returnOf: r,
  };
}

/** Newest day first; on one day a returned check's row comes first, then the list's order (newest entered first). */
function byDayDesc(rows: AllocationSet[]): AllocationSet[] {
  const day = (r: AllocationSet) => paymentBusinessDate(r.payment_date, r.created_at);
  return rows.map((r, i) => ({ r, i })).sort((a, b) => day(b.r).localeCompare(day(a.r)) || a.i - b.i).map((x) => x.r);
}

/** The Prepay Credits note: how many checks entered there the totals include, and any that came back. */
function prepayNote(count: number, cents: number, cameBack: number): string | null {
  if (count === 0 && cameBack === 0) return null;
  const back = cameBack === 1 ? ' One came back: its Returned check row is listed.'
    : cameBack > 1 ? ` ${cameBack} came back: their Returned check rows are listed.` : '';
  return `Totals include ${count} check(s) entered on Prepay Credits (${fmt(cents)}), not listed below.${back} Export CSV lists each one.`;
}

// What the empty list says, by which filters are set.
function emptyListText(customerChosen: boolean, datesChosen: boolean): { title: string; description: string } {
  if (customerChosen) {
    return { title: `No payments for this customer${datesChosen ? ' in these dates' : ''}`, description: 'Change the customer or the dates' };
  }
  if (datesChosen) return { title: 'No payments in these dates', description: 'Change the dates or choose All dates' };
  return { title: 'No payments yet', description: 'Payment allocations will appear here after you record payments' };
}

/** The open payment, or null when the filters now hide it from the list. */
function shownExpandedId(expandedId: string | null, shown: ReadonlyArray<{ id: string }>): string | null {
  return expandedId && shown.some((p) => p.id === expandedId) ? expandedId : null;
}

export default function PaymentHistory() {
  const { profile } = useAuth();
  const { toast } = useToast();
  const voidPaymentIdem = useIdempotencyKey('void_payment', profile?.id || '');

  const [payments, setPayments] = useState<AllocationSet[]>([]);
  // X3/X7: what Month-End counts (payments, Prepay Credits checks, returned checks), for admin and Office alike.
  const [received, setReceived] = useState<ReceivedRow[]>([]);
  const [loading, setLoading] = useState(true);
  // The last list read failed: no rows or totals, so it never reads as "No payments yet".
  const [loadFailed, setLoadFailed] = useState(false);

  // Expanded row
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [allocations, setAllocations] = useState<InvoiceAllocation[]>([]);
  const [loadingAllocs, setLoadingAllocs] = useState(false);
  const [allocsFailed, setAllocsFailed] = useState(false);
  // Only the latest opened payment's read may set its allocations.
  const allocSeq = useRef(0);

  // Void modal
  const [voidPayment, setVoidPayment] = useState<AllocationSet | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [savingVoid, setSavingVoid] = useState(false);

  // The payment being marked returned (M9).
  const [returnPayment, setReturnPayment] = useState<AllocationSet | null>(null);
  const isAdmin = isAdminProfile(profile);
  // Date filter (Chicago business days, inclusive). Empty = all dates, as before. A link may
  // open the page on a range (?from=YYYY-MM-DD&to=YYYY-MM-DD, e.g. from Month-End Close).
  const [searchParams] = useSearchParams();
  const [fromDate, setFromDate] = useState<string | null>(() => dayParam(searchParams.get('from')));
  const [toDate, setToDate] = useState<string | null>(() => dayParam(searchParams.get('to')));
  // The A/R screens' shared customer box (?customer=, carried between tabs). Empty = every customer.
  const { customerId, customerName, customerLabel, setCustomer } = useCustomerParam();

  // A refresh after voiding a payment is a multi-page read; an older, slower
  // load must not overwrite the newer list, so only the latest may set state.
  const fetchSeq = useRef(0);
  const fetchPayments = useCallback(async () => {
    const seq = ++fetchSeq.current;
    setLoading(true);
    const { data, rows: receivedRows, failed } = await readPaymentHistory();
    if (seq !== fetchSeq.current) return;

    // Either read failing leaves totals short (or a returned check showing as Active), so both fail together.
    if (!data || !receivedRows) {
      if (failed) Sentry.captureException(toSentryError(failed), { extra: { context: 'payment_history_received' } });
      toast('error', 'Failed to load payment history');
      // An older list, or none, would look current under zero totals.
      setPayments([]);
      setReceived([]);
      setLoadFailed(true);
      // Close the open payment too: its allocations may have changed (a void) and it is no longer listed.
      allocSeq.current += 1;
      setExpandedId(null);
      setAllocations([]);
      setAllocsFailed(false);
      setLoadingAllocs(false);
      // And any open void confirmation: it shows a payment from the list that failed to load.
      setVoidPayment(null);
      setLoading(false);
      return;
    }
    const mapped: AllocationSet[] = data.map((row: Record<string, unknown>) => ({
      ...(row as AllocationSet),
      // A payment saved with no total counts its allocated amount (as Month-End does), so it shows that too.
      total_payment_cents: (row.total_payment_cents ?? row.total_allocated_cents ?? 0) as number,
      farm_name: (row.customers as { farm_name: string } | null)?.farm_name || 'Unknown',
    }));
    setLoadFailed(false);
    setPayments(mapped);
    setReceived(receivedRows);
    setLoading(false);
  }, [toast]);

  useEffect(() => {
    fetchPayments();
  }, [fetchPayments]);

  // Fetch allocations for expanded row
  const fetchAllocations = useCallback(async (setId: string) => {
    const seq = ++allocSeq.current;
    setLoadingAllocs(true);
    // Never show the previously opened payment's allocations under this one.
    setAllocations([]);
    setAllocsFailed(false);
    const { data, error } = await supabase
      .from('invoice_line_allocations')
      .select(`
        id, invoice_id, amount_cents, split_percentage, bill_to_customer_id,
        invoices!invoice_line_allocations_invoice_id_fkey ( invoice_number ),
        customers!invoice_line_allocations_bill_to_customer_id_fkey ( farm_name )
      `)
      .eq('allocation_set_id', setId)
      .order('created_at');
    // Another payment was opened (or this one closed) while this loaded.
    if (seq !== allocSeq.current) return;

    if (error || !data) {
      toast('error', 'Failed to load allocations');
      setAllocsFailed(true);
    } else {
      const mapped: InvoiceAllocation[] = data.map((row: Record<string, unknown>) => ({
        ...(row as unknown as InvoiceAllocation),
        invoice_number: (row.invoices as { invoice_number: string } | null)?.invoice_number || '—',
        bill_to_farm_name: (row.customers as { farm_name: string } | null)?.farm_name || 'Unknown',
      }));
      setAllocations(mapped);
    }
    setLoadingAllocs(false);
  }, [toast]);

  const closeExpanded = useCallback(() => {
    // A read still running for the closed payment must not fill the list.
    allocSeq.current += 1;
    setExpandedId(null);
    setAllocations([]);
    setAllocsFailed(false);
    setLoadingAllocs(false);
  }, []);

  const toggleExpand = (id: string) => {
    if (expandedId === id) {
      closeExpanded();
    } else {
      setExpandedId(id);
      fetchAllocations(id);
    }
  };

  // Void payment
  const openVoid = (payment: AllocationSet) => {
    setVoidPayment(payment);
    setVoidReason('');
    // The key is kept across opens: the server binds it to this payment and reason, so another
    // payment is refused rather than replayed, and an unresolved void retried unchanged replays.
  };

  const handleVoid = async () => {
    if (!voidPayment || !voidReason.trim()) {
      toast('error', 'A reason is required to void a payment');
      return;
    }

    await runCriticalAction({
      action: async () => {
        const { data, error } = await supabase.rpc('void_payment', {
          p_allocation_set_id: voidPayment.id,
          p_reason: voidReason.trim(),
          p_performed_by: profile?.id,
          p_idempotency_key: voidPaymentIdem.getKey(),
        });
        if (error) {
          // Refused as another request's retry key: nothing was voided, so start the next try fresh.
          // Only 'intent' and 'actor' prove nothing committed under this key; a 'receipt' refusal keeps it.
          const bindingRejection = getIdempotencyBindingRejection(error);
          if (bindingRejection === 'intent' || bindingRejection === 'actor') voidPaymentIdem.resetKey();
          throw error;
        }
        const result = assertRpcResult<{ success: boolean; reversed_cents: number; invoices_affected: number }>(data, 'void_payment');
        if (!result?.success) throw new Error('Void failed');
      },
      toast,
      setLoading: setSavingVoid,
      successMessage: `Voided payment ${voidPayment.check_number || voidPayment.reference_number || voidPayment.id.slice(0, 8)} (${fmt(voidPayment.total_payment_cents)})`,
      sentryTag: 'void_payment',
      onSuccess: () => {
        voidPaymentIdem.resetKey(); // confirmed success — next void is a new intent
        setVoidPayment(null);
        fetchPayments();
      },
    });
  };

  // A range that hides the opened payment closes it through the openId effect below.
  const changeRange = (from: string | null, to: string | null) => {
    setFromDate(from);
    setToDate(to);
  };

  const rangeInvalid = isRangeBackwards(fromDate, toDate);
  const isFiltered = !!(fromDate || toDate);
  // Display only: the list, totals and export cover the chosen customer's payments dated inside the range.
  const shownPayments = rangeInvalid
    ? []
    : payments.filter((p) => (!customerId || p.customer_id === customerId)
      && isDayInRange(paymentBusinessDate(p.payment_date, p.created_at), fromDate, toDate));
  // Money received in the range exactly as Month-End Close counts it (one database list, X3/X7): a returned check
  // stays counted on the day it was paid and comes off, as its own negative row, on the day it was recorded.
  const shownReceived = receivedShown(received, customerId, fromDate, toDate);
  const totals = receivedTotals(shownReceived);
  const shownReturns = shownReceived.filter((r) => r.kind === 'returned_check');
  const tableRows = byDayDesc([...shownReturns.map(returnRow), ...shownPayments]);
  // Each returned Record Payment: the day its return was recorded (its status, note and menu).
  const returnedOn = new Map(received.filter((r) => r.kind === 'returned_check' && r.payment_id).map((r) => [r.payment_id as string, r.day]));
  const counted = new Set(received.filter((r) => r.kind === 'payment').map((r) => r.payment_id));
  // A payment the filters now hide must not keep its allocations open under another customer.
  const openId = shownExpandedId(expandedId, shownPayments);
  useEffect(() => {
    if (expandedId && !openId) closeExpanded();
  }, [expandedId, openId, closeExpanded]);
  const customerCaption = customerId ? ` for ${customerName || 'this customer'}` : '';
  const rangeCaption = dateRangeCaption(fromDate, toDate) + customerCaption;
  const emptyText = emptyListText(!!customerId, isFiltered);

  const voidedCount = shownPayments.filter((p) => !p.is_active).length;
  const prepayCameBack = shownReturns.filter((r) => r.credit_id).length;
  // Tablets (768–1023 px): Method folds into the Check # cell and cells pad less, so Customer keeps its width.
  const tight = 'md:max-lg:px-2';

  // M9: the ⋯ menu (Mark check as returned, then Void payment last), admin only; a return row has none.
  const actionsFor = (r: AllocationSet) => (isAdmin && !r.returnOf
    ? <PaymentActions r={r} returnedOn={returnedOn.get(r.id)} onReturn={setReturnPayment} onVoid={openVoid} /> : null);
  const statusBadge = (r: AllocationSet) => <PaymentStatus r={r} returnedOn={returnedOn.get(r.id)} />;
  const mobileRow = (r: AllocationSet) => (
    <PaymentMobileRow r={r} status={statusBadge(r)} actions={actionsFor(r)} note={paymentRowNote(r.returnOf, r.payment_date, returnedOn.get(r.id))} />
  );

  const columns: Column<AllocationSet>[] = [
    {
      key: 'payment_date',
      header: 'Date',
      sortable: true,
      className: tight,
      render: (r) => (r.returnOf ? (
        // A return row has nothing to expand; the gap keeps its date under the others.
        <span className="flex items-center gap-2 font-medium text-nav-dark whitespace-nowrap">
          <span className="w-4" aria-hidden="true" />{parseLocalDate(r.returnOf.day).toLocaleDateString()}
        </span>
      ) : (
        <button
          onClick={(e) => { e.stopPropagation(); toggleExpand(r.id); }}
          className="flex items-center gap-2 text-nav-dark hover:text-crx-green transition-colors text-left"
        >
          {expandedId === r.id ? <ChevronUp className="w-4 h-4 text-secondary" /> : <ChevronDown className="w-4 h-4 text-secondary" />}
          <span className="font-medium">
            {r.payment_date ? parseLocalDate(r.payment_date).toLocaleDateString() : new Date(r.created_at).toLocaleDateString()}
          </span>
        </button>
      )),
    },
    {
      key: 'farm_name',
      header: 'Customer',
      sortable: true,
      className: tight,
      render: (r) => {
        const note = paymentRowNote(r.returnOf, r.payment_date, returnedOn.get(r.id));
        return <><span className="font-medium">{r.farm_name}</span>{note && <span className="mt-0.5 block text-xs text-secondary">{note}</span>}</>;
      },
    },
    { key: 'payment_method', header: 'Method', className: 'hidden lg:table-cell', render: (r) => <span className="capitalize">{r.payment_method || '—'}</span> },
    {
      key: 'check_number',
      header: 'Check #',
      className: tight,
      // A check number never breaks; on a tablet the folded-in method may sit on its own line.
      render: (r) => <><span className="capitalize lg:hidden">{r.payment_method ? `${r.payment_method} ` : ''}</span><span className="whitespace-nowrap">{r.check_number || r.reference_number || '—'}</span></>,
    },
    {
      key: 'total_payment_cents',
      header: 'Total',
      sortable: true,
      className: tight,
      render: (r) => <PaymentTotal cents={r.total_payment_cents || 0} />,
    },
    {
      key: 'total_allocated_cents',
      header: 'Allocated',
      className: tight,
      // A returned check's invoice payments were reversed, so nothing of it is allocated any more.
      render: (r) => <span>{r.returnOf ? '—' : fmt(returnedOn.has(r.id) ? 0 : r.total_allocated_cents || 0)}</span>,
    },
    {
      key: 'is_active',
      header: 'Status',
      className: tight,
      render: (r) => statusBadge(r),
    },
    {
      key: 'id',
      header: '',
      className: tight,
      render: (r) => actionsFor(r),
    },
  ];

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-semibold font-heading text-nav-dark">Payment History</h2>
          <p className="text-sm text-secondary mt-1">View payments, mark returned checks and void incorrect entries</p>
        </div>
        <div className="flex gap-2">
          <Button
            variant="secondary"
            size="sm"
            icon={<RefreshCw className="w-4 h-4" />}
            onClick={fetchPayments}
            showChevron={false}
          >
            Refresh
          </Button>
          <Button
            variant="secondary"
            size="sm"
            // A failed or unfinished load must not export as if it were the whole list.
            disabled={loadFailed || loading}
            onClick={() =>
              exportToCSV(
                [
                  // Same Check # as the table: a typed reference when there is no check number.
                  // A returned check's invoice payments were reversed: nothing of it is allocated any more (as the table).
                  // Active = counted in Payments Received (a payment with no payment date is listed but not counted).
                  ...shownPayments.map((p) => ({
                    ...p, check_number: p.check_number || p.reference_number, source: 'Record Payments',
                    total_allocated_cents: returnedOn.has(p.id) ? 0 : p.total_allocated_cents,
                    is_active: counted.has(p.id),
                  })),
                  // Prepay Credits checks, old-table payments and returned checks (negative): with the active Record
                  // Payments, the Active lines add up to Payments Received.
                  ...shownReceived.filter((r) => r.kind !== 'payment').map((r) => ({
                    // The old payments table's method is not in the list: left blank rather than guessed.
                    payment_date: r.day, farm_name: r.farm_name || 'Unknown', payment_method: r.kind === 'legacy' ? '' : 'check', check_number: r.reference,
                    total_payment_cents: r.cents, total_allocated_cents: 0, is_active: true,
                    source: { prepay_check: 'Prepay Credits', legacy: 'Payments (old)', returned_check: 'Returned check', payment: '' }[r.kind],
                  })),
                ] as unknown as Record<string, unknown>[],
                [
                  { key: 'source', header: 'Entered On' },
                  { key: 'payment_date', header: 'Date' },
                  { key: 'farm_name', header: 'Customer' },
                  { key: 'payment_method', header: 'Method' },
                  { key: 'check_number', header: 'Check #' },
                  { key: 'total_payment_cents', header: 'Total ($)', format: (v: unknown) => fmtCSV((Number(v) || 0) / 100) },
                  { key: 'total_allocated_cents', header: 'Allocated ($)', format: (v: unknown) => fmtCSV((Number(v) || 0) / 100) },
                  { key: 'is_active', header: 'Active' },
                ],
                'payment-history',
              )
            }
          >
            Export CSV
          </Button>
        </div>
      </div>

      {/* Date filter: totals a day's deposit or a month's payments. */}
      <PaymentDateFilter
        customerBox={(
          <div className="w-full sm:w-64">
            <label htmlFor="payment-history-customer" className="block text-sm font-medium text-nav-dark mb-1">Customer</label>
            <CustomerSearchPicker
              id="payment-history-customer"
              value={customerId}
              selectedLabel={customerLabel}
              onSelect={(customer) => setCustomer(customer)}
              // A past payment can belong to a customer who is inactive now.
              activeOnly={false}
              placeholder="All customers"
              ariaLabel="Payment History customer"
            />
          </div>
        )}
        fromDate={fromDate}
        toDate={toDate}
        onChange={changeRange}
      />

      {/* Summary Cards: hidden while loading, after a failed load, and for an impossible range, where $0 would read as "no payments". */}
      {!loadFailed && !loading && !rangeInvalid && (
      <>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card>
          <div className="flex items-center gap-3 mb-2">
            <div className="w-10 h-10 rounded-lg bg-crx-green-light flex items-center justify-center">
              <DollarSign className="w-5 h-5 text-crx-green" />
            </div>
            <span className="text-sm text-secondary">Payments Received</span>
          </div>
          <p className={`text-2xl font-semibold font-heading ${totals.cents < 0 ? 'text-red-700' : 'text-crx-green'}`}>{formatCentsMinus(totals.cents)}</p>
          <p className="text-xs font-medium text-nav-dark mt-1">{receivedNote(totals.count, totals.returnedCount, totals.returnedCents)}</p>
          <p className="text-xs text-secondary">{rangeCaption}</p>
        </Card>
        <Card>
          <div className="flex items-center gap-3 mb-2">
            <div className="w-10 h-10 rounded-lg bg-blue-50 flex items-center justify-center">
              <DollarSign className="w-5 h-5 text-blue-600" />
            </div>
            <span className="text-sm text-secondary">Total Payments</span>
          </div>
          <p className="text-2xl font-semibold font-heading text-blue-600">{shownPayments.length + totals.prepayCount + totals.legacyCount}</p>
          <p className="text-xs text-secondary mt-1">{rangeCaption}</p>
        </Card>
        <Card>
          <div className="flex items-center gap-3 mb-2">
            <div className="w-10 h-10 rounded-lg bg-red-50 flex items-center justify-center">
              <XCircle className="w-5 h-5 text-red-600" />
            </div>
            <span className="text-sm text-secondary">Voided Payments</span>
          </div>
          <p className="text-2xl font-semibold font-heading text-red-600">{voidedCount}</p>
          <p className="text-xs text-secondary mt-1">payments dated {rangeCaption}</p>
        </Card>
      </div>
      {prepayNote(totals.prepayCount, totals.prepayCents, prepayCameBack) && (
        <p className="text-sm text-secondary">{prepayNote(totals.prepayCount, totals.prepayCents, prepayCameBack)}</p>
      )}
      </>
      )}

      {/* Data Table */}
      <Card padding={false}>
        <div className="p-5">
          <DataTable
            data={tableRows as unknown as Record<string, unknown>[]}
            columns={columns as unknown as Column<Record<string, unknown>>[]}
            searchable
            searchPlaceholder="Search by customer or check #"
            mobileRow={mobileRow as unknown as (row: Record<string, unknown>) => React.ReactNode}
            rowClassName={(row) => (row.returnOf ? 'bg-red-50/55! [&>td:first-child]:shadow-[inset_3px_0_0_var(--color-red-200)]' : '')}
            searchKeys={['farm_name', 'check_number', 'reference_number', 'payment_method']}
            emptyTitle={emptyText.title}
            emptyDescription={emptyText.description}
            loading={loading}
            loadError={loadFailed}
            onRetry={() => { void fetchPayments(); }}
          />

          {/* Expanded allocations for selected payment */}
          {openId && (
            <div className="mt-4 border-t border-gray-100 pt-4">
              <h3 className="text-sm font-semibold text-nav-dark mb-3">Invoice Allocations</h3>
              {loadingAllocs ? (
                <p className="text-sm text-secondary py-4 text-center">Loading allocations...</p>
              ) : allocsFailed ? (
                <LoadFailedState title="This payment's allocations could not be loaded" onRetry={() => { void fetchAllocations(openId); }} />
              ) : allocations.length === 0 ? (
                <p className="text-sm text-secondary py-4 text-center">No invoice allocations for this payment</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-gray-100">
                        <th className="text-left py-2 px-3 text-secondary font-medium">Invoice #</th>
                        <th className="text-left py-2 px-3 text-secondary font-medium">Bill-To Customer</th>
                        <th className="text-right py-2 px-3 text-secondary font-medium">Amount</th>
                        <th className="text-right py-2 px-3 text-secondary font-medium">Split %</th>
                      </tr>
                    </thead>
                    <tbody>
                      {allocations.map((a) => (
                        <tr key={a.id} className="border-b border-gray-50 hover:bg-gray-50/50">
                          <td className="py-2 px-3 font-medium">{a.invoice_number || '—'}</td>
                          <td className="py-2 px-3">{a.bill_to_farm_name || '—'}</td>
                          <td className="py-2 px-3 text-right font-medium">{fmt(a.amount_cents)}</td>
                          <td className="py-2 px-3 text-right text-secondary">{Number(a.split_percentage).toFixed(1)}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      </Card>

      <ReturnCheckDialog payment={returnPayment} onClose={() => setReturnPayment(null)} onRecorded={() => { void fetchPayments(); }} />

      {/* Void Payment Modal */}
      <Modal open={!!voidPayment} onClose={() => setVoidPayment(null)} title="Void Payment">
        {voidPayment && (
          <div className="space-y-4">
            <p className="text-sm text-secondary">
              Voiding will reverse all invoice allocations and mark this payment as inactive.
              This action cannot be undone — to correct the payment, void it and re-enter.
            </p>
            <div className="bg-red-50 p-3 rounded-lg text-sm space-y-1">
              <div className="flex justify-between">
                <span className="text-secondary">Customer</span>
                <span className="font-medium">{voidPayment.farm_name}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-secondary">Check/Ref</span>
                <span className="font-medium">{voidPayment.check_number || voidPayment.reference_number || '—'}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-secondary">Total Payment</span>
                <span className="font-medium text-red-600">{fmt(voidPayment.total_payment_cents || 0)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-secondary">Allocated</span>
                <span>{fmt(voidPayment.total_allocated_cents || 0)}</span>
              </div>
            </div>
            <Input
              label="Reason *"
              value={voidReason}
              onChange={(e) => setVoidReason(e.target.value)}
              placeholder="Why is this payment being voided?"
              required
            />
            <div className="flex justify-end gap-3 pt-2">
              <Button variant="ghost" onClick={() => setVoidPayment(null)}>Cancel</Button>
              <Button
                onClick={handleVoid}
                loading={savingVoid}
                icon={<XCircle className="w-4 h-4" />}
                className="bg-red-600 hover:bg-red-700 text-white"
              >
                Void Payment
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
