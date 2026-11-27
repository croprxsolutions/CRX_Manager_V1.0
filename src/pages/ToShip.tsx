/**
 * ToShip — Operations Command Center (Build A: read-only To-Ship core).
 *
 * Answers "how much more product do I owe customers, and to whom" on ONE screen
 * instead of opening every order. Demand comes from open order lines
 * (order_items.quantity_remaining > 0 on confirmed/partially_fulfilled orders);
 * supply and demand come from the same get_load_out_snapshot() transaction.
 *
 * The snapshot migration must be present before the screen can load these tabs.
 */
import { useEffect, useLayoutEffect, useState, useCallback, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Package, Search, AlertTriangle, CheckCircle2, Truck, Users, DollarSign, Inbox } from 'lucide-react';
import Card from '../components/ui/Card';
import Badge from '../components/ui/Badge';
import { LoadFailedState } from '../components/ui/EmptyState';
import HelpTip from '../components/ui/HelpTip';
import PageHeader from '../components/ui/PageHeader';
import { supabase, assertRpcResult } from '../lib/db';
import { fetchAllRows } from '../lib/pagedRead';
import { QUANTITY_TOLERANCE } from '../lib/inventoryShortage';
import { exactDecimalSum, exactDecimalText } from '../lib/chemCalculator';
import { Sentry } from '../lib/sentry';
import { daysSinceBusinessDate, parseLocalDate } from '../lib/dateUtils';
import type { InventoryPositionRow } from '../types';
import { toSentryError } from '../lib/sentryError';



interface OpenLine {
  id: string;
  order_id: string;
  order_number: string | null;
  order_date: string;
  customer_id: string;
  customer_name: string;
  tier: number;
  product_id: string;
  product_name: string;
  unit_size: string | null;
  price_per_unit: number;
  quantity_remaining: number;
}

interface Supply {
  product_name: string;
  available: number;
  prebooked: number;
  on_order: number;
  net: number;
  reorder: number;
}

type LoadOutPayload = {
  lines: OpenLine[];
  stock: Pick<InventoryPositionRow, 'product_id' | 'product_name' | 'quantity_available' |
    'quantity_prebooked' | 'quantity_on_order' | 'net_position' | 'reorder_point'>[];
};

const emptySnapshot = { lines: [] as OpenLine[], supply: new Map<string, Supply>() };
type DeliveryRow = {
  id: string;
  delivery_number: string | null;
  scheduled_date: string | null;
  status: string;
  assigned_driver: string | null;
  customer: { farm_name: string | null } | { farm_name: string | null }[] | null;
  order: { order_number: string | null } | { order_number: string | null }[] | null;
};

type POItem = { id: string; product_name: string | null; product_id: string; quantity_ordered: number; quantity_received: number; unit_size: string | null };
type PORow = {
  id: string;
  po_number: string | null;
  vendor: string | null;
  status: string;
  expected_delivery_date: string | null;
  items: POItem[] | null;
};

const fmtUnits = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 1 });
const fmtOwed = (n: number) => n > 0 && n < 0.1 ? n.toString() : fmtUnits(n);
const fmtMoney = (n: number) => '$' + Math.round(n).toLocaleString();
const daysAgo = (d: string) => daysSinceBusinessDate(d);
const readFailure = (error: unknown) => ({ data: null, error: toSentryError(error) });

export default function ToShip() {
  const navigate = useNavigate();
  const [{ lines, supply }, setSnapshot] = useState(emptySnapshot);
  const [loading, setLoading] = useState(true);
  const [deliveriesLoading, setDeliveriesLoading] = useState(true);
  const [posLoading, setPosLoading] = useState(true);
  const [view, setView] = useState<'product' | 'customer'>(() => (localStorage.getItem('toship.view') === 'customer' ? 'customer' : 'product'));
  const [search, setSearch] = useState('');
  const [shortOnly, setShortOnly] = useState(() => localStorage.getItem('toship.shortOnly') === '1');
  const [section, setSection] = useState<'to-ship' | 'low-stock' | 'deliveries' | 'inbound'>(() => {
    const s = localStorage.getItem('toship.section');
    return s === 'low-stock' || s === 'deliveries' || s === 'inbound' ? s : 'to-ship';
  });
  const [deliveries, setDeliveries] = useState<DeliveryRow[]>([]);
  const [pos, setPos] = useState<PORow[]>([]);
  // A failed read must not look like an empty section; these stay set until a
  // newer load reads that section successfully.
  const [deliveriesFailed, setDeliveriesFailed] = useState(false);
  const [posFailed, setPosFailed] = useState(false);
  const [snapshotFailed, setSnapshotFailed] = useState(false);
  const retryFocus = useRef<HTMLButtonElement>(null);
  const activeLoad = useRef<AbortController | null>(null);

  // A load is several multi-page reads; an older, slower load must not overwrite
  // a newer one, so only the latest may set state (checked after every await).
  const fetchSeq = useRef(0);
  const deliverySeq = useRef(0);
  const inboundSeq = useRef(0);
  const fetchDeliveries = useCallback(async (signal: AbortSignal) => {
    const seq = ++deliverySeq.current;
    setDeliveriesLoading(true);
    const { data, error } = await fetchAllRows((from, to) => supabase
      .from('deliveries')
      .select('id, delivery_number, scheduled_date, status, assigned_driver, customer:customers(farm_name), order:orders(order_number)', { count: 'exact' })
      .in('status', ['scheduled', 'in_progress'])
      .order('scheduled_date', { ascending: true })
      .order('id')
      .range(from, to)
      .abortSignal(signal)).catch(readFailure);
    if (seq !== deliverySeq.current) return;
    if (error) Sentry.captureException(error, { tags: { source: 'fetch', action: 'to_ship_open_deliveries' } });
    setDeliveriesFailed(Boolean(error));
    setDeliveries((data || []) as unknown as DeliveryRow[]);
    setDeliveriesLoading(false);
  }, []);

  const fetchInbound = useCallback(async (signal: AbortSignal) => {
    const seq = ++inboundSeq.current;
    setPosLoading(true);
    const { data, error } = await fetchAllRows((from, to) => supabase
      .from('purchase_orders')
      .select('id, po_number, vendor, status, expected_delivery_date, items:purchase_order_items(id, product_name, product_id, quantity_ordered, quantity_received, unit_size)', { count: 'exact' })
      .in('status', ['submitted', 'partially_received'])
      .order('expected_delivery_date', { ascending: true, nullsFirst: false })
      .order('id')
      .range(from, to)
      .abortSignal(signal)).catch(readFailure);
    if (seq !== inboundSeq.current) return;
    if (error) Sentry.captureException(error, { tags: { source: 'fetch', action: 'to_ship_inbound_pos' } });
    setPosFailed(Boolean(error));
    setPos((data || []) as unknown as PORow[]);
    setPosLoading(false);
  }, []);

  const fetchSnapshot = useCallback(async (signal: AbortSignal) => {
    const seq = ++fetchSeq.current;
    setLoading(true);
    setSnapshot(emptySnapshot);
    try {
      const { data, error } = await supabase.rpc('get_load_out_snapshot').abortSignal(signal);
      if (seq !== fetchSeq.current) return;
      if (error) throw error;
      const result = assertRpcResult<LoadOutPayload>(data, 'get_load_out_snapshot');
      if (!Array.isArray(result.lines) || !Array.isArray(result.stock) ||
          result.lines.some(line => !line || !line.id || !line.order_id || !line.customer_id || !line.product_id ||
            ![line.id, line.order_id, line.customer_id, line.product_id].every(id => typeof id === 'string') ||
            typeof line.product_name !== 'string' || typeof line.customer_name !== 'string' ||
            !Number.isFinite(line.quantity_remaining) || line.quantity_remaining <= 0 || !Number.isFinite(line.price_per_unit))) {
        throw new Error('Load-Out snapshot returned an invalid list');
      }
      const supply = new Map<string, Supply>();
      for (const row of result.stock) {
        if (!row || typeof row.product_id !== 'string' || typeof row.product_name !== 'string' ||
            ![row.quantity_available, row.quantity_prebooked, row.quantity_on_order, row.net_position, row.reorder_point].every(Number.isFinite)) {
          throw new Error('Load-Out snapshot returned invalid stock');
        }
        const existing = supply.get(row.product_id);
        if (existing) {
          existing.available += row.quantity_available;
          existing.prebooked += row.quantity_prebooked;
          existing.on_order += row.quantity_on_order;
          existing.net += row.net_position;
          existing.reorder += row.reorder_point;
        } else {
          supply.set(row.product_id, {
            product_name: row.product_name,
            available: row.quantity_available,
            prebooked: row.quantity_prebooked,
            on_order: row.quantity_on_order,
            net: row.net_position,
            reorder: row.reorder_point,
          });
        }
      }
      setSnapshot({ lines: result.lines, supply });
      setSnapshotFailed(false);
    } catch (error) {
      if (seq !== fetchSeq.current) return;
      Sentry.captureException(toSentryError(error), { tags: { source: 'fetch', action: 'load_to_ship_snapshot' } });
      setSnapshotFailed(true);
    }
    setLoading(false);
  }, []);
  useLayoutEffect(() => {
    const controller = new AbortController();
    activeLoad.current = controller;
    const { signal } = controller;
    void fetchSnapshot(signal);
    void fetchDeliveries(signal);
    void fetchInbound(signal);
    return () => {
      fetchSeq.current += 1;
      deliverySeq.current += 1;
      inboundSeq.current += 1;
      controller.abort();
      activeLoad.current = null;
    };
  }, [fetchSnapshot, fetchDeliveries, fetchInbound]);

  const retry = (read: (signal: AbortSignal) => void) => {
    const signal = activeLoad.current?.signal;
    if (!signal) return;
    retryFocus.current?.focus();
    read(signal);
  };
  const retrySnapshot = () => retry(fetchSnapshot);

  // Remember the user's last view + short-only filter across visits.
  useEffect(() => { localStorage.setItem('toship.view', view); }, [view]);
  useEffect(() => { localStorage.setItem('toship.shortOnly', shortOnly ? '1' : '0'); }, [shortOnly]);
  useEffect(() => { localStorage.setItem('toship.section', section); }, [section]);

  // Shortfall classification for a product's owed quantity vs supply.
  const classify = useCallback(
    (productId: string, owed: number) => {
      const s = supply.get(productId);
      if (!s) return { status: 'unknown' as const, freeNow: null, inbound: null, shortBy: 0 };
      const freeNow = s.available - s.prebooked;
      const inbound = s.on_order;
      if (owed - freeNow <= QUANTITY_TOLERANCE) return { status: 'ready' as const, freeNow, inbound, shortBy: 0 };
      const shortBy = owed - (freeNow + inbound);
      if (shortBy <= QUANTITY_TOLERANCE) return { status: 'po' as const, freeNow, inbound, shortBy: 0 };
      return { status: 'short' as const, freeNow, inbound, shortBy };
    },
    [supply]
  );

  // Grouped by product
  const products = useMemo(() => {
    const map = new Map<string, { product_id: string; product_name: string; unit_size: string | null; value: number; lines: OpenLine[] }>();
    for (const l of lines) {
      let g = map.get(l.product_id);
      if (!g) {
        g = { product_id: l.product_id, product_name: l.product_name, unit_size: l.unit_size, value: 0, lines: [] };
        map.set(l.product_id, g);
      }
      g.value += l.quantity_remaining * l.price_per_unit;
      g.lines.push(l);
    }
    return [...map.values()]
      .map((g) => {
        const total = exactDecimalSum(g.lines.map(line => line.quantity_remaining));
        // The snapshot validates each quantity before it reaches this aggregation.
        const owed = total ? Number(exactDecimalText(total)) : NaN;
        return { ...g, owed, ...classify(g.product_id, owed), lines: [...g.lines].sort((a, b) => b.quantity_remaining - a.quantity_remaining) };
      })
      .sort((a, b) => b.value - a.value);
  }, [lines, classify]);

  // Grouped by customer
  const customers = useMemo(() => {
    const map = new Map<string, { customer_id: string; customer_name: string; tier: number; value: number; lines: OpenLine[] }>();
    for (const l of lines) {
      let g = map.get(l.customer_id);
      if (!g) {
        g = { customer_id: l.customer_id, customer_name: l.customer_name, tier: l.tier, value: 0, lines: [] };
        map.set(l.customer_id, g);
      }
      g.value += l.quantity_remaining * l.price_per_unit;
      g.lines.push(l);
    }
    return [...map.values()]
      .map((g) => ({ ...g, lines: [...g.lines].sort((a, b) => b.quantity_remaining * b.price_per_unit - a.quantity_remaining * a.price_per_unit) }))
      .sort((a, b) => b.value - a.value);
  }, [lines]);

  // Stat strip
  const stats = useMemo(() => {
    const totalValue = lines.reduce((s, l) => s + l.quantity_remaining * l.price_per_unit, 0);
    const openOrders = new Set(lines.map((l) => l.order_id)).size;
    const productsOwed = new Set(lines.map((l) => l.product_id)).size;
    const shortProducts = products.filter((p) => p.status === 'short').length;
    const unknownProducts = products.filter((p) => p.status === 'unknown').length;
    return { totalValue, openOrders, productsOwed, shortProducts, unknownProducts };
  }, [lines, products]);

  const q = search.trim().toLowerCase();
  const visibleProducts = products.filter(
    (p) => (!q || p.product_name.toLowerCase().includes(q)) && (!shortOnly || p.status === 'short' || p.status === 'unknown')
  );
  const visibleCustomers = customers.filter((c) => !q || c.customer_name.toLowerCase().includes(q));

  // Low-stock / inventory pressure: products at/below reorder point OR where open
  // demand exceeds free stock. Reuses the inventory position already fetched.
  const lowStock = useMemo(() => {
    const owedByProduct = new Map(products.map(p => [p.product_id, p.owed]));
    const known = [...supply.entries()]
      .map(([product_id, stock]) => ({ product_id, product_name: stock.product_name, stock, owed: owedByProduct.get(product_id) ?? 0 }))
      .filter(({ stock, owed }) => stock.net - stock.reorder <= QUANTITY_TOLERANCE ||
        (owed > 0 && owed - stock.net > QUANTITY_TOLERANCE))
      .sort((a, b) => (a.stock.net - Math.max(a.stock.reorder, a.owed)) - (b.stock.net - Math.max(b.stock.reorder, b.owed)));
    const unknown = products.filter(p => p.status === 'unknown')
      .map(({ product_id, product_name, owed }) => ({ product_id, product_name, owed, stock: null }));
    return [...unknown, ...known];
  }, [supply, products]);
  const visibleLowStock = lowStock.filter((p) => !q || p.product_name.toLowerCase().includes(q));

  const visibleDeliveries = deliveries
    .map((d) => {
      const cust = Array.isArray(d.customer) ? d.customer[0] : d.customer;
      const ord = Array.isArray(d.order) ? d.order[0] : d.order;
      return {
        id: d.id,
        delivery_number: d.delivery_number ?? '—',
        scheduled_date: d.scheduled_date ?? '',
        status: d.status,
        unassigned: !d.assigned_driver,
        customer_name: cust?.farm_name ?? 'Unknown',
        order_number: ord?.order_number ?? null,
      };
    })
    .filter((d) => !q || d.customer_name.toLowerCase().includes(q));

  const visiblePOs = pos
    .map((po) => {
      const openItems = (po.items || []).filter((it) => it.quantity_ordered > it.quantity_received);
      return { id: po.id, po_number: po.po_number ?? '—', vendor: po.vendor ?? 'Unknown', expected_delivery_date: po.expected_delivery_date ?? '', openItems };
    })
    .filter((po) => po.openItems.length > 0)
    .filter((po) => !q || po.vendor.toLowerCase().includes(q) || po.po_number.toLowerCase().includes(q) || po.openItems.some((it) => (it.product_name || '').toLowerCase().includes(q)));

  const statusBadge = (status: string, shortBy: number) => {
    if (status === 'ready') return <Badge variant="success">Ready to ship</Badge>;
    if (status === 'po') return <Badge variant="warning">Short now · PO inbound</Badge>;
    if (status === 'short') return <Badge variant="error">Short {fmtUnits(shortBy)}</Badge>;
    return <Badge variant="default">Stock unknown</Badge>;
  };

  const tierChip = (tier: number) => (
    <span className="text-[10px] text-secondary border border-gray-200 rounded px-1 ml-1 align-middle">T{tier}</span>
  );

  return (
    <div className="space-y-4">
      <PageHeader
        title="To-Ship"
        subtitle={<>What you still owe customers — search a product to see who's waiting. <HelpTip text="Everything you still owe customers, in one place. Demand comes from open order lines (confirmed / partially fulfilled). Free stock and inbound-PO come from your live inventory position. Read-only." /></>}
      />

      {/* Section switcher */}
      <div className="inline-flex rounded-lg border border-gray-200 overflow-hidden">
        <button
          ref={section === 'to-ship' ? retryFocus : undefined}
          aria-pressed={section === 'to-ship'}
          onClick={() => setSection('to-ship')}
          className={`px-3 py-1.5 text-sm font-medium flex items-center gap-1.5 ${section === 'to-ship' ? 'bg-crx-green text-white' : 'bg-white text-secondary hover:bg-gray-50'}`}
        >
          <Truck className="w-4 h-4" /> To-Ship
        </button>
        <button
          ref={section === 'low-stock' ? retryFocus : undefined}
          aria-pressed={section === 'low-stock'}
          onClick={() => setSection('low-stock')}
          className={`px-3 py-1.5 text-sm font-medium flex items-center gap-1.5 ${section === 'low-stock' ? 'bg-crx-green text-white' : 'bg-white text-secondary hover:bg-gray-50'}`}
        >
          <AlertTriangle className="w-4 h-4" /> Low stock
        </button>
        <button
          ref={section === 'deliveries' ? retryFocus : undefined}
          aria-pressed={section === 'deliveries'}
          onClick={() => setSection('deliveries')}
          className={`px-3 py-1.5 text-sm font-medium flex items-center gap-1.5 ${section === 'deliveries' ? 'bg-crx-green text-white' : 'bg-white text-secondary hover:bg-gray-50'}`}
        >
          <Truck className="w-4 h-4" /> Deliveries
        </button>
        <button
          ref={section === 'inbound' ? retryFocus : undefined}
          aria-pressed={section === 'inbound'}
          onClick={() => setSection('inbound')}
          className={`px-3 py-1.5 text-sm font-medium flex items-center gap-1.5 ${section === 'inbound' ? 'bg-crx-green text-white' : 'bg-white text-secondary hover:bg-gray-50'}`}
        >
          <Inbox className="w-4 h-4" /> Inbound
        </button>
      </div>

      {section === 'to-ship' && (loading ? (
        <div role="status" aria-label="Loading open orders" className="flex items-center justify-center py-20">
          <span className="sr-only">Loading open orders…</span>
          <div aria-hidden="true" className="w-8 h-8 border-4 border-crx-green border-t-transparent rounded-full animate-spin" />
        </div>
      ) : snapshotFailed ? (
        <LoadFailedState title="Open orders and stock could not be checked" onRetry={retrySnapshot} />
      ) : (
        <>
      {/* Stat strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Card>
          <div className="flex items-center gap-2 mb-1 text-secondary text-sm"><DollarSign className="w-4 h-4" /> Dollars to ship</div>
          <p className="text-2xl font-semibold font-heading text-nav-dark">{fmtMoney(stats.totalValue)}</p>
        </Card>
        <Card>
          <div className="flex items-center gap-2 mb-1 text-secondary text-sm"><Truck className="w-4 h-4" /> Open orders</div>
          <p className="text-2xl font-semibold font-heading text-nav-dark">{stats.openOrders}</p>
        </Card>
        <Card>
          <div className="flex items-center gap-2 mb-1 text-secondary text-sm"><Package className="w-4 h-4" /> Products owed</div>
          <p className="text-2xl font-semibold font-heading text-nav-dark">{stats.productsOwed}</p>
        </Card>
        <Card>
          <div className="flex items-center gap-2 mb-1 text-secondary text-sm"><AlertTriangle className="w-4 h-4" /> Confirmed shortages</div>
          <p className="text-2xl font-semibold font-heading text-red-600">{stats.shortProducts}</p>
          {stats.unknownProducts > 0 && <p className="text-sm text-secondary">{stats.unknownProducts} with unknown stock</p>}
        </Card>
      </div>

      {/* Controls */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-lg border border-gray-200 overflow-hidden">
          <button
            onClick={() => setView('product')}
            className={`px-3 py-1.5 text-sm font-medium flex items-center gap-1.5 ${view === 'product' ? 'bg-crx-green text-white' : 'bg-white text-secondary hover:bg-gray-50'}`}
          >
            <Package className="w-4 h-4" /> By product
          </button>
          <button
            onClick={() => setView('customer')}
            className={`px-3 py-1.5 text-sm font-medium flex items-center gap-1.5 ${view === 'customer' ? 'bg-crx-green text-white' : 'bg-white text-secondary hover:bg-gray-50'}`}
          >
            <Users className="w-4 h-4" /> By customer
          </button>
        </div>
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 text-secondary absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={view === 'product' ? 'Search a product…' : 'Search a customer…'}
            aria-label="Search"
            className="w-full pl-9 pr-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
          />
        </div>
        {view === 'product' && (
          <button
            onClick={() => setShortOnly((v) => !v)}
            aria-pressed={shortOnly}
            className={`px-3 py-2 text-sm font-medium rounded-lg border flex items-center gap-1.5 ${shortOnly ? 'bg-red-50 border-red-200 text-red-700' : 'bg-white border-gray-200 text-secondary hover:bg-gray-50'}`}
          >
            <AlertTriangle className="w-4 h-4" /> Short or unknown
          </button>
        )}
      </div>

      {lines.length === 0 ? (
        <Card>
          <div className="text-center py-12">
            <CheckCircle2 className="w-10 h-10 text-crx-green mx-auto mb-3" />
            <p className="font-medium text-nav-dark">Nothing left to ship</p>
            <p className="text-sm text-secondary mt-1">Every confirmed order has been fully delivered.</p>
          </div>
        </Card>
      ) : view === 'product' ? (
        <div className="space-y-3">
          {visibleProducts.map((p) => (
            <Card key={p.product_id}>
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div className="font-medium text-nav-dark">
                  {p.product_name}
                  {p.unit_size && <span className="text-secondary font-normal"> · {p.unit_size}</span>}
                  <span className="ml-2 align-middle">{statusBadge(p.status, p.shortBy)}</span>
                </div>
                <div className="text-sm text-secondary">{fmtMoney(p.value)} to ship</div>
              </div>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-secondary mt-2">
                <span><strong className="text-nav-dark font-medium">{fmtOwed(p.owed)}</strong> owed</span>
                {p.freeNow !== null && <span><strong className="text-nav-dark font-medium">{fmtUnits(p.freeNow)}</strong> free</span>}
                {p.inbound !== null && p.inbound > 0 && <span><strong className="text-amber-600 font-medium">{fmtUnits(p.inbound)}</strong> inbound</span>}
              </div>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs text-secondary border-b border-gray-100">
                      <th className="font-normal py-1.5">Customer</th>
                      <th className="font-normal">Order</th>
                      <th className="font-normal">Waiting</th>
                      <th className="font-normal text-right">Qty</th>
                    </tr>
                  </thead>
                  <tbody>
                    {p.lines.map((l) => {
                      const age = daysAgo(l.order_date);
                      return (
                        <tr key={l.id} className="border-b border-gray-50 last:border-0">
                          <td className="py-1.5">
                            <button onClick={() => navigate(`/customers/${l.customer_id}`)} className="text-crx-green hover:underline font-medium">{l.customer_name}</button>
                            {tierChip(l.tier)}
                          </td>
                          <td>
                            <button onClick={() => navigate(`/orders/${l.order_id}`)} className="text-crx-green hover:underline">{l.order_number ?? '—'}</button>
                          </td>
                          <td className={age >= 14 ? 'text-red-600' : ''}>{age}d</td>
                          <td className="text-right font-medium">{fmtUnits(l.quantity_remaining)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Card>
          ))}
          {visibleProducts.length === 0 && (
            <Card><p className="text-center text-secondary py-8 text-sm">No products match your filters.</p></Card>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {visibleCustomers.map((c) => (
            <Card key={c.customer_id}>
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div className="font-medium text-nav-dark">
                  <button onClick={() => navigate(`/customers/${c.customer_id}`)} className="text-crx-green hover:underline">{c.customer_name}</button>
                  {tierChip(c.tier)}
                </div>
                <div className="text-sm text-secondary">{fmtMoney(c.value)} · {new Set(c.lines.map((l) => l.product_id)).size} products</div>
              </div>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs text-secondary border-b border-gray-100">
                      <th className="font-normal py-1.5">Product</th>
                      <th className="font-normal">Order</th>
                      <th className="font-normal">Waiting</th>
                      <th className="font-normal text-right">Qty</th>
                      <th className="font-normal"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {c.lines.map((l) => {
                      const age = daysAgo(l.order_date);
                      return (
                        <tr key={l.id} className="border-b border-gray-50 last:border-0">
                          <td className="py-1.5">
                            {l.product_name}{l.unit_size && <span className="text-secondary"> · {l.unit_size}</span>}
                            {!supply.has(l.product_id) && <span className="ml-2 align-middle">{statusBadge('unknown', 0)}</span>}
                          </td>
                          <td>
                            <button onClick={() => navigate(`/orders/${l.order_id}`)} className="text-crx-green hover:underline">{l.order_number ?? '—'}</button>
                          </td>
                          <td className={age >= 14 ? 'text-red-600' : ''}>{age}d</td>
                          <td className="text-right font-medium">{fmtUnits(l.quantity_remaining)}</td>
                          <td className="text-right">
                            <button
                              onClick={() => navigate(`/deliveries/new?order=${l.order_id}`)}
                              title="Schedule a delivery for this order (pre-fills the remaining items)"
                              className="text-xs font-medium px-2.5 py-1 rounded-md bg-crx-green text-white hover:bg-crx-green-hover transition-colors"
                            >
                              Schedule
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Card>
          ))}
          {visibleCustomers.length === 0 && (
            <Card><p className="text-center text-secondary py-8 text-sm">No customers match your search.</p></Card>
          )}
        </div>
      )}
        </>
      ))}

      {section === 'low-stock' && (
        loading ? (
          <div role="status" aria-label="Checking low stock" className="flex items-center justify-center py-20">
            <span className="sr-only">Checking low stock…</span>
            <div aria-hidden="true" className="w-8 h-8 border-4 border-crx-green border-t-transparent rounded-full animate-spin" />
          </div>
        ) : snapshotFailed ? (
          <LoadFailedState title="Open orders and stock could not be checked" onRetry={retrySnapshot} />
        ) : (
          <>
            <div className="relative max-w-md">
              <Search className="w-4 h-4 text-secondary absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search a product…"
                aria-label="Search low stock"
                className="w-full pl-9 pr-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
              />
            </div>
            <p className="text-sm text-secondary">Products at or below reorder point, or where open orders exceed free stock.</p>
            <Card padding={false}>
              <div className="overflow-x-auto p-4">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs text-secondary border-b border-gray-100">
                      <th className="font-normal py-1.5">Product</th>
                      <th className="font-normal text-right">Free (net)</th>
                      <th className="font-normal text-right">On order</th>
                      <th className="font-normal text-right">Reorder pt</th>
                      <th className="font-normal text-right">Owed</th>
                      <th className="font-normal text-right">Status</th>
                      <th className="font-normal"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleLowStock.map((p) => (
                      <tr key={p.product_id} className="border-b border-gray-50 last:border-0">
                        <td className="py-2">{p.product_name}</td>
                        <td className={`text-right font-medium ${p.stock && p.stock.net < 0 ? 'text-red-600' : ''}`}>{p.stock ? fmtUnits(p.stock.net) : '—'}</td>
                        <td className="text-right">{p.stock && p.stock.on_order > 0 ? fmtUnits(p.stock.on_order) : '—'}</td>
                        <td className="text-right text-secondary">{p.stock && p.stock.reorder > 0 ? fmtUnits(p.stock.reorder) : '—'}</td>
                        <td className="text-right">{p.owed > 0 ? fmtOwed(p.owed) : '—'}</td>
                        <td className="text-right">{!p.stock
                          ? <Badge variant="default">Unknown</Badge>
                          : p.owed - p.stock.net > QUANTITY_TOLERANCE ? <Badge variant="error">Reorder</Badge> : <Badge variant="warning">Low</Badge>}</td>
                        <td className="text-right">
                          {p.stock && (
                          <button
                            onClick={() => navigate(`/purchase-orders/new?product=${p.product_id}`)}
                            title="Start a purchase order for this product (pre-fills the product)"
                            className="text-xs font-medium px-2.5 py-1 rounded-md bg-crx-green text-white hover:bg-crx-green-hover transition-colors"
                          >
                            Reorder
                          </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {visibleLowStock.length === 0 && (
                  <p className="text-center text-secondary py-8 text-sm">
                    {q
                      ? 'No low-stock products match your search.'
                      : 'No low-stock products. Inventory is keeping up with demand.'}
                  </p>
                )}
              </div>
            </Card>
          </>
        )
      )}

      {section === 'deliveries' && (
        deliveriesLoading ? (
          <div role="status" aria-label="Loading deliveries" className="flex items-center justify-center py-20">
            <span className="sr-only">Loading deliveries…</span>
            <div aria-hidden="true" className="w-8 h-8 border-4 border-crx-green border-t-transparent rounded-full animate-spin" />
          </div>
        ) : deliveriesFailed ? (
          <LoadFailedState title="Open deliveries could not be loaded" onRetry={() => retry(fetchDeliveries)} />
        ) : (
          <>
            <div className="relative max-w-md">
              <Search className="w-4 h-4 text-secondary absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search a customer…"
                aria-label="Search deliveries"
                className="w-full pl-9 pr-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
              />
            </div>
            <p className="text-sm text-secondary">Open deliveries (scheduled or in progress). Overdue and unassigned are flagged.</p>
            <Card padding={false}>
              <div className="overflow-x-auto p-4">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs text-secondary border-b border-gray-100">
                      <th className="font-normal py-1.5">Date</th>
                      <th className="font-normal">Customer</th>
                      <th className="font-normal">Delivery</th>
                      <th className="font-normal">Order</th>
                      <th className="font-normal text-right">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleDeliveries.map((d) => {
                      const overdue = daysAgo(d.scheduled_date) > 0 && d.status === 'scheduled';
                      return (
                        <tr key={d.id} className="border-b border-gray-50 last:border-0">
                          <td className="py-2">
                            {d.scheduled_date ? parseLocalDate(d.scheduled_date).toLocaleDateString() : '—'}
                            {overdue && <span className="ml-2 align-middle"><Badge variant="error">Overdue</Badge></span>}
                          </td>
                          <td>{d.customer_name}{d.unassigned && <span className="text-amber-600 text-xs ml-1">· unassigned</span>}</td>
                          <td><button onClick={() => navigate(`/deliveries/${d.id}`)} className="text-crx-green hover:underline">{d.delivery_number}</button></td>
                          <td className="text-secondary">{d.order_number || '—'}</td>
                          <td className="text-right"><Badge variant={d.status === 'in_progress' ? 'info' : 'default'}>{d.status.replace('_', ' ')}</Badge></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {visibleDeliveries.length === 0 && (
                  <p className="text-center text-secondary py-8 text-sm">No open deliveries.</p>
                )}
              </div>
            </Card>
          </>
        )
      )}

      {section === 'inbound' && (
        posLoading ? (
          <div role="status" aria-label="Loading inbound purchase orders" className="flex items-center justify-center py-20">
            <span className="sr-only">Loading inbound purchase orders…</span>
            <div aria-hidden="true" className="w-8 h-8 border-4 border-crx-green border-t-transparent rounded-full animate-spin" />
          </div>
        ) : posFailed ? (
          <LoadFailedState title="Inbound purchase orders could not be loaded" onRetry={() => retry(fetchInbound)} />
        ) : (
          <>
            <div className="relative max-w-md">
              <Search className="w-4 h-4 text-secondary absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search vendor or product…"
                aria-label="Search inbound"
                className="w-full pl-9 pr-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
              />
            </div>
            <p className="text-sm text-secondary">Open purchase orders — stock on the way, soonest arrival first. Overdue arrivals flagged.</p>
            <div className="space-y-3">
              {visiblePOs.map((po) => {
                const overdue = daysAgo(po.expected_delivery_date) > 0;
                return (
                  <Card key={po.id}>
                    <div className="flex items-start justify-between gap-3 flex-wrap">
                      <div className="font-medium text-nav-dark">
                        {po.vendor} <span className="text-secondary font-normal">· PO {po.po_number}</span>
                      </div>
                      <div className="text-sm text-secondary">
                        {po.expected_delivery_date ? `arrives ${parseLocalDate(po.expected_delivery_date).toLocaleDateString()}` : 'no arrival date'}
                        {overdue && <span className="ml-2 align-middle"><Badge variant="error">Overdue</Badge></span>}
                      </div>
                    </div>
                    <div className="mt-3 overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="text-left text-xs text-secondary border-b border-gray-100">
                            <th className="font-normal py-1.5">Product</th>
                            <th className="font-normal text-right">Ordered</th>
                            <th className="font-normal text-right">Received</th>
                            <th className="font-normal text-right">Remaining</th>
                          </tr>
                        </thead>
                        <tbody>
                          {po.openItems.map((it) => (
                            <tr key={it.id} className="border-b border-gray-50 last:border-0">
                              <td className="py-1.5">{it.product_name || '—'}{it.unit_size && <span className="text-secondary"> · {it.unit_size}</span>}</td>
                              <td className="text-right">{fmtUnits(it.quantity_ordered)}</td>
                              <td className="text-right text-secondary">{fmtUnits(it.quantity_received)}</td>
                              <td className="text-right font-medium text-amber-600">{fmtUnits(it.quantity_ordered - it.quantity_received)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </Card>
                );
              })}
              {visiblePOs.length === 0 && (
                <Card><p className="text-center text-secondary py-8 text-sm">No inbound purchase orders.</p></Card>
              )}
            </div>
          </>
        )
      )}
    </div>
  );
}
