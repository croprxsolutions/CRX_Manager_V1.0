import { useEffect, useRef, useState , useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Minus, Plus, AlertTriangle } from 'lucide-react';
import Card from '../components/ui/Card';
import Button from '../components/ui/Button';
import Input from '../components/ui/Input';
import UnsavedChangesModal from '../components/ui/UnsavedChangesModal';
import ConfirmModal from '../components/ui/ConfirmModal';
import { useToast } from '../components/ui/Toast';
import { useAuth } from '../contexts/AuthContext';
import { useUnsavedChanges } from '../hooks/useUnsavedChanges';
import { supabase } from '../lib/db';
import { Sentry } from '../lib/sentry';

import { logActivity } from '../lib/activityLogger';
import { useOverloadedDriverCheck } from '../hooks/useGuardrails';
import { refusalText, useSafeSave, type SafeSaveOutcome } from '../hooks/useSafeSave';
import SafeSaveNotice from '../components/SafeSaveNotice';
import GuardrailBanner from '../components/ui/GuardrailBanner';
import { checkRUPCompliance } from '../lib/rupCompliance';
import { localToday } from '../lib/dateUtils';
import { sumNeedByProduct } from '../lib/inventoryShortage';
import { fetchOpenLoadsByOrderLine, unitsLeft } from '../lib/deliveryLineRemaining';
import { ORDER_COLUMNS, ORDER_ITEM_COLUMNS } from '../lib/costFields';
import OrderSearchPicker, { type OrderSearchResult } from '../components/orders/OrderSearchPicker';
import { orderSearchLabel } from '../lib/recordLabels';
import type { Order, OrderItem, OrderStatus, Customer, CustomerAddress, Profile } from '../types';

interface DeliveryItemDraft {
  order_item_id: string;
  product_id: string;
  product_name: string;
  quantity: number;
  max_quantity: number;
  /** Units of this order line already on other scheduled or in-progress deliveries. */
  on_open_loads: number;
  unit_size: string;
  tote_number: string;
  notes: string | null;
}

function isValidDateParam(value: string | null): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;

  const parsed = new Date(`${value}T00:00:00`);
  return !Number.isNaN(parsed.getTime())
    && parsed.getFullYear() === Number(value.slice(0, 4))
    && parsed.getMonth() + 1 === Number(value.slice(5, 7))
    && parsed.getDate() === Number(value.slice(8, 10));
}

// Orders that can get a new delivery (the order picker's status filter).
const DELIVERABLE_ORDER_STATUSES: readonly OrderStatus[] = ['confirmed', 'partially_fulfilled'];

export default function NewDelivery() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { profile } = useAuth();
  const { toast } = useToast();
  const { warning: driverWarning, check: checkDriverLoad, dismiss: dismissDriverWarning } = useOverloadedDriverCheck();

  const preselectedOrderId = searchParams.get('order') || '';
  const customerIdParam = searchParams.get('customer_id') || '';
  const scheduledDateParam = searchParams.get('date');

  const [selectedOrderId, setSelectedOrderId] = useState(preselectedOrderId);
  const [orderLabel, setOrderLabel] = useState('');
  // The selected order as read by id. Saving uses only this, and only once it matches
  // selectedOrderId, so a failed, stale or ineligible read blocks the save.
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
  const [orderProblem, setOrderProblem] = useState<string | null>(null);
  // Only a failed read can be retried; an ineligible order stays blocked.
  const [orderLoadFailed, setOrderLoadFailed] = useState(false);
  const orderLoadSeqRef = useRef(0);
  const [orderItems, setOrderItems] = useState<OrderItem[]>([]);
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [addresses, setAddresses] = useState<CustomerAddress[]>([]);
  const [drivers, setDrivers] = useState<Profile[]>([]);
  const [deliveryItems, setDeliveryItems] = useState<DeliveryItemDraft[]>([]);

  const [selectedAddressId, setSelectedAddressId] = useState('');
  const [selectedDriverId, setSelectedDriverId] = useState('');
  const [scheduledDate, setScheduledDate] = useState(() => (
    isValidDateParam(scheduledDateParam) ? scheduledDateParam : localToday()
  ));
  const [scheduledTime, setScheduledTime] = useState('');
  const [deliveryNotes, setDeliveryNotes] = useState('');

  // Creates the delivery and its items once, however often the same request is sent (audit #10).
  const deliverySave = useSafeSave('create_delivery_with_items', profile?.id, selectedOrderId || null, {
    idField: 'delivery_id', creates: true,
  });
  const saving = deliverySave.phase === 'saving' || deliverySave.phase === 'checking';
  const earlierSaved = deliverySave.earlier?.state === 'saved';
  // News of an earlier save belongs at the top when the form opens, and by the button once it was pressed here.
  const [triedOrderId, setTriedOrderId] = useState('');
  const triedHere = triedOrderId === selectedOrderId;
  const [askScheduleAnyway, setAskScheduleAnyway] = useState(false);
  const [loadingDetails, setLoadingDetails] = useState(false);
  const [rupWarnings, setRupWarnings] = useState<string[]>([]);
  const [inventoryWarnings, setInventoryWarnings] = useState<string[]>([]);
  const [duplicateWarning, setDuplicateWarning] = useState<string | null>(null);

  // Track dirty state for unsaved changes warning
  // Set only by the user's own edits: loading an order (a ?order= link or a pick) fills the
  // lines and address too, and that is not unsaved work.
  const [isDirty, setIsDirty] = useState(false);
  // Lets the navigate() right after a successful save past the prompt (see useUnsavedChanges).
  const skipUnsavedPromptRef = useRef(false);
  // A save that has not ended is worth a warning too, even on a form filled only by an order link.
  const blocker = useUnsavedChanges(isDirty || deliverySave.phase !== 'idle', skipUnsavedPromptRef);

  // The save lock disables the pressed button; when the save ends on this page, put the keyboard back on it.
  const saveButtonRef = useRef<HTMLButtonElement>(null);
  const wasSavingRef = useRef(false);
  useEffect(() => {
    if (wasSavingRef.current && !saving) saveButtonRef.current?.focus();
    wasSavingRef.current = saving;
  }, [saving]);

  const fetchDrivers = useCallback(async () => {
    // PR-07 follow-up: driver picker only uses d.id + d.full_name + d.role; safe via view.
    const { data, error } = await supabase
      .from('profile_public_view')
      .select('id, full_name, role, is_active')
      .in('role', ['driver', 'admin', 'sales_rep'])
      .eq('is_active', true)
      .order('full_name');
    if (error) {
      toast('error', 'Failed to load drivers: ' + error.message);
      return;
    }
    setDrivers((data || []) as Profile[]);
  }, [toast]);

  const fetchOrderDetails = useCallback(async (orderId: string) => {
    const seq = ++orderLoadSeqRef.current;
    setLoadingDetails(true);
    setSelectedOrder(null);
    setOrderProblem(null);
    setOrderLoadFailed(false);
    setOrderItems([]);
    setCustomer(null);
    setAddresses([]);
    setSelectedAddressId('');
    setDeliveryItems([]);
    const { data: orderRow, error: orderErr } = await supabase
      .from('orders')
      .select(`${ORDER_COLUMNS}, customer:customers(farm_name)`)
      .eq('id', orderId)
      .maybeSingle();
    // A newer pick replaced this one while it loaded.
    if (seq !== orderLoadSeqRef.current) return;

    if (orderErr) {
      toast('error', 'Failed to load order: ' + orderErr.message);
      setOrderProblem('The order could not be loaded.');
      setOrderLoadFailed(true);
      setLoadingDetails(false);
      return;
    }

    if (!orderRow) {
      setOrderProblem('That order was not found.');
      setLoadingDetails(false);
      return;
    }

    const orderData = orderRow as unknown as Order & { customer: { farm_name: string | null } | null };
    setOrderLabel(orderSearchLabel(orderData));
    // The order search's own rule, for an order that arrived by link.
    if (orderData.deleted_at || !DELIVERABLE_ORDER_STATUSES.includes(orderData.status)
      || (customerIdParam && orderData.customer_id !== customerIdParam)) {
      const state = orderData.deleted_at ? 'deleted' : orderData.status.replace('_', ' ');
      setOrderProblem(customerIdParam && orderData.customer_id !== customerIdParam
        ? `Order ${orderData.order_number} belongs to another customer.`
        : `Order ${orderData.order_number} is ${state} and cannot get a new delivery.`);
      setLoadingDetails(false);
      return;
    }

    const [custRes, itemsRes, openLoads] = await Promise.all([
      supabase.from('customers').select('*').eq('id', orderData.customer_id).maybeSingle(),
      supabase.from('order_items').select(ORDER_ITEM_COLUMNS).eq('order_id', orderId).order('section_name'),
      fetchOpenLoadsByOrderLine(orderId),
    ]);
    if (seq !== orderLoadSeqRef.current) return;

    if (custRes.error) {
      Sentry.captureException(custRes.error, { tags: { source: 'fetch', action: 'load_customer' } });
      toast('error', 'Failed to load customer details.');
    }
    if (itemsRes.error) {
      Sentry.captureException(itemsRes.error, { tags: { source: 'fetch', action: 'load_order_items' } });
      toast('error', 'Failed to load order items.');
    }
    // Without its items and customer (RUP and inventory checks) the order cannot be delivered.
    // A lines read that answers with no list is failed too: it would read as "nothing left to deliver".
    if (custRes.error || itemsRes.error || !custRes.data || !itemsRes.data) {
      setOrderProblem(custRes.error || itemsRes.error || !itemsRes.data
        ? 'The order details could not be loaded.'
        : 'The order\'s customer could not be loaded.');
      setOrderLoadFailed(true);
      setLoadingDetails(false);
      return;
    }

    // Without the other loads the form would offer units already on a truck (#4020).
    if (!openLoads) {
      setOrderProblem('The order\'s other deliveries could not be loaded.');
      setOrderLoadFailed(true);
      setLoadingDetails(false);
      return;
    }

    const cust = custRes.data as Customer | null;
    setCustomer(cust);
    const items = (itemsRes.data || []) as OrderItem[];
    setOrderItems(items);

    if (cust) {
      const { data: addrData, error: addrErr } = await supabase
        .from('customer_addresses')
        .select('*')
        .eq('customer_id', cust.id)
        .order('is_default', { ascending: false });
      if (seq !== orderLoadSeqRef.current) return;
      // Without the addresses no default is chosen, and the delivery would be created
      // with no address and nothing saying why (To-Do 10.5).
      if (addrErr || !addrData) {
        Sentry.captureException(addrErr ?? new Error('customer_addresses read returned no list'), { tags: { source: 'fetch', action: 'load_addresses' } });
        toast('error', 'Failed to load the customer\'s addresses.');
        setCustomer(null);
        setOrderItems([]);
        setOrderProblem('The customer\'s delivery addresses could not be loaded.');
        setOrderLoadFailed(true);
        setLoadingDetails(false);
        return;
      }
      const addrs = addrData as CustomerAddress[];
      setAddresses(addrs);
      const defaultAddr = addrs.find((a) => a.is_default);
      if (defaultAddr) setSelectedAddressId(defaultAddr.id);
    }

    const drafts: DeliveryItemDraft[] = items
      .filter((item) => item.quantity_remaining > 0)
      .map((item) => {
        const onOpenLoads = openLoads[item.id] ?? 0;
        const available = unitsLeft(item.quantity_remaining, onOpenLoads);
        return {
          order_item_id: item.id,
          product_id: item.product_id,
          product_name: item.product_name,
          quantity: available,
          max_quantity: available,
          on_open_loads: onOpenLoads,
          unit_size: item.unit_size || '',
          tote_number: '',
          notes: item.notes || null,
        };
      });
    setDeliveryItems(drafts);
    // Items and customer failures were reported above; the order itself is good to deliver.
    setSelectedOrder(orderData);
    setLoadingDetails(false);
  }, [customerIdParam, toast]);

  useEffect(() => {
    fetchDrivers();
  }, [fetchDrivers]);

  useEffect(() => {
    if (selectedOrderId) {
      fetchOrderDetails(selectedOrderId);
    } else {
      orderLoadSeqRef.current += 1;
      setSelectedOrder(null);
      setOrderProblem(null);
      setOrderLoadFailed(false);
      setLoadingDetails(false);
      setOrderItems([]);
      setCustomer(null);
      setAddresses([]);
      setDeliveryItems([]);
    }
  }, [selectedOrderId, fetchOrderDetails]);

  // RUP compliance check
  useEffect(() => {
    if (!customer || !deliveryItems.length) { setRupWarnings([]); return; }
    const productIds = deliveryItems.map((i) => i.product_id).filter(Boolean);
    if (!productIds.length) { setRupWarnings([]); return; }
    let cancelled = false;
    checkRUPCompliance(customer.id, productIds).then((res) => {
      if (!cancelled) {
        setRupWarnings(res.warnings);
        if (res.warnings.length > 0 && !res.checkFailed && profile?.id) {
          logActivity({ event: 'rup_compliance_warning', description: `RUP products (${res.rupProductNames.join(', ')}) on delivery for customer without valid license`, performedBy: profile.id, entityType: 'customer', entityId: customer.id, customerId: customer.id });
        }
      }
    });
    return () => { cancelled = true; };
  }, [customer, deliveryItems, profile?.id]);

  // Guardrail: check if driver is overloaded when driver or date changes.
  // `drivers` MUST stay in the deps array — if it's dropped, the guardrail
  // can run with `driverName: undefined` when the drivers list hasn't resolved
  // yet. See NewDelivery.driver-guardrail.test.tsx and the 2026-04-10 audit.
  useEffect(() => {
    if (selectedDriverId && scheduledDate) {
      const driver = drivers.find(d => d.id === selectedDriverId);
      checkDriverLoad({ driverId: selectedDriverId, scheduledDate, driverName: driver?.full_name });
    }
  }, [selectedDriverId, scheduledDate, drivers, checkDriverLoad]);

  // Inventory availability check — warn (don't block) if stock is low
  useEffect(() => {
    if (!deliveryItems.length) { setInventoryWarnings([]); return; }
    const productIds = [...new Set(deliveryItems.map((i) => i.product_id).filter(Boolean))];
    if (!productIds.length) { setInventoryWarnings([]); return; }
    let cancelled = false;

    (async () => {
      const { data: invData, error: invErr } = await supabase
        .from('inventory')
        .select('product_id, location, quantity_available, quantity_prebooked')
        .in('product_id', productIds);

      if (cancelled || invErr) return;

      // Group by product, then by location, so warnings can show where stock physically sits.
      // This is informational only — the operator decides if stock at another warehouse is usable.
      const invMap: Record<string, Record<string, { available: number; prebooked: number }>> = {};
      for (const row of (invData || []) as Array<{ product_id: string; location: string | null; quantity_available: number; quantity_prebooked: number }>) {
        const pid = row.product_id;
        const loc = row.location || 'Unknown';
        if (!invMap[pid]) invMap[pid] = {};
        if (!invMap[pid][loc]) invMap[pid][loc] = { available: 0, prebooked: 0 };
        invMap[pid][loc].available += Number(row.quantity_available);
        invMap[pid][loc].prebooked += Number(row.quantity_prebooked);
      }

      // Sum the need per PRODUCT before comparing — a tier-split booking puts
      // the same product on several lines. See src/lib/inventoryShortage.ts.
      const warnings: string[] = [];
      for (const need of sumNeedByProduct(
        deliveryItems.map((item) => ({
          productId: item.product_id,
          label: item.product_name,
          quantity: item.quantity,
        }))
      )) {
        const byLocation = invMap[need.productId] || {};
        const locations = Object.entries(byLocation);
        const totalNet = locations.reduce((sum, [, v]) => sum + (v.available - v.prebooked), 0);
        if (totalNet < need.quantity) {
          const breakdown = locations.length
            ? locations.map(([loc, v]) => `${loc}: ${v.available - v.prebooked}`).join(', ')
            : 'no inventory records';
          warnings.push(
            `${need.label}: need ${need.quantity}, only ${totalNet} net available (${breakdown})`
          );
        }
      }
      if (!cancelled) setInventoryWarnings(warnings);
    })();

    return () => { cancelled = true; };
  }, [deliveryItems]);

  const updateItemQty = (orderItemId: string, qty: number) => {
    setIsDirty(true);
    setDeliveryItems((prev) =>
      prev.map((item) =>
        item.order_item_id === orderItemId
          ? { ...item, quantity: Math.max(0, Math.min(qty, item.max_quantity)) }
          : item
      )
    );
  };

  const updateItemTote = (orderItemId: string, tote: string) => {
    setIsDirty(true);
    setDeliveryItems((prev) =>
      prev.map((item) =>
        item.order_item_id === orderItemId ? { ...item, tote_number: tote } : item
      )
    );
  };

  const removeItem = (orderItemId: string) => {
    setIsDirty(true);
    setDeliveryItems((prev) => prev.filter((item) => item.order_item_id !== orderItemId));
  };

  const handleSave = async (confirmed = false) => {
    if (deliverySave.phase === 'unknown') {
      finishSave(await deliverySave.retry());
      return;
    }
    if (!selectedOrderId) {
      toast('error', 'Please select an order');
      return;
    }
    const activeItems = deliveryItems.filter((item) => item.quantity > 0);
    if (activeItems.length === 0) {
      toast('error', 'Add at least one item with quantity > 0');
      return;
    }
    if (!scheduledDate) {
      toast('error', 'Please set a delivery date');
      return;
    }

    // Warn if scheduled date is in the past
    const today = localToday();
    if (!confirmed && scheduledDate < today) {
      toast('warning', 'Scheduled date is in the past — delivery will be created anyway');
    }

    // Guard: Ensure profile is loaded
    if (!profile) {
      toast('error', 'Please wait for profile to load');
      return;
    }

    // The hook locks the form before this check (#2925): on a slow connection an edit typed during it
    // would otherwise be shown on screen but not saved, and a second click would check twice.
    await submitDelivery(confirmed, noOtherDeliveries);
  };

  /** False stops the save: the check failed, or the person must first confirm another delivery for this order. */
  const noOtherDeliveries = async (): Promise<boolean> => {
    // Check for duplicate deliveries on same order
    let existingDels: { delivery_number: string; status: string }[] | null = null;
    try {
      const { data, error: dupCheckErr } = await supabase
        .from('deliveries')
        .select('delivery_number, status')
        .eq('order_id', selectedOrderId)
        .in('status', ['scheduled', 'in_progress'])
        // The form is locked while this runs: a stalled read must fail and unlock it, not hang.
        .abortSignal(AbortSignal.timeout(15_000));
      if (dupCheckErr) throw dupCheckErr;
      // A missing result is not "no duplicates": only an array (even empty) clears the check.
      if (!Array.isArray(data)) throw new Error('Duplicate check returned no result');
      existingDels = data;
    } catch {
      toast('error', 'Failed to check for existing deliveries');
      return false;
    }

    if (existingDels && existingDels.length > 0) {
      const delList = existingDels.map(d => `${d.delivery_number} (${d.status.replace('_', ' ')})`).join(', ');
      setDuplicateWarning(
        `This order already has ${existingDels.length} active delivery(ies): ${delList}. Create another delivery for this order?`
      );
      return false;
    }
    return true;
  };

  const submitDelivery = async (confirmed: boolean, before?: () => Promise<boolean>) => {
    if (!profile) return;
    const activeItems = deliveryItems.filter((item) => item.quantity > 0);

    const order = selectedOrder?.id === selectedOrderId ? selectedOrder : null;
    if (!order) {
      toast('error', orderProblem ?? 'The order is still loading. Try again in a moment.');
      return;
    }

    // Audit #10: atomic create — delivery + items in one transaction. If items
    // fail, the delivery is rolled back too (no orphaned delivery rows).
    const args = {
      p_order_id: selectedOrderId,
      p_customer_id: order.customer_id,
      p_scheduled_date: scheduledDate,
      p_items: activeItems.map((item) => ({
        order_item_id: item.order_item_id,
        product_id: item.product_id,
        quantity: item.quantity,
        unit_size: item.unit_size || null,
        tote_number: item.tote_number || null,
        notes: item.notes || null,
      })),
      p_delivery_address_id: selectedAddressId || undefined,
      p_assigned_driver: selectedDriverId || undefined,
      p_scheduled_time: scheduledTime || undefined,
      p_delivery_notes: deliveryNotes || undefined,
    };
    setTriedOrderId(selectedOrderId);
    finishSave(await deliverySave.run({
      content: args,
      confirmed,
      before,
      send: (key, signal) => supabase.rpc('create_delivery_with_items', { ...args, p_idempotency_key: key }).abortSignal(signal),
    }));
  };

  const finishSave = (outcome: SafeSaveOutcome) => {
    if (outcome.status === 'ask_first') setAskScheduleAnyway(true);
    if (outcome.status === 'refused' || outcome.status === 'refused_after_leaving') {
      const late = outcome.status === 'refused_after_leaving';
      toast('error', refusalText(outcome, late ? `delivery for order ${selectedOrder?.order_number ?? ''}`.trim() : 'delivery'), { sticky: late });
      Sentry.captureException(outcome.error, { extra: { context: 'create_delivery_with_items' } });
    }
    if (outcome.status !== 'saved' && outcome.status !== 'saved_after_leaving') return;
    // The lookup confirms a save without its number; the delivery's own page shows it.
    const name = typeof outcome.data?.delivery_number === 'string' ? `Delivery ${outcome.data.delivery_number}` : 'Delivery';
    if (profile && outcome.firstNews) {
      logActivity({ event: 'delivery_created', description: `${name} created for order ${selectedOrder?.order_number ?? ''}`.trim(), performedBy: profile.id, entityType: 'delivery', entityId: outcome.recordId, customerId: selectedOrder?.customer_id });
    }
    if (outcome.status !== 'saved') return;
    setIsDirty(false);
    toast('success', `${name} scheduled`);
    skipUnsavedPromptRef.current = true;
    navigate(`/deliveries/${outcome.recordId}`);
  };

  const noticeText = {
    thing: 'delivery',
    whereToCheck: "this order's deliveries",
    earlierSaved: (deliveryId: string) => (
      <>
        The last delivery you scheduled for this order went through.
        <button type="button" onClick={() => navigate(`/deliveries/${deliveryId}`)} className="ml-2 font-medium underline hover:text-green-900">
          Open it
        </button>
      </>
    ),
  };

  return (
    <div className="space-y-4">
      <button
        onClick={() => navigate('/deliveries')}
        className="flex items-center gap-2 text-sm text-secondary hover:text-nav-dark transition-colors"
      >
        <ArrowLeft className="w-4 h-4" />
        Back to Deliveries
      </button>

      <SafeSaveNotice {...noticeText} phase="idle" earlier={triedHere ? null : deliverySave.earlier} />

      {/* Locked while a new record saves: an edit typed then would be neither saved nor warned about. */}
      <fieldset disabled={deliverySave.phase !== 'idle'} className="min-w-0 space-y-4">
      <Card>
        <h2 className="text-xl font-semibold font-heading text-nav-dark mb-6">
          Schedule Delivery
        </h2>

        <div className="space-y-6">
          <div>
            <label className="block text-sm font-medium text-secondary mb-1">Order</label>
            <OrderSearchPicker<OrderSearchResult>
              value={selectedOrderId}
              selectedLabel={orderLabel}
              onSelect={(order) => {
                if ((order?.id ?? '') !== selectedOrderId) setIsDirty(true);
                setSelectedOrderId(order?.id ?? '');
                setOrderLabel(order ? orderSearchLabel(order) : '');
              }}
              statuses={DELIVERABLE_ORDER_STATUSES}
              customerId={customerIdParam || null}
              ariaLabel="Order"
            />
            {orderProblem && (
              <p role="alert" className="mt-1 text-sm text-red-600">
                {orderProblem}
                {orderLoadFailed && (
                  <button
                    type="button"
                    onClick={() => fetchOrderDetails(selectedOrderId)}
                    className="ml-2 font-medium text-red-700 underline hover:text-red-800"
                  >
                    Retry
                  </button>
                )}
              </p>
            )}
          </div>

          {customer && (
            <div className="bg-gray-50 rounded-lg p-4">
              <p className="text-sm font-medium text-nav-dark">{customer.farm_name}</p>
              {customer.contact_name && (
                <p className="text-sm text-secondary">{customer.contact_name}</p>
              )}
              {customer.phone && (
                <p className="text-sm text-secondary">{customer.phone}</p>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-secondary mb-1">Delivery Address</label>
              <select
                value={selectedAddressId}
                onChange={(e) => { setIsDirty(true); setSelectedAddressId(e.target.value); }}
                className="w-full px-3 py-2 text-sm text-nav-dark bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
              >
                <option value="">Use farm address (shipping, else billing)</option>
                {addresses.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label} - {[a.address_line, a.city, a.state].filter(Boolean).join(', ')}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-secondary mb-1">Assigned Driver</label>
              <select
                value={selectedDriverId}
                onChange={(e) => { setIsDirty(true); setSelectedDriverId(e.target.value); }}
                className="w-full px-3 py-2 text-sm text-nav-dark bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
              >
                <option value="">Unassigned</option>
                {drivers.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.full_name} ({d.role})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input
              label="Scheduled Date"
              type="date"
              value={scheduledDate}
              onChange={(e) => { setIsDirty(true); setScheduledDate(e.target.value); }}
            />
            <Input
              label="Scheduled Time (optional)"
              type="time"
              value={scheduledTime}
              onChange={(e) => { setIsDirty(true); setScheduledTime(e.target.value); }}
            />
          </div>

          <GuardrailBanner warning={driverWarning} onDismiss={dismissDriverWarning} />

          <Input
            label="Delivery Notes (optional)"
            value={deliveryNotes}
            onChange={(e) => { setIsDirty(true); setDeliveryNotes(e.target.value); }}
            placeholder="Special instructions, gate codes, etc."
          />
        </div>
      </Card>

      {rupWarnings.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-lg p-3">
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <div className="text-sm text-amber-800">
              {rupWarnings.map((w, i) => <p key={i}>{w}</p>)}
            </div>
          </div>
        </div>
      )}

      {inventoryWarnings.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-lg p-3">
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-semibold text-amber-800">Low Inventory Warning</p>
              <div className="text-sm text-amber-700 mt-1">
                {inventoryWarnings.map((w, i) => <p key={i}>{w}</p>)}
              </div>
              <p className="text-xs text-amber-600 mt-1">Delivery can still be scheduled — verify physical stock.</p>
            </div>
          </div>
        </div>
      )}

      {selectedOrderId && (
        <Card>
          <h3 className="text-lg font-semibold font-heading text-nav-dark mb-4">
            Delivery Items
          </h3>
          {loadingDetails ? (
            <div className="space-y-3">
              {Array.from({ length: 3 }).map((_, i) => (
                <div key={i} className="h-16 bg-gray-100 rounded-lg animate-pulse" />
              ))}
            </div>
          ) : deliveryItems.length === 0 ? (
            <p className="text-sm text-secondary py-4 text-center">
              {/* After a failed load the lines are unknown, not missing. */}
              {orderLoadFailed
                ? 'The order\'s items are not shown because the order did not finish loading.'
                : orderItems.length === 0
                  ? 'No items found on this order'
                  : 'All items have been fully delivered'}
            </p>
          ) : (
            <div className="space-y-3">
              {deliveryItems.map((item) => (
                <div
                  key={item.order_item_id}
                  className="flex items-center gap-4 p-4 bg-gray-50 rounded-lg"
                >
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-nav-dark truncate">
                      {item.product_name}
                    </p>
                    <p className="text-xs text-secondary">
                      Remaining: {item.max_quantity} {item.unit_size || 'units'}
                      {item.on_open_loads > 0 && ` (${item.on_open_loads} already on other open deliveries)`}
                    </p>
                  </div>
                  <input
                    type="text"
                    placeholder="Tote #"
                    value={item.tote_number}
                    onChange={(e) => updateItemTote(item.order_item_id, e.target.value)}
                    className="w-28 px-2 py-1.5 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
                  />
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => updateItemQty(item.order_item_id, item.quantity - 1)}
                      className="w-8 h-8 rounded-lg border border-gray-200 flex items-center justify-center hover:bg-gray-100 transition-colors"
                    >
                      <Minus className="w-3.5 h-3.5 text-secondary" />
                    </button>
                    <input
                      type="number"
                      value={item.quantity}
                      onChange={(e) => updateItemQty(item.order_item_id, parseFloat(e.target.value) || 0)}
                      className="w-20 text-center px-2 py-1.5 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
                      min="0"
                      max={item.max_quantity}
                    />
                    <button
                      onClick={() => updateItemQty(item.order_item_id, item.quantity + 1)}
                      className="w-8 h-8 rounded-lg border border-gray-200 flex items-center justify-center hover:bg-gray-100 transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5 text-secondary" />
                    </button>
                    <button
                      onClick={() => removeItem(item.order_item_id)}
                      className="ml-2 text-xs text-red-500 hover:text-red-700 transition-colors"
                    >
                      Remove
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}
      </fieldset>

      <SafeSaveNotice {...noticeText} phase={deliverySave.phase} earlier={triedHere ? deliverySave.earlier : null} />

      <div className="flex justify-end gap-3">
        <Button variant="secondary" onClick={() => navigate('/deliveries')}>
          Cancel
        </Button>
        <Button ref={saveButtonRef} onClick={() => handleSave()} disabled={saving || !selectedOrderId || (deliverySave.phase !== 'unknown' && selectedOrder?.id !== selectedOrderId)}>
          {saving ? 'Scheduling...' : deliverySave.phase === 'unknown' ? 'Try again' : 'Schedule Delivery'}
        </Button>
      </div>

      <ConfirmModal
        open={!!duplicateWarning}
        onClose={() => { setDuplicateWarning(null); saveButtonRef.current?.focus(); }}
        onConfirm={() => {
          setDuplicateWarning(null);
          submitDelivery(true);
        }}
        title="Duplicate Delivery Warning"
        message={duplicateWarning || ''}
        confirmLabel="Create Delivery"
        variant="warning"
      />

      <ConfirmModal
        open={askScheduleAnyway}
        onClose={() => { setAskScheduleAnyway(false); saveButtonRef.current?.focus(); }}
        onConfirm={() => { setAskScheduleAnyway(false); handleSave(true); }}
        title={earlierSaved ? 'Your last delivery went through' : 'Your last delivery may have gone through'}
        message={`${earlierSaved ? 'The last delivery you scheduled for this order went through' : 'We could not confirm the last delivery you scheduled for this order'}, and this one is different. Scheduling now adds this as another delivery.`}
        confirmLabel="Schedule anyway"
        variant="warning"
      />

      <ConfirmModal
        open={blocker.state === 'blocked' && deliverySave.phase !== 'idle'}
        onClose={() => blocker.reset?.()}
        onConfirm={() => blocker.proceed?.()}
        title="Leave before we know if it saved?"
        message="If you leave now, this delivery may still be saved, or it may not. Check the delivery list before you schedule it again."
        confirmLabel="Leave"
        cancelLabel="Stay here"
        variant="warning"
      />
      <UnsavedChangesModal
        open={blocker.state === 'blocked' && deliverySave.phase === 'idle'}
        onStay={() => blocker.reset?.()}
        onLeave={() => blocker.proceed?.()}
      />
    </div>
  );
}
