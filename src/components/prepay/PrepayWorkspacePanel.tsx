/**
 * PrepayWorkspace — Split-panel workspace for applying prepay buckets
 * to unpaid invoices. Fully manual — bookkeeper has 100% control.
 *
 * Layout: Left panel (prepay buckets by check) | Right panel (unpaid invoices)
 * Bottom toolbar: Save Allocations | Reset
 */
import { useEffect, useState, useCallback, useRef } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import {
  ArrowLeft, ArrowRight, CheckCircle2, DollarSign, RotateCcw, Save,
} from 'lucide-react';
import Card from '../ui/Card';
import Button from '../ui/Button';
import Badge from '../ui/Badge';
import { LoadFailedState } from '../ui/EmptyState';
import { useToast } from '../ui/Toast';
import { useAuth } from '../../contexts/AuthContext';
import { supabase, assertRpcResult } from '../../lib/db';
import { localToday } from '../../lib/dateUtils';
import { formatCents as fmt } from '../../lib/money';
import { fetchAllRows, pageWithList } from '../../lib/pagedRead';
import { Sentry } from '../../lib/sentry';
import { CUSTOMER_PARAM } from '../../hooks/useCustomerParam';
import ApplyPrepayModal, { type EarlyPayOffers, type PrepayBucket, type UnpaidInvoice } from './ApplyPrepayModal';
import { prepayOriginKey, prepayOriginLabel } from './prepayOrigin';
import UnconfirmedPrepayBatch from './UnconfirmedPrepayBatch';
import { usePrepayBatchSave, usePrepaySaveRunning, type PendingAllocation } from './usePrepayBatchSave';

// M5 (Mason's review MED 4): "Full" pays an invoice with an open early-pay offer in full WITH its discount. Only
// offers the database still says can be earned; a failed read leaves Full as it was (the whole rest).
async function readEarlyPayOffers(loaded: UnpaidInvoice[]): Promise<EarlyPayOffers> {
  const offers: EarlyPayOffers = {};
  const offered = loaded.filter((i) => i.invoice_type === 'chemical_sale' && (i.discount_earned_cents ?? 0) > 0).map((i) => i.id);
  for (let i = 0; i < offered.length; i += 500) {
    const { data: ep, error: epError } = await supabase.rpc('get_invoice_early_pay', { p_invoice_ids: offered.slice(i, i + 500) });
    let rows: Array<{ invoice_id: string; offer_cents: number; discount_date: string | null; taken_cents: number; blocked: string | null }> | null = null;
    if (!epError) { try { rows = assertRpcResult(ep, 'get_invoice_early_pay'); } catch { rows = null; } }
    for (const r of Array.isArray(rows) ? rows : []) {
      if (r.offer_cents > 0 && r.discount_date && r.taken_cents === 0 && !r.blocked) offers[r.invoice_id] = { offerCents: r.offer_cents, discountDate: r.discount_date };
    }
  }
  return offers;
}

/** One customer's open credits and unpaid invoices. */
function useCustomerPrepay(selectedCustomerId: string) {
  const { toast } = useToast();
  const [buckets, setBuckets] = useState<PrepayBucket[]>([]);
  const [invoices, setInvoices] = useState<UnpaidInvoice[]>([]);
  // M5: open early-pay offers that a prepay applied today can still take (get_invoice_early_pay), by invoice id.
  const [earlyPayOffers, setEarlyPayOffers] = useState<EarlyPayOffers>({});
  const [loading, setLoading] = useState(false);
  // The last load failed: an error shows instead of the Apply panels.
  const [loadFailed, setLoadFailed] = useState(false);
  // Only the newest load may set state.
  const loadSeq = useRef(0);

  const fetchData = useCallback(async () => {
    if (!selectedCustomerId) return;
    const seq = ++loadSeq.current;
    setLoading(true);

    // Both lists are read page by page (one request stops at the server's row cap).
    const [bucketsRes, invoicesRes] = await Promise.all([
      fetchAllRows<PrepayBucket>((from, to) => pageWithList(supabase
        .from('prepay_credits')
        .select('id, customer_id, reference_number, bucket_label, original_amount_cents, balance_cents, created_at, payment_method, source_type, source_reference, allocation_set_id, payment:allocation_sets(customer_id, payment_method, check_number, reference_number, payment_date)', { count: 'exact' })
        .eq('customer_id', selectedCustomerId)
        .gt('balance_cents', 0)
        .order('created_at', { ascending: true })
        .order('id')
        .range(from, to))),
      fetchAllRows((from, to) => pageWithList(supabase
        .from('invoices')
        .select('id, invoice_number, invoice_type, total_amount_cents, balance_cents, discount_earned_cents, due_date, created_at', { count: 'exact' })
        .eq('customer_id', selectedCustomerId)
        // 'overdue' too: the daily cron (06:00 UTC) flips past-due posted invoices to 'overdue', and
        // apply_prepay_to_invoice accepts both (same fix as PaymentAllocation, U1 #41).
        .in('status', ['posted', 'overdue'])
        .gt('balance_cents', 0)
        .is('deleted_at', null)
        .order('due_date', { ascending: true })
        .order('id')
        .range(from, to))),
    ]);
    // A newer load started, or this customer was left, while this one loaded.
    if (seq !== loadSeq.current) return;

    if (bucketsRes.error) toast('error', 'Failed to load prepay credits');
    if (invoicesRes.error) toast('error', 'Failed to load invoices');
    // A failed read clears BOTH lists: applying credits against half a picture is unsafe.
    const failed = Boolean(bucketsRes.error || invoicesRes.error || !bucketsRes.data || !invoicesRes.data);
    const loaded = failed ? [] : ((invoicesRes.data ?? []) as UnpaidInvoice[]);
    const offers = await readEarlyPayOffers(loaded);
    if (seq !== loadSeq.current) return;
    setEarlyPayOffers(offers);
    setBuckets(failed ? [] : (bucketsRes.data ?? []));
    setInvoices(loaded);
    setLoadFailed(failed);
    setLoading(false);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCustomerId]);

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    void fetchData();
    // A load still running for a view that was left must not speak up later.
    return () => { mounted.current = false; loadSeq.current += 1; };
  }, [fetchData]);

  return { buckets, invoices, earlyPayOffers, loading, loadFailed, fetchData, mounted };
}

export default function PrepayWorkspacePanel() {
  const { profile } = useAuth();
  const { toast } = useToast();
  const saveRunning = usePrepaySaveRunning();
  // Moved on when a save this view did not make has settled, so the panels start again from current balances.
  const [visit, setVisit] = useState(0);
  const refreshView = useCallback(() => setVisit((n) => n + 1), []);
  const navigate = useNavigate();
  // The chosen customer lives in the address (?customer=), shared with the other Prepay Credits
  // and A/R tabs, so it carries between tabs and survives a refresh.
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedCustomerId = (searchParams.get(CUSTOMER_PARAM) || '').toLowerCase();
  const setSelectedCustomerId = useCallback((id: string) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (id) next.set(CUSTOMER_PARAM, id);
      else next.delete(CUSTOMER_PARAM);
      return next;
    }, { replace: true });
  }, [setSearchParams]);

  const [customers, setCustomers] = useState<{ id: string; farm_name: string }[]>([]);
  const [customersFailed, setCustomersFailed] = useState(false);
  // Bumped by Try again to read the customer list once more.
  const [customersAttempt, setCustomersAttempt] = useState(0);
  // Fetch every active customer with a prepay balance, page by page: one read
  // stops silently at the server's 1,000-row cap. (A search picker cannot keep
  // the prepay-balance condition, so this stays a complete list.)
  useEffect(() => {
    let cancelled = false;
    void fetchAllRows<{ id: string; farm_name: string }>((from, to) => pageWithList(supabase
      .from('customers')
      .select('id, farm_name', { count: 'exact' })
      .gt('prepay_balance_cents', 0)
      .eq('is_active', true)
      .order('farm_name')
      .order('id')
      .range(from, to)))
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error || !data) {
          Sentry.captureException(error ?? new Error('prepay customer list returned no data'), { tags: { source: 'fetch', page: 'prepay_workspace' } });
          toast('error', 'Failed to load customers with prepay balances');
          setCustomers([]);
          setCustomersFailed(true);
          return;
        }
        setCustomers(data);
        setCustomersFailed(false);
      });
    return () => { cancelled = true; };
  }, [toast, customersAttempt]);

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center gap-3">
        <button aria-label="Back to prepayments" onClick={() => navigate('/prepay?tab=manager')} className="p-2 rounded-lg hover:bg-gray-100 transition-colors">
          <ArrowLeft className="w-5 h-5 text-secondary" />
        </button>
        <div>
          <h2 className="text-xl font-semibold font-heading text-nav-dark">Prepay Workspace</h2>
          <p className="text-sm text-secondary">Manually allocate prepay buckets to invoices</p>
        </div>
      </div>

      {/* Customer Selector */}
      <Card>
        <label htmlFor="prepay-workspace-customer" className="text-sm font-medium text-nav-dark">Customer</label>
        <select
          id="prepay-workspace-customer"
          value={selectedCustomerId}
          onChange={(e) => setSelectedCustomerId(e.target.value)}
          disabled={customersFailed || saveRunning}
          className="mt-1 w-full max-w-md px-3 py-2 text-sm bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
        >
          <option value="">Select a customer with prepay balance...</option>
          {customers.map((c) => (
            <option key={c.id} value={c.id}>{c.farm_name}</option>
          ))}
        </select>
        {customersFailed && (
          <p role="alert" className="mt-2 text-sm text-red-600">
            Customers with prepay balances could not be loaded.{' '}
            <button
              type="button"
              className="underline font-medium"
              onClick={() => { setCustomersFailed(false); setCustomersAttempt((n) => n + 1); }}
            >
              Try again
            </button>
          </p>
        )}
      </Card>

      {/* One view per person and customer: a late reply or list belongs to the view that asked for it. */}
      <CustomerPrepayPanels
        key={JSON.stringify([profile?.id, selectedCustomerId, visit])}
        selectedCustomerId={selectedCustomerId}
        customerName={customers.find((c) => c.id === selectedCustomerId)?.farm_name ?? ''}
        onOpenCustomer={setSelectedCustomerId}
        onSettledElsewhere={refreshView}
      />
    </div>
  );
}

function UnpaidInvoiceList({ invoices, pendingByInvoice }: { invoices: UnpaidInvoice[]; pendingByInvoice: (invoiceId: string) => number }) {
  const today = localToday();
  return (
    <div className="space-y-3">
      <h3 className="text-sm font-semibold text-nav-dark flex items-center gap-2">
        <DollarSign className="w-4 h-4 text-red-600" /> Unpaid Invoices
        <Badge variant="error">{fmt(invoices.reduce((s, i) => s + i.balance_cents, 0))}</Badge>
      </h3>

      {invoices.map((inv) => {
        const pending = pendingByInvoice(inv.id);
        const effectiveBalance = inv.balance_cents - pending;
        const isOverdue = inv.due_date && inv.due_date < today;
        const isCovered = effectiveBalance <= 0;

        return (
          <Card key={inv.id}>
            <div className="flex items-center justify-between">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-nav-dark">{inv.invoice_number}</span>
                  {isCovered ? (
                    <Badge variant="success">Covered</Badge>
                  ) : isOverdue ? (
                    <Badge variant="error">Overdue</Badge>
                  ) : pending > 0 ? (
                    <Badge variant="warning">Partial</Badge>
                  ) : null}
                </div>
                <p className="text-xs text-secondary mt-1">
                  Due: {inv.due_date ? new Date(inv.due_date + 'T00:00:00').toLocaleDateString() : 'N/A'}
                  {' | '}Total: {fmt(inv.total_amount_cents)}
                </p>
              </div>
              <div className="text-right">
                <p className={`text-sm font-semibold ${isCovered ? 'text-crx-green' : 'text-red-600'}`}>
                  {fmt(effectiveBalance)}
                </p>
                {pending > 0 && (
                  <p className="text-xs text-amber-600">-{fmt(pending)} staged</p>
                )}
              </div>
            </div>
          </Card>
        );
      })}

      {invoices.length === 0 && (
        <Card>
          <p className="text-sm text-secondary text-center py-4">No unpaid invoices for this customer.</p>
        </Card>
      )}
    </div>
  );
}

function CustomerPrepayPanels({ selectedCustomerId, customerName, onOpenCustomer, onSettledElsewhere }: {
  selectedCustomerId: string;
  customerName: string;
  onOpenCustomer: (id: string) => void;
  onSettledElsewhere: () => void;
}) {
  const { toast } = useToast();
  const { buckets, invoices, earlyPayOffers, loading, loadFailed, fetchData, mounted } = useCustomerPrepay(selectedCustomerId);
  const [pendingAllocations, setPendingAllocations] = useState<PendingAllocation[]>([]);
  const [applyBucket, setApplyBucket] = useState<PrepayBucket | null>(null);

  /** After a view was left, a reply still settles the save and says so, but changes no panel. */
  const showCurrentBalances = () => {
    if (!mounted.current) return;
    setPendingAllocations([]);
    void fetchData();
  };

  const { batch, saving, checking, saveRunning, blocked, sendBatch } = usePrepayBatchSave({ customerId: selectedCustomerId, onSettled: showCurrentBalances, onSettledElsewhere });

  // Calculate pending amounts per bucket and per invoice
  const pendingByBucket = (bucketId: string) =>
    pendingAllocations.filter((a) => a.prepay_credit_id === bucketId).reduce((s, a) => s + a.amount_cents, 0);

  const pendingByInvoice = (invoiceId: string) =>
    pendingAllocations.filter((a) => a.invoice_id === invoiceId).reduce((s, a) => s + a.amount_cents, 0);

  // One card per check, or per payment the money was left over from.
  const checkGroups = buckets.reduce<Record<string, PrepayBucket[]>>((acc, b) => {
    const key = prepayOriginKey(b);
    if (!acc[key]) acc[key] = [];
    acc[key].push(b);
    return acc;
  }, {});

  const handleOpenApply = (bucket: PrepayBucket) => {
    if (blocked) return;
    setApplyBucket(bucket);
  };

  const handleSave = () => {
    if (!pendingAllocations.length || blocked) return;
    void sendBatch({
      customerId: selectedCustomerId,
      customerName,
      lines: pendingAllocations.map((a) => ({
        prepay_credit_id: a.prepay_credit_id,
        invoice_id: a.invoice_id,
        amount_cents: a.amount_cents,
        invoiceNumber: invoices.find((i) => i.id === a.invoice_id)?.invoice_number ?? 'Invoice',
      })),
      discounts: invoices.flatMap((inv) => {
        const offer = earlyPayOffers[inv.id];
        return offer && pendingByInvoice(inv.id) === inv.balance_cents - offer.offerCents
          ? [{ invoiceId: inv.id, offerCents: offer.offerCents, number: inv.invoice_number }] : [];
      }),
    });
  };

  const handleReset = () => {
    if (blocked) return;
    setPendingAllocations([]);
    toast('info', 'All pending allocations cleared');
  };

  const totalPending = pendingAllocations.reduce((s, a) => s + a.amount_cents, 0);

  return (
    <div className="space-y-4">
      <UnconfirmedPrepayBatch batch={batch} saveRunning={saveRunning} ownSave={saving} checking={checking} onFinish={(request) => { void sendBatch(request); }} onOpenCustomer={onOpenCustomer} />

      {selectedCustomerId && !loading && loadFailed && (
        <Card>
          <LoadFailedState title="This customer's credits and invoices could not be loaded" onRetry={() => { void fetchData(); }} />
        </Card>
      )}

      {selectedCustomerId && !loading && !loadFailed && (
        <>
          {/* Split Panel */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Left: Prepay Buckets */}
            <div className="space-y-3">
              <h3 className="text-sm font-semibold text-nav-dark flex items-center gap-2">
                <DollarSign className="w-4 h-4 text-crx-green" /> Prepay Buckets
                <Badge variant="success">{fmt(buckets.reduce((s, b) => s + b.balance_cents, 0))}</Badge>
              </h3>
              {buckets.some((b) => b.bucket_label) && (
                <p className="text-xs text-secondary">
                  Labels such as {buckets.find((b) => b.bucket_label)?.bucket_label} are notes about what the money is for. They do not limit which invoice it can pay.
                </p>
              )}

              {Object.entries(checkGroups).map(([groupKey, group]) => {
                const groupTotal = group.reduce((s, b) => s + b.balance_cents, 0);
                const groupPending = group.reduce((s, b) => s + pendingByBucket(b.id), 0);
                const fullyApplied = groupTotal - groupPending <= 0;

                return (
                  <Card key={groupKey}>
                    <div className="flex items-center justify-between mb-3">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-nav-dark">
                          {prepayOriginLabel(group[0])}
                        </span>
                        {fullyApplied ? (
                          <Badge variant="success"><CheckCircle2 className="w-3 h-3 mr-1" />Fully Allocated</Badge>
                        ) : (
                          <Badge variant="default">{fmt(groupTotal - groupPending)} remaining</Badge>
                        )}
                      </div>
                    </div>
                    <div className="space-y-2">
                      {group.map((bucket) => {
                        const remaining = bucket.balance_cents - pendingByBucket(bucket.id);
                        return (
                          <div key={bucket.id} className="flex items-center justify-between p-3 bg-gray-50 rounded-lg">
                            <div>
                              <div className="flex items-center gap-2">
                                <Badge variant="info">{bucket.bucket_label || 'General'}</Badge>
                                <span className="text-sm font-medium text-nav-dark">{fmt(remaining)}</span>
                                {pendingByBucket(bucket.id) > 0 && (
                                  <span className="text-xs text-amber-600">(-{fmt(pendingByBucket(bucket.id))} staged)</span>
                                )}
                              </div>
                              <p className="text-xs text-secondary mt-1">Original: {fmt(bucket.original_amount_cents)}</p>
                            </div>
                            {remaining > 0 && (
                              <Button
                                size="sm"
                                variant="secondary"
                                icon={<ArrowRight className="w-3 h-3" />}
                                onClick={() => handleOpenApply(bucket)}
                                disabled={blocked}
                                showChevron={false}
                              >
                                Apply
                              </Button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </Card>
                );
              })}

              {buckets.length === 0 && (
                <Card>
                  <p className="text-sm text-secondary text-center py-4">No prepay buckets with balance for this customer.</p>
                </Card>
              )}
            </div>

            <UnpaidInvoiceList invoices={invoices} pendingByInvoice={pendingByInvoice} />
          </div>

          {/* Bottom Toolbar */}
          {pendingAllocations.length > 0 && (
            <div className="sticky bottom-0 bg-white border-t border-gray-200 p-4 -mx-4 flex items-center justify-between shadow-lg rounded-t-xl">
              <div className="text-sm text-secondary">
                <strong className="text-nav-dark">{pendingAllocations.length}</strong> allocation(s) staged
                {' '}totaling <strong className="text-crx-green">{fmt(totalPending)}</strong>
              </div>
              <div className="flex gap-2">
                <Button variant="ghost" icon={<RotateCcw className="w-4 h-4" />} onClick={handleReset} disabled={blocked} showChevron={false}>
                  Reset
                </Button>
                <Button icon={<Save className="w-4 h-4" />} onClick={handleSave} loading={saving} disabled={blocked}>
                  Save Allocations
                </Button>
              </div>
            </div>
          )}
        </>
      )}

      {loading && (
        <div className="flex items-center justify-center py-12">
          <div className="w-8 h-8 border-4 border-crx-green border-t-transparent rounded-full animate-spin" />
        </div>
      )}

      {applyBucket && (
        <ApplyPrepayModal
          applyBucket={applyBucket}
          invoices={invoices}
          earlyPayOffers={earlyPayOffers}
          blocked={blocked}
          pendingByBucket={pendingByBucket}
          pendingByInvoice={pendingByInvoice}
          onStage={(lines) => setPendingAllocations((prev) => [...prev, ...lines])}
          onClose={() => setApplyBucket(null)}
        />
      )}
    </div>
  );
}
