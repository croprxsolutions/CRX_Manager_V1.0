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
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Package, Search, AlertTriangle, CheckCircle2, Truck, Users, DollarSign, Inbox } from 'lucide-react';
import Card from '../components/ui/Card';
import Badge from '../components/ui/Badge';
import { LoadFailedState } from '../components/ui/EmptyState';
import HelpTip from '../components/ui/HelpTip';
import PageHeader from '../components/ui/PageHeader';
import { supabase, assertRpcResult } from '../lib/db';
import { fetchAllRows } from '../lib/pagedRead';
import { Sentry } from '../lib/sentry';
import { daysSinceBusinessDate, parseLocalDate } from '../lib/dateUtils';
import { toSentryError } from '../lib/sentryError';



interface SnapshotLine {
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
  quantity_remaining: number;
  value_cents: string;
}

type OpenLine = Omit<SnapshotLine, 'value_cents'> & { valueCents: bigint };

interface Position {
  product_id: string;
  product_name: string;
  free_now: number | null;
  inbound: number;
  net: number | null;
  reorder_point: number;
  owed: number;
  status: 'unknown' | 'ready' | 'po' | 'short';
  short_by: number | null;
  low_stock: 'unknown' | 'low' | 'reorder' | 'short' | null;
}

type LoadOutPayload = {
  lines: SnapshotLine[];
  positions: Position[];
};

type BoardSection = 'to-ship' | 'low-stock' | 'deliveries' | 'inbound';
const statusLink = 'inline-flex min-h-11 items-center rounded underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-crx-green sm:min-h-6';

function readSection(value: string | null): BoardSection | null {
  return value === 'to-ship' || value === 'low-stock' || value === 'deliveries' || value === 'inbound' ? value : null;
}

const emptySnapshot = { lines: [] as OpenLine[], positions: new Map<string, Position>() };

const isId = (value: unknown): boolean => typeof value === 'string' && value.length > 0;
const optionalText = (value: unknown): boolean => value === null || typeof value === 'string';

function validSnapshotLine(line: SnapshotLine): boolean {
  return Boolean(line && [line.id, line.order_id, line.customer_id, line.product_id].every(isId) &&
    [line.order_date, line.product_name, line.customer_name].every(value => typeof value === 'string') &&
    optionalText(line.order_number) && optionalText(line.unit_size) && Number.isFinite(line.tier) &&
    Number.isFinite(line.quantity_remaining) && line.quantity_remaining > 0 &&
    typeof line.value_cents === 'string' && /^-?\d+$/.test(line.value_cents));
}

function validPosition(position: Position): boolean {
  if (!position || !isId(position.product_id) || typeof position.product_name !== 'string' ||
      ![position.inbound, position.reorder_point, position.owed].every(Number.isFinite)) return false;
  if (position.status === 'unknown') {
    return position.free_now === null && position.net === null && position.short_by === null &&
      position.low_stock === (position.owed > 0 ? 'unknown' : null);
  }
  return [position.free_now, position.net, position.short_by].every(Number.isFinite) &&
    ['ready', 'po', 'short'].includes(position.status) && [null, 'low', 'reorder', 'short'].includes(position.low_stock);
}

function LowStockBadge({ state }: { state: Exclude<Position['low_stock'], 'unknown'> }) {
  if (state === 'reorder') return <Badge variant="error">Reorder</Badge>;
  if (state === 'short') return <Badge variant="error">Short · retired</Badge>;
  return <Badge variant="warning">Low</Badge>;
}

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
  items: POItem[];
};

async function readInboundOrders(signal: AbortSignal, productId: string) {
  return fetchAllRows((from, to) => {
    const query = supabase.from('purchase_order_items')
      .select('id, product_name, product_id, quantity_ordered, quantity_received, unit_size, purchase_order:purchase_orders!inner(id, po_number, vendor, status, expected_delivery_date)', { count: 'exact' })
      .in('purchase_order.status', ['submitted', 'partially_received']);
    if (productId) query.eq('product_id', productId);
    return query.order('id').range(from, to).abortSignal(signal);
  });
}

function groupInboundOrders(lines: NonNullable<Awaited<ReturnType<typeof readInboundOrders>>['data']>): PORow[] {
  const orders = new Map<string, PORow>();
  for (const { purchase_order, ...item } of lines) {
    if (item.quantity_ordered <= item.quantity_received) continue;
    if (!purchase_order?.id) throw new Error('An inbound line is missing its purchase order');
    const order = orders.get(purchase_order.id) ?? { ...purchase_order, items: [] };
    order.items.push(item);
    orders.set(order.id, order);
  }
  return [...orders.values()].sort((a, b) => (a.expected_delivery_date ?? '\uffff')
    .localeCompare(b.expected_delivery_date ?? '\uffff') || a.id.localeCompare(b.id));
}

function hasConsistentDemand(result: LoadOutPayload, positions: Map<string, Position>): boolean {
  if (positions.size !== result.positions.length) return false;
  const seen = new Set<string>();
  const owedByProduct = new Map<string, { total: number; count: number }>();
  for (const line of result.lines) {
    if (seen.has(line.id) || !positions.has(line.product_id)) return false;
    seen.add(line.id);
    const current = owedByProduct.get(line.product_id) ?? { total: 0, count: 0 };
    owedByProduct.set(line.product_id, { total: current.total + line.quantity_remaining, count: current.count + 1 });
  }
  return result.positions.every(position => {
    const { total, count } = owedByProduct.get(position.product_id) ?? { total: 0, count: 1 };
    // SQL sums exact quantities. The browser adds parsed numbers only to validate that total.
    const tolerance = Number.EPSILON * Math.max(total, position.owed) * count;
    return Number.isFinite(total) && Math.abs(total - position.owed) <= tolerance;
  });
}

const fmtUnits = (n: number) => n.toLocaleString(undefined, { maximumSignificantDigits: 15 });
const descendingCents = (a: bigint, b: bigint) => a > b ? -1 : Number(a < b);

function formatEstimate(cents: bigint): string {
  const absolute = cents < 0n ? -cents : cents;
  return `${cents < 0n ? '−' : ''}$${((absolute + 50n) / 100n).toLocaleString()}`;
}
const daysAgo = (d: string) => daysSinceBusinessDate(d);
const readFailure = (error: unknown) => ({ data: null, error: toSentryError(error) });

export default function ToShip() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const inboundProductId = params.get('inboundProduct') || '';
  const [{ lines, positions }, setSnapshot] = useState(emptySnapshot);
  const [loading, setLoading] = useState(true);
  const [deliveriesLoading, setDeliveriesLoading] = useState(true);
  const [posLoading, setPosLoading] = useState(true);
  const [view, setView] = useState<'product' | 'customer'>(() => (localStorage.getItem('toship.view') === 'customer' ? 'customer' : 'product'));
  const [search, setSearch] = useState('');
  const [shortOnly, setShortOnly] = useState(() => localStorage.getItem('toship.shortOnly') === '1');
  const [initialSection] = useState(() => readSection(localStorage.getItem('toship.section')) || 'to-ship');
  const sectionParam = readSection(params.get('section'));
  const savedSection = sectionParam || initialSection;
  const section = inboundProductId ? 'inbound' : savedSection;
  const focusInboundSearch = useRef(false);
  const setSection = (next: BoardSection) => {
    if (next === section && !inboundProductId) return;
    if (next === 'inbound' && inboundProductId) setSearch('');
    setParams(previous => {
      const updated = new URLSearchParams(previous);
      updated.delete('inboundProduct');
      updated.set('section', next);
      return updated;
    });
  };
  const [deliveries, setDeliveries] = useState<DeliveryRow[]>([]);
  const [{ pos, productId: loadedInboundProduct }, setPos] = useState<{ pos: PORow[]; productId: string | null }>({ pos: [], productId: null });
  // A failed read must not look like an empty section; these stay set until a
  // newer load reads that section successfully.
  const [deliveriesFailed, setDeliveriesFailed] = useState(false);
  const [posFailed, setPosFailed] = useState(false);
  const inboundAbort = useRef<AbortController | null>(null);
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

  const fetchInbound = useCallback(async (productId: string) => {
    const seq = ++inboundSeq.current;
    inboundAbort.current?.abort();
    const controller = new AbortController();
    inboundAbort.current = controller;
    setPosLoading(true);
    const { data, error } = await readInboundOrders(controller.signal, productId)
      .then(({ data, error }) => ({ data: error ? null : groupInboundOrders(data ?? []), error }))
      .catch(readFailure);
    if (seq !== inboundSeq.current) return;
    if (error) Sentry.captureException(error, { tags: { source: 'fetch', action: 'to_ship_inbound_pos' } });
    setPosFailed(Boolean(error));
    setPos({ pos: data ?? [], productId });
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
      if (!Array.isArray(result.lines) || !Array.isArray(result.positions) ||
          !result.lines.every(validSnapshotLine) || !result.positions.every(validPosition)) {
        throw new Error('Load-Out snapshot returned an invalid list');
      }
      const positions = new Map(result.positions.map(position => [position.product_id, position]));
      if (!hasConsistentDemand(result, positions)) {
        throw new Error('Load-Out snapshot returned inconsistent product positions');
      }
      const lines = result.lines.map(({ value_cents, ...line }) => ({ ...line, valueCents: BigInt(value_cents) }));
      setSnapshot({ lines, positions });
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
    return () => {
      fetchSeq.current += 1;
      deliverySeq.current += 1;
      inboundSeq.current += 1;
      controller.abort();
      inboundAbort.current?.abort();
      activeLoad.current = null;
    };
  }, [fetchSnapshot, fetchDeliveries]);

  useLayoutEffect(() => {
    void fetchInbound(inboundProductId);
  }, [fetchInbound, inboundProductId]);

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
  useEffect(() => {
    if (inboundProductId) return;
    localStorage.setItem('toship.section', savedSection);
    if (!sectionParam) setParams(previous => {
      const updated = new URLSearchParams(previous);
      updated.set('section', savedSection);
      return updated;
    }, { replace: true });
  }, [inboundProductId, savedSection, sectionParam, setParams]);

  // Grouped by product
  const products = useMemo(() => {
    const map = new Map<string, { position: Position; unit_size: string | null; valueCents: bigint; lines: OpenLine[] }>();
    for (const l of lines) {
      let g = map.get(l.product_id);
      if (!g) {
        const position = positions.get(l.product_id);
        if (!position) continue;
        g = { position, unit_size: l.unit_size, valueCents: 0n, lines: [] };
        map.set(l.product_id, g);
      }
      g.valueCents += l.valueCents;
      g.lines.push(l);
    }
    return [...map.values()]
      .map(({ position, ...g }) => ({ ...g, ...position,
        orderName: g.lines[0].product_name || position.product_name,
        lines: g.lines.sort((a, b) => b.quantity_remaining - a.quantity_remaining) }))
      .sort((a, b) => descendingCents(a.valueCents, b.valueCents));
  }, [lines, positions]);

  // Grouped by customer
  const customers = useMemo(() => {
    const map = new Map<string, { customer_id: string; customer_name: string; tier: number; valueCents: bigint; lines: OpenLine[] }>();
    for (const l of lines) {
      let g = map.get(l.customer_id);
      if (!g) {
        g = { customer_id: l.customer_id, customer_name: l.customer_name, tier: l.tier, valueCents: 0n, lines: [] };
        map.set(l.customer_id, g);
      }
      g.valueCents += l.valueCents;
      g.lines.push(l);
    }
    return [...map.values()]
      .map((g) => ({ ...g, lines: g.lines.sort((a, b) => descendingCents(a.valueCents, b.valueCents)) }))
      .sort((a, b) => descendingCents(a.valueCents, b.valueCents));
  }, [lines]);

  // Stat strip
  const stats = useMemo(() => {
    const totalValueCents = lines.reduce((s, l) => s + l.valueCents, 0n);
    const openOrders = new Set(lines.map((l) => l.order_id)).size;
    const productsOwed = new Set(lines.map((l) => l.product_id)).size;
    const shortProducts = products.filter((p) => p.status === 'short').length;
    const unknownProducts = products.filter((p) => p.status === 'unknown').length;
    return { totalValueCents, openOrders, productsOwed, shortProducts, unknownProducts };
  }, [lines, products]);

  const q = search.trim().toLowerCase();
  const visibleProducts = products.filter(
    (p) => (!q || p.product_name.toLowerCase().includes(q) || p.lines.some(line => line.product_name.toLowerCase().includes(q))) &&
      (!shortOnly || p.status === 'short' || p.status === 'unknown')
  );
  const visibleCustomers = customers.filter((c) => !q || c.customer_name.toLowerCase().includes(q));

  const lowStock = useMemo(() => [...positions.values()].filter(p => p.low_stock !== null), [positions]);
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
      const openItems = (po.items || []).filter((it) => it.quantity_ordered > it.quantity_received &&
        (!inboundProductId || it.product_id === inboundProductId));
      return { id: po.id, po_number: po.po_number ?? '—', vendor: po.vendor ?? 'Unknown', expected_delivery_date: po.expected_delivery_date ?? '', openItems };
    })
    .filter((po) => po.openItems.length > 0)
    .filter((po) => inboundProductId || !q || po.vendor.toLowerCase().includes(q) || po.po_number.toLowerCase().includes(q) || po.openItems.some((it) => (it.product_name || '').toLowerCase().includes(q)));
  const inboundProductName = positions.get(inboundProductId)?.product_name || visiblePOs[0]?.openItems[0]?.product_name;

  const stockLink = (productId: string, name: string, label: string) => (
    <Link to={`/inventory?product=${encodeURIComponent(productId)}`} aria-label={`${label}: check inventory for ${name}`} className={statusLink}>
      <Badge variant="default">{label}</Badge>
    </Link>
  );

  const statusBadge = (status: Position['status'], shortBy: number | null, productId: string, name: string) => {
    if (status === 'ready') return <Badge variant="success">Ready to ship</Badge>;
    if (status === 'po') return (
      <Link to={`/to-ship?inboundProduct=${encodeURIComponent(productId)}`} aria-label={`Short now · PO inbound: view purchase orders for ${name}`} className={statusLink}>
        <Badge variant="warning">Short now · PO inbound</Badge>
      </Link>
    );
    if (status === 'short' && shortBy !== null) return <Badge variant="error">Short {fmtUnits(shortBy)}</Badge>;
    return stockLink(productId, name, 'Stock unknown');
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
          <p className="text-2xl font-semibold font-heading text-nav-dark">{formatEstimate(stats.totalValueCents)}</p>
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
            <Card key={p.product_id} role="group" aria-label={p.orderName}>
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div className="font-medium text-nav-dark">
                  {p.orderName}
                  {p.unit_size && <span className="text-secondary font-normal"> · {p.unit_size}</span>}
                  <span className="ml-2 align-middle">{statusBadge(p.status, p.short_by, p.product_id, p.orderName)}</span>
                </div>
                <div className="text-sm text-secondary">{formatEstimate(p.valueCents)} to ship</div>
              </div>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-secondary mt-2">
                <span><strong className="text-nav-dark font-medium">{fmtUnits(p.owed)}</strong> owed</span>
                {p.free_now !== null && <span><strong className="text-nav-dark font-medium">{fmtUnits(p.free_now)}</strong> free</span>}
                {p.inbound > 0 && <span><strong className="text-amber-600 font-medium">{fmtUnits(p.inbound)}</strong> inbound</span>}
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
                <div className="text-sm text-secondary">{formatEstimate(c.valueCents)} · {new Set(c.lines.map((l) => l.product_id)).size} products</div>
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
                            {positions.get(l.product_id)?.status === 'unknown' && <span className="ml-2 align-middle">{stockLink(l.product_id, l.product_name, 'Stock unknown')}</span>}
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
            <p className="text-sm text-secondary">Shortages count stock reserved for open orders and stock on open purchase orders. Reorder alerts and unknown stock also appear here.</p>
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
                        <td className={`text-right font-medium ${p.net !== null && p.net < 0 ? 'text-red-600' : ''}`}>{p.net !== null ? fmtUnits(p.net) : '—'}</td>
                        <td className="text-right">{p.inbound > 0 ? fmtUnits(p.inbound) : '—'}</td>
                        <td className="text-right text-secondary">{p.reorder_point > 0 ? fmtUnits(p.reorder_point) : '—'}</td>
                        <td className="text-right">{p.owed > 0 ? fmtUnits(p.owed) : '—'}</td>
                        <td className="text-right">{p.low_stock === 'unknown'
                          ? stockLink(p.product_id, p.product_name, 'Unknown')
                          : <LowStockBadge state={p.low_stock} />}</td>
                        <td className="text-right">
                          {(p.low_stock === 'reorder' || (p.low_stock === 'low' && p.reorder_point > 0)) && (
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
                      : 'No projected shortages or reorder alerts. This includes stock on open purchase orders.'}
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
        (posLoading || loadedInboundProduct !== inboundProductId) ? (
          <div role="status" aria-label="Loading inbound purchase orders" className="flex items-center justify-center py-20">
            <span className="sr-only">Loading inbound purchase orders…</span>
            <div aria-hidden="true" className="w-8 h-8 border-4 border-crx-green border-t-transparent rounded-full animate-spin" />
          </div>
        ) : posFailed ? (
          <LoadFailedState title="Inbound purchase orders could not be loaded" onRetry={() => retry(() => fetchInbound(inboundProductId))} />
        ) : (
          <>
            {inboundProductId ? (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="text-sm font-medium text-nav-dark">Inbound for {inboundProductName || 'selected product'}</span>
                <button type="button" className={`${statusLink} text-sm font-medium text-crx-green`} onClick={() => {
                  focusInboundSearch.current = true;
                  setSection('inbound');
                }}>Show all inbound</button>
              </div>
            ) : <div className="relative max-w-md">
              <Search className="w-4 h-4 text-secondary absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                ref={node => {
                  if (node && focusInboundSearch.current) {
                    focusInboundSearch.current = false;
                    node.focus();
                  }
                }}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search vendor or product…"
                aria-label="Search inbound"
                className="w-full pl-9 pr-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green"
              />
            </div>}
            <p className="text-sm text-secondary">Open purchase orders — stock on the way, soonest arrival first. Overdue arrivals flagged.</p>
            <div className="space-y-3">
              {visiblePOs.map((po) => {
                const overdue = daysAgo(po.expected_delivery_date) > 0;
                return (
                  <Card key={po.id}>
                    <div className="flex items-start justify-between gap-3 flex-wrap">
                      <div className="font-medium text-nav-dark">
                        {po.vendor} <Link to={`/purchase-orders/${po.id}`} className={`${statusLink} ml-2 text-sm font-medium text-crx-green`}>{po.po_number === '—' ? 'View purchase order' : po.po_number}</Link>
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
                <Card><p className="text-center text-secondary py-8 text-sm">{inboundProductId ? 'No open inbound lines for this product.' : 'No inbound purchase orders.'}</p></Card>
              )}
            </div>
          </>
        )
      )}
    </div>
  );
}
