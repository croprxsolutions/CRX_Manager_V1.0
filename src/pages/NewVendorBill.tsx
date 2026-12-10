/**
 * NewVendorBill.tsx — Create a new vendor bill
 *
 * Manual bill entry: vendor, bill #, date, due date, amount, payment terms.
 * Option to link to existing PO (fills in its vendor; the amount is typed from the vendor bill).
 * Uses the create_vendor_bill() RPC. Admin-only.
 */
import { useEffect, useLayoutEffect, useRef, useState, useCallback, useSyncExternalStore } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import Card from '../components/ui/Card';
import Button from '../components/ui/Button';
import Input from '../components/ui/Input';
import ReasonModal from '../components/ui/ReasonModal';
import { useToast } from '../components/ui/Toast';
import { supabase, assertRpcResult, hasRpcCode, RpcErrorCodes } from '../lib/db';
import { sanitizeError } from '../lib/errorSanitizer';
import { Sentry } from '../lib/sentry';
import {
  UNCERTAIN_MUTATION_OTHER_SURFACE_MESSAGE,
  UNCERTAIN_MUTATION_RECONCILIATION_MESSAGE,
  useUncertainMutationIntent,
} from '../hooks/useUncertainMutationIntent';
import { useAuth } from '../contexts/AuthContext';
import { useLoad } from '../hooks/useLoad';
import { useVendorBillPurchaseOrderPrefill, type BillPurchaseOrder } from '../hooks/useVendorBillPurchaseOrderPrefill';
import { localToday, parseLocalDate, formatLocalDate } from '../lib/dateUtils';
import {
  MONEY_PRECISION_MESSAGE,
  isWholeCentDollarInput,
  parseDollarsToCents,
  parseDollarsToCentsSigned,
} from '../lib/parseCents';
import { centsToDollarInput, formatCents as fmt } from '../lib/money';
import { getIdempotencyMismatchResult } from '../lib/idempotency';
import PurchaseOrderSearchPicker from '../components/purchase-orders/PurchaseOrderSearchPicker';
import { purchaseOrderSearchLabel } from '../lib/recordLabels';
import { BILL_LINKABLE_PO_STATUSES } from '../lib/purchaseOrderBilling';
import { fetchAllRows } from '../lib/pagedRead';
import type { Vendor } from '../types';
import ClearExpiredIntentButton from '../components/ClearExpiredIntentButton';

export default function NewVendorBillPage() {
  const [params] = useSearchParams();
  const requestedPo = params.get('purchaseOrder')?.toLowerCase() ?? null;
  const { profile } = useAuth();
  const userId = profile?.id ?? '';
  const saveFlight = useBillSaveFlight(userId);
  return <NewVendorBill key={JSON.stringify([userId, requestedPo, saveFlight.lateResults])} requestedPo={requestedPo} saveFlight={saveFlight} userId={userId} />;
}

function NewVendorBill({ requestedPo, saveFlight, userId }: { requestedPo: string | null; saveFlight: ReturnType<typeof useBillSaveFlight>; userId: string }) {
  const navigate = useNavigate();
  const { profile } = useAuth();
  const { openAfterSave, toast, isReplaced } = useBillSaveFeedback(userId);
  const isAdmin = profile?.role === 'admin';
  const createBillIntent = useUncertainMutationIntent<{
    args: {
      p_vendor_id: string;
      p_purchase_order_id?: string;
      p_bill_number: string;
      p_bill_date: string;
      p_due_date: string;
      p_payment_terms?: string;
      p_subtotal_cents: number;
      p_adjustment_cents: number;
      p_notes?: string;
      p_confirm_po_overage: boolean;
      p_po_overage_reason?: string;
    };
  }>({
    operation: 'create_vendor_bill',
    userId,
    surface: 'new-vendor-bill',
    getIntentIdentity: (intent) => intent.args,
  });
  const [billCleanupFailed, setBillCleanupFailed] = useState(false);
  const [overageMessage, setOverageMessage] = useState<string | null>(null);
  // Separate from overageMessage on purpose. overageMessage OPENS ReasonModal, whose
  // confirm path calls handleSave(true, reason). That path cannot work while a pending
  // intent survives — beginIntent() returns the stale intent verbatim, so
  // p_confirm_po_overage never reaches the server and the operator loops through a
  // reason prompt that is guaranteed to be refused. This one only renders a banner: it
  // states the blocker and offers no confirmation control.
  const [overageBlockedMessage, setOverageBlockedMessage] = useState<string | null>(null);

  // Lookups
  // Label of the linked PO; the PO picker searches the database, so no PO list is loaded.
  const [purchaseOrderLabel, setPurchaseOrderLabel] = useState('');
  // A closed-short PO can never be billed past what arrived, overage reason or not (KI-142).
  const [purchaseOrderClosed, setPurchaseOrderClosed] = useState(false);

  // Form
  const [vendorId, setVendorId] = useState('');
  const [purchaseOrderId, setPurchaseOrderId] = useState('');
  const [billNumber, setBillNumber] = useState('');
  const [billDate, setBillDate] = useState(localToday());
  const [paymentTerms, setPaymentTerms] = useState('');
  const [paymentTermsDays, setPaymentTermsDays] = useState(30);
  const [subtotalDollars, setSubtotalDollars] = useState('');
  const [adjustmentDollars, setAdjustmentDollars] = useState('0');
  const [notes, setNotes] = useState('');

  useEffect(() => {
    const recovered = createBillIntent.unresolvedIntent?.args;
    if (!recovered) return;
    setVendorId(recovered.p_vendor_id);
    setPurchaseOrderId(recovered.p_purchase_order_id || '');
    // Drop the name of any PO linked here before, so the loader below reads the recovered one's.
    setPurchaseOrderLabel('');
    setPurchaseOrderClosed(false);
    setBillNumber(recovered.p_bill_number);
    setBillDate(recovered.p_bill_date);
    setPaymentTerms(recovered.p_payment_terms || '');
    const due = parseLocalDate(recovered.p_due_date).getTime();
    const bill = parseLocalDate(recovered.p_bill_date).getTime();
    setPaymentTermsDays(Math.round((due - bill) / 86_400_000));
    setSubtotalDollars(centsToDollarInput(recovered.p_subtotal_cents));
    setAdjustmentDollars(centsToDollarInput(recovered.p_adjustment_cents));
    setNotes(recovered.p_notes || '');
  }, [createBillIntent.unresolvedIntent]);

  // Keep one key until the server confirms success. If a response is lost,
  // editing the page must not mint a fresh key that could create a second bill;
  // the intent-bound RPC will fail closed on changed input under this key.

  const { vendorLoad, vendors, vendorsReady } = useBillVendors(isAdmin);

  // A bill recovered from an unconfirmed save names its PO by id only; read its label.
  useEffect(() => {
    if (!purchaseOrderId || purchaseOrderLabel) return;
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase
        .from('purchase_orders')
        .select('po_number, vendor, status')
        .eq('id', purchaseOrderId)
        .maybeSingle();
      if (cancelled) return;
      if (error) Sentry.captureException(error, { tags: { source: 'fetch', page: 'new-vendor-bill', action: 'load_linked_po' } });
      setPurchaseOrderLabel(data ? purchaseOrderSearchLabel(data) : 'Linked purchase order (name could not be loaded)');
      setPurchaseOrderClosed(data?.status === 'closed');
    })();
    return () => { cancelled = true; };
  }, [purchaseOrderId, purchaseOrderLabel]);

  const selectVendor = useCallback((vendor?: Vendor) => {
    setVendorId(vendor?.id ?? '');
    setPaymentTerms(vendor?.default_payment_terms ?? '');
    setPaymentTermsDays(vendor?.default_payment_terms_days ?? 30);
  }, []);

  // When PO selected, fill in its vendor. The amount is NOT filled from the PO (KI-143): the admin types the vendor
  // bill's own figure, and the server asks for a reason when it exceeds what was received (plus 5%).
  const selectPurchaseOrder = useCallback((po: BillPurchaseOrder | null) => {
    const matchedVendor = po ? findBillVendor(po, vendors) : undefined;
    if (po && !matchedVendor) {
      setPurchaseOrderId('');
      setPurchaseOrderLabel('');
      setVendorId('');
      toast('warning', `This PO's vendor "${po.vendor}" is not on the vendor list, so it cannot be linked to a bill yet.`);
      return false;
    }
    setPurchaseOrderId(po?.id ?? '');
    setPurchaseOrderLabel(po ? purchaseOrderSearchLabel(po) : '');
    setPurchaseOrderClosed(po?.status === 'closed');
    if (matchedVendor) selectVendor(matchedVendor);
    return true;
  }, [selectVendor, toast, vendors]);

  const prefill = useVendorBillPurchaseOrderPrefill({ requestedPo, vendorsReady,
    intentLocked: createBillIntent.isIntentLocked, selectPurchaseOrder });
  const handlePOSelect = (po: BillPurchaseOrder | null) => {
    const accepted = selectPurchaseOrder(po);
    // Clearing is a choice too: a bill with no PO must not stay blocked by a bad ?purchaseOrder= link (#3256).
    if (accepted) prefill.confirmSelection();
    return accepted;
  };

  const resolveConfirmedBillIntent = async () => {
    try {
      await createBillIntent.resolveIntent();
      setBillCleanupFailed(false);
      return true;
    } catch (resolveError) {
      setBillCleanupFailed(true);
      try {
        Sentry.captureException(resolveError, { tags: { source: 'durable-intent-resolve', page: 'new-vendor-bill', operation: 'create_vendor_bill' } });
      } catch { /* Reporting cannot change the confirmed bill. */ }
      toast('warning', 'The vendor bill was saved once. This form stays locked to the same bill because this browser could not clear its retry record. Retry unchanged; if it remains locked, reload and report it before creating another bill on this device.');
      return false;
    }
  };

  const handleSave = async (confirmPoOverage = false, poOverageReason = '') => {
    if (prefill.blocksSave) return;
    if (createBillIntent.isForeignIntentLocked) {
      toast('error', UNCERTAIN_MUTATION_OTHER_SURFACE_MESSAGE);
      return;
    }
    if (createBillIntent.isRetryExpired) {
      toast('error', UNCERTAIN_MUTATION_RECONCILIATION_MESSAGE);
      return;
    }
    if (!vendorId) { toast('error', 'Select a vendor'); return; }
    if (!billNumber.trim()) { toast('error', 'Enter a bill number'); return; }
    if (!isWholeCentDollarInput(subtotalDollars)) {
      toast('error', 'Enter the subtotal in dollars with no more than two decimal places');
      return;
    }
    if (!isWholeCentDollarInput(adjustmentDollars || '0', { allowNegative: true })) {
      toast('error', 'Enter the adjustment in dollars with no more than two decimal places');
      return;
    }

    const subtotalCents = parseDollarsToCents(subtotalDollars);
    if (subtotalCents === null) { toast('error', `Subtotal: ${MONEY_PRECISION_MESSAGE}`); return; }
    if (subtotalCents <= 0) { toast('error', 'Enter a valid amount'); return; }
    // adjustment_cents intentionally negative-capable — user may enter "-10" to subtract
    const adjustmentCents = parseDollarsToCentsSigned(adjustmentDollars || '0');
    if (adjustmentCents === null) { toast('error', `Adjustment: ${MONEY_PRECISION_MESSAGE}`); return; }
    if (!saveFlight.begin()) return;

    // Clear the blocking banner only once a real attempt is starting, so it survives
    // a validation bounce and disappears when the retry actually reaches the server.
    // Deliberately AFTER the parse/precision refusals above: those are validation
    // bounces too, and clearing the banner there would drop the explanation while
    // the pending request that caused it is still unresolved.
    setOverageBlockedMessage(null);
    try {

      // (codex audit F4, 2026-05-10): mirror the backend's `v_total > 0`
      // guard at the UI so users see a clear inline message instead of an
      // INVALID_AMOUNT exception thrown out of the RPC. After PR-15's
      // parseDollarsToCents fix preserves negatives, an adjustment can flip
      // the sign of the bill total even when the subtotal is positive.
      const totalCents = subtotalCents + adjustmentCents;
      if (totalCents <= 0) {
        toast('error', `Bill total must be positive. Subtotal + adjustment = ${fmt(totalCents)}.`);
        return;
      }

      // Compute due_date from bill_date + paymentTermsDays
      const dueDateObj = parseLocalDate(billDate);
      dueDateObj.setDate(dueDateObj.getDate() + paymentTermsDays);
      const computedDueDate = formatLocalDate(dueDateObj);

      if (!createBillIntent.isIntentLocked) setBillCleanupFailed(false);
      const request = createBillIntent.unresolvedIntent
        ? await createBillIntent.beginIntent(createBillIntent.unresolvedIntent)
        : await createBillIntent.beginIntent({
            args: {
              p_vendor_id: vendorId,
              p_purchase_order_id: purchaseOrderId || undefined,
              p_bill_number: billNumber.trim(),
              p_bill_date: billDate,
              p_due_date: computedDueDate,
              p_payment_terms: paymentTerms || undefined,
              p_subtotal_cents: subtotalCents,
              p_adjustment_cents: adjustmentCents,
              p_notes: notes || undefined,
              p_confirm_po_overage: confirmPoOverage,
              p_po_overage_reason: poOverageReason || undefined,
            },
          });
      const idemKey = createBillIntent.getIdempotencyKey();

      const { data, error } = await supabase.rpc('create_vendor_bill', {
        ...request.args,
        p_idempotency_key: idemKey,
      });

      if (hasRpcCode(error, RpcErrorCodes.PO_CUMULATIVE_BILLING_CONFIRMATION_REQUIRED)) {
        // 22023 is a definitive rejection, so classifyFailure normally DELETES the
        // pending record and the confirmed retry below mints a fresh intent that
        // carries p_confirm_po_overage/p_po_overage_reason. That delete can fail —
        // another tab holding a live claim is one cause, an unreachable durable store
        // is another; the record then
        // survives, beginIntent() returns that stale intent verbatim (it ignores the
        // intent argument whenever a pending record exists), the confirmation fields
        // never reach the server, and the operator re-triggers this same branch
        // forever with no way to tell why. Say so instead of looping in silence.
        //
        // Read the survivor through getUnresolvedIntent(), NOT the unresolvedIntent
        // state field: that field still holds its render-time value inside this
        // handler, so it is null on the first failure and this branch would never
        // run. classifyFailure() also cannot be distinguished by its return value
        // here — it reports 'definitive' both when it deleted the record and when
        // another claimant kept it alive.
        await createBillIntent.classifyFailure(error);
        if (createBillIntent.getUnresolvedIntent()) {
          // Banner, NOT setOverageMessage: opening ReasonModal here would collect a
          // reason that beginIntent() then discards, so every confirmation returns to
          // this same branch. Nothing the operator can type here helps until the
          // pending request clears.
          //
          // Do NOT name a peer tab as the cause. getUnresolvedIntent() proves only that
          // the intent survived; it survives equally when durable storage cannot release
          // the record, and there is then no other tab to go and close. Naming an
          // unverified cause sends the operator on an errand that cannot help.
          setOverageBlockedMessage(
            'A pending request for this bill could not be cleared, so the overage confirmation '
            + 'cannot be attached yet. If this bill is open in another tab, finish or close it; '
            + 'otherwise reload this page and try again.',
          );
          return;
        }
        if (purchaseOrderClosed) {
          // A reason cannot help: the closed-PO guard refuses any bill past the received value.
          toast('error', 'This purchase order was closed short, so its bills cannot total more than what was received. Lower the bill amount, or record the extra without linking this PO.');
          return;
        }
        if (isReplaced()) {
          // No dialog can open on a replaced form, so say that nothing was saved.
          const notSaved = `The earlier vendor bill was not saved (bill ${request.args.p_bill_number}): it needs a purchase order overage reason. Open its purchase order and create the bill again.`;
          toast('warning', notSaved, notSaved);
          return;
        }
        setOverageMessage(
          'The exact server total shows this bill would raise active billing above 105% of what was received on the purchase order (or of the ordered total, if that is lower or nothing has arrived yet). Enter a reason to confirm the overage.',
        );
        return;
      }
      if (error) {
        const receipt = getIdempotencyMismatchResult(error, 'create_vendor_bill');
        if (typeof receipt?.bill_id === 'string') {
          if (!await resolveConfirmedBillIntent()) return;
          openAfterSave(`/accounts-payable/bills/${receipt.bill_id}`, 'warning', 'The earlier vendor bill already completed. Opening it instead of creating a duplicate.');
          return;
        }
        const disposition = await createBillIntent.classifyFailure(error);
        if (disposition === 'resolved') {
          openAfterSave('/accounts-payable/bills', 'warning', 'This vendor bill completed in another tab. Opening the bill list so you can confirm it.');
          return;
        }
        if (disposition === 'definitive') {
          throw error;
        }
        toast('warning', 'The vendor bill may already exist. The exact request is locked; retry it unchanged to reconcile the result.');
        return;
      }
      const createdBillId = assertRpcResult<string>(data, 'create_vendor_bill');
      if (!await resolveConfirmedBillIntent()) return;

      openAfterSave(`/accounts-payable/bills/${createdBillId}`, 'success', 'Vendor bill created');
    } catch (err) {
      toast('error', sanitizeError(err), 'An earlier vendor bill save could not be confirmed. Check Vendor Bills or retry the exact request.');
    } finally {
      saveFlight.end(isReplaced());
    }
  };

  // Display-only preview. A refused (excess-precision) field shows as 0 in the
  // preview; the save path above refuses it by name before anything is sent.
  const totalCents = (parseDollarsToCents(subtotalDollars || '0') ?? 0) + (parseDollarsToCentsSigned(adjustmentDollars || '0') ?? 0);

  // Calculate due date preview
  const dueDate = (() => {
    try {
      const d = parseLocalDate(billDate);
      d.setDate(d.getDate() + paymentTermsDays);
      return d.toLocaleDateString();
    } catch {
      return '-';
    }
  })();

  return (
    <div className="space-y-4 max-w-2xl">
      {/* Header */}
      <div className="flex items-center gap-3">
        <button type="button" aria-label="Back to vendor bills" disabled={createBillIntent.isIntentLocked} onClick={() => navigate('/accounts-payable/bills')} className="text-crx-green hover:text-crx-green/70 disabled:cursor-not-allowed disabled:opacity-50">
          <ArrowLeft className="w-5 h-5" />
        </button>
        <h2 className="text-xl font-semibold font-heading text-nav-dark">New Vendor Bill</h2>
      </div>

      {/* Link to PO (optional) */}
      <Card>
        <h3 className="text-sm font-semibold text-nav-dark mb-3">Link to Purchase Order (Optional)</h3>
        {/* Cost is admin-only (Mason, 2026-10-15); this page is admin-only, so an admin's results carry PO totals. */}
        <PurchaseOrderSearchPicker
          value={purchaseOrderId}
          selectedLabel={purchaseOrderLabel}
          onSelect={handlePOSelect}
          statuses={BILL_LINKABLE_PO_STATUSES}
          isAdmin={isAdmin}
          disabled={createBillIntent.isIntentLocked || !vendorsReady || prefill.status === 'pending'}
          placeholder="No linked PO. Search by PO # or vendor..."
          ariaLabel="Link to Purchase Order"
        />
        <PurchaseOrderPrefillNotice prefill={prefill} vendorLoad={vendorLoad} linkNotApplied={prefill.linkHeld && purchaseOrderId !== requestedPo} onContinueWithoutPo={() => {
          handlePOSelect(null);
          // The button disappears with the warning, so hand keyboard focus to the next field (#3258).
          requestAnimationFrame(() => document.getElementById('new-vendor-bill-vendor')?.focus());
        }} />
        <p className="text-xs text-secondary mt-1">
          Linking a PO fills in its vendor. Enter the amount from the vendor&apos;s bill; billing more than was received or ordered on the PO (plus 5%) needs a reason; before anything arrives, the ordered total is the limit.
        </p>
      </Card>

      {/* Bill Details */}
      <Card>
        <h3 className="text-sm font-semibold text-nav-dark mb-3">Bill Details</h3>
        <div className="space-y-4">
          <div>
            <label htmlFor="new-vendor-bill-vendor" className="text-sm font-medium text-nav-dark">Vendor *</label>
            <select
              id="new-vendor-bill-vendor"
              value={vendorId}
              onChange={(e) => selectVendor(vendors.find(vendor => vendor.id === e.target.value))}
              disabled={createBillIntent.isIntentLocked || prefill.status === 'pending'}
              className="mt-1 w-full px-3 py-2 text-sm bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
            >
              <option value="">Select vendor...</option>
              {vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <Input
              label="Bill Number *"
              value={billNumber}
              onChange={(e) => setBillNumber(e.target.value)}
              placeholder="Vendor's invoice/bill #"
              disabled={createBillIntent.isIntentLocked}
            />
            <Input
              label="Bill Date"
              type="date"
              value={billDate}
              onChange={(e) => setBillDate(e.target.value)}
              disabled={createBillIntent.isIntentLocked}
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="text-sm font-medium text-nav-dark">Payment Terms</label>
              <select
                value={paymentTerms}
                disabled={prefill.locksTerms}
                onChange={(e) => {
                  setPaymentTerms(e.target.value);
                  const daysMap: Record<string, number> = {
                    'Net 15': 15,
                    'Net 30': 30,
                    'Net 45': 45,
                    'Net 60': 60,
                    'Net 90': 90,
                    'Due on Receipt': 0,
                  };
                  if (daysMap[e.target.value] !== undefined) {
                    setPaymentTermsDays(daysMap[e.target.value]);
                  }
                }}
                className="mt-1 w-full px-3 py-2 text-sm bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
              >
                <option value="">Select...</option>
                <option value="Due on Receipt">Due on Receipt</option>
                <option value="Net 15">Net 15</option>
                <option value="Net 30">Net 30</option>
                <option value="Net 45">Net 45</option>
                <option value="Net 60">Net 60</option>
                <option value="Net 90">Net 90</option>
              </select>
            </div>
            <Input
              label="Days Until Due"
              type="number"
              value={String(paymentTermsDays)}
              onChange={(e) => setPaymentTermsDays(Number(e.target.value))}
              disabled={prefill.locksTerms}
            />
          </div>

          <p className="text-xs text-secondary">
            Due date: <span className="font-semibold">{dueDate}</span>
          </p>
        </div>
      </Card>

      {/* Amount */}
      <Card>
        <h3 className="text-sm font-semibold text-nav-dark mb-3">Amount</h3>
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <Input
              label="Subtotal ($) *"
              type="number"
              step="0.01"
              min="0"
              value={subtotalDollars}
              onChange={(e) => setSubtotalDollars(e.target.value)}
              placeholder="0.00"
              disabled={createBillIntent.isIntentLocked}
            />
            <Input
              label="Adjustment ($)"
              type="number"
              step="0.01"
              value={adjustmentDollars}
              onChange={(e) => setAdjustmentDollars(e.target.value)}
              placeholder="0.00 (negative for discount)"
              disabled={createBillIntent.isIntentLocked}
            />
          </div>
          <div className="flex items-center justify-between p-3 bg-gray-50 rounded-lg">
            <span className="text-sm font-medium text-nav-dark">Total Amount</span>
            <span className="text-lg font-semibold font-heading text-nav-dark">{fmt(totalCents)}</span>
          </div>
        </div>
      </Card>

      {/* Notes */}
      <Card>
        <Input
          label="Notes"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Optional notes about this bill"
          disabled={createBillIntent.isIntentLocked}
        />
      </Card>

      {/* Actions */}
      {createBillIntent.isIntentLocked && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          {createBillIntent.isForeignIntentLocked
            ? UNCERTAIN_MUTATION_OTHER_SURFACE_MESSAGE
            : createBillIntent.isRetryExpired
            ? UNCERTAIN_MUTATION_RECONCILIATION_MESSAGE
            : billCleanupFailed
            ? 'This bill was recorded once. Browser cleanup failed; retry this same bill unchanged. If it stays locked after reloading, report it before creating another bill on this device.'
            : 'This saved bill request needs reconciliation before another can be created. Retry this exact bill unchanged.'}
          <ClearExpiredIntentButton intent={createBillIntent} operation="create_vendor_bill" />
        </div>
      )}
      {overageBlockedMessage && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          {overageBlockedMessage}
        </div>
      )}
      <div className="flex justify-end gap-3">
        <Button variant="ghost" disabled={createBillIntent.isIntentLocked} onClick={() => navigate('/accounts-payable/bills')}>
          Cancel
        </Button>
        <Button onClick={() => void handleSave()} loading={saveFlight.saving} disabled={prefill.blocksSave || createBillIntent.isForeignIntentLocked || createBillIntent.isRetryExpired}>
          {createBillIntent.isIntentLocked ? 'Retry Exact Bill' : 'Create Bill'}
        </Button>
      </div>

      <ReasonModal
        open={overageMessage !== null}
        onClose={() => setOverageMessage(null)}
        onConfirm={(reason) => {
          setOverageMessage(null);
          void handleSave(true, reason);
        }}
        title="Confirm PO billing overage"
        message={namePurchaseOrder(purchaseOrderLabel, overageMessage)}
        confirmLabel="Create Bill"
        variant="warning"
        loading={saveFlight.saving}
        placeholder="Why should billing exceed what was received or ordered on this PO?"
        minLength={5}
      />
    </div>
  );
}

const EMPTY_VENDORS: Vendor[] = [];
const activeBillSaves = new Set<string>();
const billSaveListeners = new Set<() => void>();
// Saves that finished after their form was replaced; each one restarts the shown form from the stored record (#3237).
const lateBillResults = new Map<string, number>();

function updateBillSaveActive(userId: string, active: boolean) {
  if (active) activeBillSaves.add(userId);
  else activeBillSaves.delete(userId);
  billSaveListeners.forEach(listener => listener());
}

function subscribeToBillSave(listener: () => void) {
  billSaveListeners.add(listener);
  return () => { billSaveListeners.delete(listener); };
}

function useBillSaveFlight(userId: string) {
  const saving = useSyncExternalStore(subscribeToBillSave, () => activeBillSaves.has(userId));
  const lateResults = useSyncExternalStore(subscribeToBillSave, () => lateBillResults.get(userId) ?? 0);
  return {
    saving,
    lateResults,
    begin: () => {
      if (!userId || activeBillSaves.has(userId)) return false;
      updateBillSaveActive(userId, true);
      return true;
    },
    end: (replaced: boolean) => {
      if (replaced) lateBillResults.set(userId, (lateBillResults.get(userId) ?? 0) + 1);
      updateBillSaveActive(userId, false);
    },
  };
}

function useBillSaveFeedback(userId: string) {
  const navigate = useNavigate();
  const { toast: notify } = useToast();
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const toast = (variant: Parameters<typeof notify>[0], message: string, earlierMessage = `An earlier vendor bill request returned this result. ${message}`) => {
    if (mounted.current) {
      notify(variant, message);
      return;
    }
    if (userId) void supabase.auth.getSession().then(({ data }) => {
      if (data.session?.user.id === userId) notify(variant, earlierMessage);
    }).catch(() => undefined);
  };
  return {
    toast,
    isReplaced: () => !mounted.current,
    openAfterSave: (path: string, variant: 'success' | 'warning', message: string) => {
      const earlier = variant === 'warning'
        ? 'The earlier vendor bill was already recorded. Check Vendor Bills before creating another.'
        : 'The earlier vendor bill was saved. Open it from Vendor Bills.';
      toast(variant, message, earlier);
      if (!mounted.current) {
        return;
      }
      navigate(path);
    },
  };
}

// The overage prompt must say which PO the confirmation will be recorded against (#3236).
function namePurchaseOrder(label: string, message: string | null) {
  if (!message) return '';
  return label ? `Purchase order ${label}. ${message}` : message;
}

function findBillVendor(po: BillPurchaseOrder, vendors: Vendor[]) {
  if (po.vendor_id) return vendors.find(vendor => vendor.id === po.vendor_id);
  // Legacy POs without a vendor ID still compare the printed name using PostgreSQL trim semantics.
  const nameKey = (name: string) => name.replace(/^ +| +$/g, '').toLowerCase();
  return vendors.find(vendor => nameKey(vendor.name) === nameKey(po.vendor));
}

function useBillVendors(isAdmin: boolean) {
  const vendorLoad = useLoad(isAdmin ? 'bill-vendors' : null, async () => {
    const { data, error } = await fetchAllRows((from, to) => supabase
      .from('vendors')
      .select('*', { count: 'exact' })
      .is('deleted_at', null)
      .order('name')
      .order('id')
      .range(from, to));
    if (error) throw error;
    return (data || []) as Vendor[];
  }, { report: { tags: { source: 'fetch', page: 'new-vendor-bill', action: 'load_vendors' } } });
  return { vendorLoad, vendors: vendorLoad.status === 'loaded' ? vendorLoad.data : EMPTY_VENDORS, vendorsReady: vendorLoad.status === 'loaded' };
}

function PurchaseOrderPrefillNotice({ prefill, vendorLoad, linkNotApplied, onContinueWithoutPo }: {
  prefill: ReturnType<typeof useVendorBillPurchaseOrderPrefill>;
  vendorLoad: ReturnType<typeof useLoad<Vendor[]>>;
  linkNotApplied: boolean;
  onContinueWithoutPo: () => void;
}) {
  if (vendorLoad.status === 'failed') return (
    <div role="alert" className="mt-2 flex flex-wrap items-center gap-2 text-sm text-red-700">
      Vendors could not be loaded. <Button size="sm" variant="ghost" onClick={() => void vendorLoad.reload()}>Retry vendors</Button>
    </div>
  );
  if (prefill.status === 'failed') return (
    <div role="alert" className="mt-2 flex flex-wrap items-center gap-2 text-sm text-red-700">
      The purchase order could not be loaded. <Button size="sm" variant="ghost" onClick={() => void prefill.retry()}>Retry purchase order</Button>
    </div>
  );
  if (prefill.status === 'pending') return <p role="status" className="mt-2 text-sm text-secondary">Loading the linked purchase order…</p>;
  if (prefill.status === 'unavailable') return (
    <div role="alert" className="mt-2 flex flex-wrap items-center gap-2 text-sm text-red-700">
      The purchase order could not be linked. Check the link, select an eligible purchase order above, or continue without one.
      <Button size="sm" variant="ghost" onClick={onContinueWithoutPo}>Continue without a purchase order</Button>
    </div>
  );
  if (linkNotApplied) return (
    <p role="status" className="mt-2 text-sm text-amber-900">
      This form holds an earlier bill, so the purchase order from the link you opened was not applied. Finish this bill, then open that link again.
    </p>
  );
  return null;
}
