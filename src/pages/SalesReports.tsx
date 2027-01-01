import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Download, FileText, Eye, EyeOff, Users, X } from 'lucide-react';
import Card from '../components/ui/Card';
import DataTable, { type Column } from '../components/ui/DataTable';
import Button from '../components/ui/Button';
import SplitHeading from '../components/ui/SplitHeading';
import ProductSearchPicker from '../components/products/ProductSearchPicker';
import { useToast } from '../components/ui/Toast';
import { useAuth } from '../contexts/AuthContext';
import { supabase, assertRpcResult } from '../lib/db';
import { fetchAllRows, pageWithList } from '../lib/pagedRead';
import { checkDetailRows, parseSalesReportWithTotal, salesCents, salesMarginPct, type SalesReportWithTotal } from '../lib/salesReportWithTotal';
import { addByUnit, addUnitTotals, formatUnitTotals, unitTotalsCSV, unitTotalsSortKey, unitsByGroup, type UnitTotals } from '../lib/salesUnits';
import { hasPageAccess } from '../lib/pagePermissions';
import { Sentry } from '../lib/sentry';
import { formatExactCents } from '../lib/money';
import { exportToCSV, fmtCSV, fmtDateCSV } from '../lib/csvExport';
import { downloadReportPdf, fmtCurrency, type ReportPdfColumn } from '../lib/reportPdf';
import { computeSeason, seasonStartDate, seasonEndDate, getSeasonDates } from '../utils/season';
import { applyTableSearchSort, type SortDir } from '../lib/tableSearchSort';
import { addDaysToDate, parseLocalDate, todayInBusinessTz } from '../lib/dateUtils';
import type { SalesDetailRow, SalesSummaryRow, FarmGroupMember } from '../types';

// ─── Types ──────────────────────────────────────────────────
type Tab = 'detail' | 'by_product' | 'by_customer' | 'by_month' | 'by_sales_rep';
const VALID_TABS: Tab[] = ['detail', 'by_product', 'by_customer', 'by_month', 'by_sales_rep'];

const DETAIL_SEARCH = ['customer_name', 'product_name', 'order_number', 'sku', 'category'];
const SUMMARY_SEARCH = ['group_key'];
const NO_SORT = { key: null, dir: 'asc' } as const;

// Every tab counts what was ordered. An order line is never tied to one invoice here: a line delivered in
// parts is billed on several, and the line's own amount is the whole order's.
// Revenue is net of standing discounts on the order's invoices, and only a percent split is shared out by
// payer: the report functions keep a sale split by field whole, under its main customer (_sales_line_payers).
const ORDERED_BASIS = 'Ordered amounts: the full quantity and price on each order, less any standing discount on its invoices, whether or not it has been delivered or billed. '
  + 'A sale split by percent shows each payer\u2019s share; a sale split by field shows in full under its main customer.';

/** A grouped row with its units worked out; null where they could not be. */
type SummaryRow = SalesSummaryRow & { units: UnitTotals | null; units_order: string | null };

interface FilterOption { id: string; name: string }

// ─── Date presets ──
function getPresetDates(preset: string): { start: string; end: string } {
  switch (preset) {
    case 'this_season': return getSeasonDates();
    case 'last_season': {
      const s = computeSeason() - 1;
      return { start: seasonStartDate(s), end: seasonEndDate(s) };
    }
    case 'ytd': {
      const s = computeSeason();
      return { start: seasonStartDate(s), end: todayInBusinessTz() };
    }
    case 'last30':
    case 'last90': {
      const end = todayInBusinessTz();
      return { start: addDaysToDate(end, preset === 'last30' ? -29 : -89), end };
    }
    default: return { start: '', end: '' };
  }
}

// ─── Formatters ──────────────────────────────────────────────
const fmtDec = (n: number) =>
  new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 }).format(n);
const fmtQty = (n: number) =>
  new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(n);
// Cost, profit and margin arrive NULL for non-admins; never show a missing value as $0.
const fmtOpt = (n: number | null) => (n == null ? '—' : fmtCurrency(n));
const marginCell = (n: number | null) => (n == null
  ? <span className="text-secondary">—</span>
  : <span className={n < 10 ? 'text-red-600' : 'text-crx-green'}>{fmtDec(n)}%</span>);

// ─── Component ───────────────────────────────────────────────
export default function SalesReports() {
  const { role, deniedPages } = useAuth();
  const isAdmin = role === 'admin';
  // Customer View never links to it: for an admin that page shows cost.
  const canOpenReports = hasPageAccess(role, deniedPages, 'reports');
  const { toast } = useToast();

  // ── Tab state — URL-driven (?tab=) so the ⌘K palette can switch reports even when
  // SalesReports is already mounted (Codex P2). The tab buttons write the URL. ──
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get('tab');
  const urlTab: Tab = rawTab && (VALID_TABS as string[]).includes(rawTab) ? (rawTab as Tab) : 'detail';
  const setTab = (t: Tab) => setSearchParams({ tab: t }, { replace: true });
  const [customerView, setCustomerView] = useState(false);
  // Customer View hides the rep tab, so a rep-tab link shows Sales Detail instead of rep names (#3522).
  const tab: Tab = customerView && urlTab === 'by_sales_rep' ? 'detail' : urlTab;
  // Cost, profit and margin are admin-only (Mason, 2026-10-15); the server sends
  // them as NULL to everyone else, so non-admins never get those columns.
  // Which role each cached dataset was fetched for: the server sends NULL cost to non-admins,
  // so after a mid-page promotion cost appears only on rows fetched as admin (never a false $0).
  // Detail and summary rows are cached separately, so each carries its own tag.
  const [detailForAdmin, setDetailForAdmin] = useState<boolean | null>(null);
  const [summaryForAdmin, setSummaryForAdmin] = useState<boolean | null>(null);
  const showCost = isAdmin && !customerView && (tab === 'detail' ? detailForAdmin : summaryForAdmin) === true;

  // ── Filter state ──
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [productId, setProductId] = useState('');
  const [productName, setProductName] = useState('');
  // Bumped by Clear All to remount the product picker, so unselected typed text is cleared too.
  const [productPickerKey, setProductPickerKey] = useState(0);
  const [selectedCustomerIds, setSelectedCustomerIds] = useState<string[]>([]);
  const [staffRepId, setSalesRepId] = useState('');
  const salesRepId = customerView ? '' : staffRepId;
  const needsCustomer = customerView && selectedCustomerIds.length === 0;
  const [category, setCategory] = useState('');
  const [season, setSeason] = useState('');
  const [includeFarmGroup, setIncludeFarmGroup] = useState(false);

  // ── Filter dropdown options ──
  const [customerOptions, setCustomerOptions] = useState<FilterOption[]>([]);
  const [salesRepOptions, setSalesRepOptions] = useState<FilterOption[]>([]);
  const [categoryOptions, setCategoryOptions] = useState<string[]>([]);

  // ── Farm group ──
  const [farmGroupMembers, setFarmGroupMembers] = useState<FarmGroupMember[]>([]);
  const [farmGroupCustomerIds, setFarmGroupCustomerIds] = useState<string[]>([]);

  // ── Customer search ──
  const [customerSearch, setCustomerSearch] = useState('');
  const [showCustomerDropdown, setShowCustomerDropdown] = useState(false);

  // ── Data state ──
  const [detailRows, setDetailData] = useState<SalesDetailRow[]>([]);
  const [summaryRows, setSummaryData] = useState<SummaryRow[]>([]);
  // Distinct orders behind the grouped rows: one order in two groups counts once (#2969).
  const [summaryOrderTotal, setSummaryOrderTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  // The last report load failed: no totals, table or export until a load succeeds.
  const [loadFailed, setLoadFailed] = useState(false);
  // Which request the shown report answers: after a tab, filter or role change the old figures
  // are not shown or exported while the new report loads (#3484).
  const [loadedKey, setLoadedKey] = useState('');

  // ── Season options (current + 4 prior) ──
  const seasonOptions = useMemo(() => {
    const cur = computeSeason();
    return Array.from({ length: 5 }, (_, i) => cur - i);
  }, []);

  // ── Effective customer IDs (manual selection + farm group) ──
  const effectiveCustomerIds = useMemo(() => {
    if (includeFarmGroup && farmGroupCustomerIds.length > 0) {
      return [...new Set([...selectedCustomerIds, ...farmGroupCustomerIds])];
    }
    return selectedCustomerIds;
  }, [selectedCustomerIds, includeFarmGroup, farmGroupCustomerIds]);

  // ── Load filter options on mount ──
  // Each list is read page by page: one request stops at the server's row cap, which used to
  // hide customers past 1,000 and categories found only on later products.
  useEffect(() => {
    const failed = () => toast('error', 'Some filter lists could not be loaded. Reload to try again.');
    fetchAllRows<{ id: string; farm_name: string }>((from, to) => supabase
      .from('customers')
      .select('id, farm_name', { count: 'exact' })
      .eq('is_active', true)
      .order('farm_name')
      .order('id')
      .range(from, to))
      .then(({ data, error }) => {
        if (error) { failed(); return; }
        setCustomerOptions((data || []).map(r => ({ id: r.id, name: r.farm_name })));
      });
    // PR-07 follow-up: profile_public_view exposes only id/full_name/role/is_active.
    fetchAllRows((from, to) => supabase
      .from('profile_public_view')
      .select('id, full_name', { count: 'exact' })
      .in('role', ['admin', 'sales_rep'])
      .order('full_name')
      .order('id')
      .range(from, to))
      .then(({ data, error }) => {
        if (error) { failed(); return; }
        setSalesRepOptions((data || []).map(r => ({ id: r.id, name: r.full_name })) as FilterOption[]);
      });
    fetchAllRows<{ id: string; category: string | null }>((from, to) => supabase
      .from('products')
      .select('id, category', { count: 'exact' })
      .eq('is_active', true)
      .not('category', 'is', null)
      .order('id')
      .range(from, to))
      .then(({ data, error }) => {
        if (error) { failed(); return; }
        const unique = [...new Set((data || []).map(r => r.category as string))].filter(Boolean).sort();
        setCategoryOptions(unique);
      });
  }, [toast]);

  // ── Farm group lookup when customer selection changes ──
  useEffect(() => {
    if (selectedCustomerIds.length !== 1) {
      setFarmGroupMembers([]);
      setFarmGroupCustomerIds([]);
      setIncludeFarmGroup(false);
      return;
    }
    const cid = selectedCustomerIds[0];
    // A reply for a customer no longer selected must not set the group (#1996).
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase.rpc('get_customer_farm_group', { p_customer_id: cid });
      if (cancelled) return;
      if (error || !data) {
        setFarmGroupMembers([]);
        setFarmGroupCustomerIds([]);
        return;
      }
      const members = assertRpcResult<FarmGroupMember[]>(data, 'get_customer_farm_group');
      if (members.length <= 1) {
        setFarmGroupMembers([]);
        setFarmGroupCustomerIds([]);
        return;
      }
      setFarmGroupMembers(members);
      setFarmGroupCustomerIds(members.map(m => m.id));
    })();
    return () => { cancelled = true; };
  }, [selectedCustomerIds]);

  // ── Fetch data ──
  const params = useMemo(() => {
    const p: Record<string, unknown> = {};
    if (startDate) p.p_start_date = startDate;
    if (endDate) p.p_end_date = endDate;
    if (productId) p.p_product_id = productId;
    if (effectiveCustomerIds.length > 0) p.p_customer_ids = effectiveCustomerIds;
    if (salesRepId) p.p_sales_rep_id = salesRepId;
    if (category) p.p_category = category;
    if (season) p.p_season = Number(season);
    return p;
  }, [startDate, endDate, productId, effectiveCustomerIds, salesRepId, category, season]);
  const requestKey = JSON.stringify([tab, isAdmin, params]);
  const fetchData = useCallback(async (signal: AbortSignal) => {
    const forAdmin = isAdmin;
    setLoading(true);
    const readDetail = async () => {
      const { data, error } = await fetchAllRows<SalesDetailRow>((from, to) => pageWithList(supabase
        .rpc('get_sales_detail_report', params, { count: 'exact' })
        // Pages are separate calls: the report's own order (newest date, farm, product), then
        // every other column, so the rows come back in one fixed sequence and none repeats or
        // goes missing at a page seam (rows equal in every column are interchangeable).
        .order('order_date', { ascending: false })
        .order('customer_name')
        .order('product_name')
        .order('order_number')
        .order('customer_id')
        .order('product_id')
        .order('sku')
        .order('category')
        .order('quantity')
        .order('unit')
        .order('unit_price')
        .order('total_price')
        .order('cost')
        .order('profit')
        .order('margin_pct')
        .order('sales_rep_name')
        .order('invoice_number')
        .order('season')
        .range(from, to)
        // Leaving or changing the report cancels the read, so no further pages are fetched.
        .abortSignal(signal)));
      if (error) throw new Error(error.message);
      return assertRpcResult<SalesDetailRow[]>(data, 'get_sales_detail_report');
    };

    // Sales Detail returns one row per line and the server cuts a function's rows off at its row
    // cap, so it is read page by page. A failed, thrown or list-less read clears the report and
    // shows an error (#3518, #3487): totals over a partial or stale report would look complete.
    if (tab === 'detail') {
      let rows: SalesDetailRow[] | null = null;
      let failure = '';
      try {
        rows = await readDetail();
      } catch (e) {
        failure = e instanceof Error ? e.message : String(e);
      }
      if (signal.aborted) return;
      const checked = rows ? checkDetailRows(rows, forAdmin) : null;
      if (!rows || !checked || checked.problem) {
        setDetailData([]);
        setLoadFailed(true);
        toast('error', `Failed to load: ${failure || checked?.problem || 'the report was incomplete'}`);
        setLoading(false);
        return;
      }
      setDetailData(rows);
      setDetailForAdmin(checked.showCost);
    } else {
      const groupByMap: Record<Tab, string> = {
        by_product: 'product', by_customer: 'customer',
        by_month: 'month', by_sales_rep: 'sales_rep', detail: 'product',
      };
      // One call returns every group and the distinct order total from the same data (#2969).
      // A JSON value is not row-capped, so it is not paged. A failed, thrown or malformed reply
      // shows the error and no totals: never a sum of the group counts.
      let report: SalesReportWithTotal | null = null;
      let units: (UnitTotals | null)[] = [];
      let failure = '';
      try {
        // The groups carry no units, so those come from the same report's lines, read alongside. Losing
        // them only leaves the units Unavailable: the groups and their money are still complete.
        const linesReply = Promise.resolve().then(readDetail).catch(() => null);
        const { data, error } = await supabase.rpc('get_sales_report_with_total', {
          ...params, p_group_by: groupByMap[tab],
        });
        if (error) failure = error.message;
        else report = parseSalesReportWithTotal(
          assertRpcResult<unknown>(data, 'get_sales_report_with_total'), groupByMap[tab], forAdmin,
        );
        if (report) {
          const { groups } = report;
          // A malformed line leaves the units unknown; it must not fail the report.
          units = await linesReply.then((lines) => unitsByGroup(groups, lines, groupByMap[tab])).catch(() => groups.map(() => null));
        }
      } catch (e) {
        failure = e instanceof Error ? e.message : String(e);
      }
      if (signal.aborted) return;
      if (!report) {
        setSummaryData([]);
        setSummaryOrderTotal(0);
        setLoadFailed(true);
        toast('error', `Failed to load: ${failure || 'the report was incomplete'}`);
        setLoading(false);
        return;
      }
      setSummaryData(report.groups.map((group, i) => ({ ...group, units: units[i], units_order: unitTotalsSortKey(units[i]) })));
      setSummaryOrderTotal(report.order_total);
      setSummaryForAdmin(forAdmin);
    }
    setLoadFailed(false);
    setLoadedKey(requestKey);
    setLoading(false);
  }, [isAdmin, tab, params, requestKey, toast]);

  useEffect(() => {
    // Ignore late results and error messages after leaving or changing the report.
    if (needsCustomer) return;
    const request = new AbortController();
    void fetchData(request.signal);
    return () => request.abort();
  }, [fetchData, needsCustomer]);

  // Share the displayed rows with totals and both downloads. A different report starts unfiltered.
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<{ key: string | null; dir: SortDir }>(NO_SORT);
  useEffect(() => {
    setSearch('');
    setSort(NO_SORT);
  }, [tab, customerView]);
  // Spaces alone are not a search: the rows and the download label must agree (#4196).
  const tableSearch = search.trim();
  const detailData = useMemo(() => applyTableSearchSort(detailRows, DETAIL_SEARCH, tableSearch, sort.key, sort.dir),
    [detailRows, tableSearch, sort]);
  const summaryData = useMemo(() => applyTableSearchSort(summaryRows, SUMMARY_SEARCH, tableSearch, sort.key, sort.dir),
    [summaryRows, tableSearch, sort]);

  // ── Summary totals ──
  // Every row is whole-cent dollars: add them as integer cents, never as floating dollars (#3486).
  const totals = useMemo(() => {
    if (tab === 'detail') {
      return {
        revenueCents: detailData.reduce((s, r) => s + salesCents(r.total_price)!, 0n),
        profitCents: showCost ? detailData.reduce((s, r) => s + salesCents(r.profit)!, 0n) : null,
        units: addByUnit(detailData),
        orders: new Set(detailData.map(r => r.order_number)).size,
      };
    }
    return {
      revenueCents: summaryData.reduce((s, r) => s + salesCents(r.total_revenue)!, 0n),
      profitCents: showCost ? summaryData.reduce((s, r) => s + salesCents(r.total_profit)!, 0n) : null,
      units: addUnitTotals(summaryData.map(r => r.units)),
      // Distinct orders can overlap groups. Only the server knows the whole report count.
      orders: summaryData.length === summaryRows.length ? summaryOrderTotal : null,
    };
  }, [tab, detailData, summaryData, summaryRows.length, summaryOrderTotal, showCost]);

  // The shown report answers the current tab, filters and role (#3484).
  const reportCurrent = !needsCustomer && !loadFailed && !loading && loadedKey === requestKey;
  const tableControls = {
    serverSide: true, loading: !reportCurrent,
    searchValue: search, onSearchChange: setSearch, sortState: sort, onSortChange: setSort,
    emptyAction: search && <Button variant="secondary" onClick={() => setSearch('')}>Clear search</Button>,
  };
  const canExport = reportCurrent && !customerSearch.trim();
  const rows = tab === 'detail' ? detailData : summaryData;
  const rowCount = `${rows.length} ${tab === 'detail' ? 'line item' : 'group'}${rows.length === 1 ? '' : 's'}`;
  // Downloads hold only rows matching the table search, so every export says so (#4196).
  const filterNote = tableSearch ? `filtered by "${tableSearch}"` : '';

  // ── Preset helper ──
  const applyPreset = (preset: string) => {
    if (preset === 'all') { setStartDate(''); setEndDate(''); }
    else { const { start, end } = getPresetDates(preset); setStartDate(start); setEndDate(end); }
  };

  // ── Clear all filters ──
  const clearFilters = () => {
    setStartDate(''); setEndDate(''); setProductId(''); setProductName(''); setProductPickerKey((k) => k + 1);
    setSelectedCustomerIds([]); setSalesRepId(''); setSearch('');
    setCategory(''); setSeason(''); setIncludeFarmGroup(false);
    setCustomerSearch('');
  };

  // ── Customer multi-select helpers ──
  const addCustomer = (id: string) => {
    if (!selectedCustomerIds.includes(id)) {
      setIncludeFarmGroup(false);
      setSelectedCustomerIds(prev => [...prev, id]);
    }
    setCustomerSearch('');
    setShowCustomerDropdown(false);
  };

  const removeCustomer = (id: string) => {
    setIncludeFarmGroup(false);
    setSelectedCustomerIds(prev => prev.filter(c => c !== id));
  };

  const filteredCustomerOptions = customerOptions.filter(
    c => !selectedCustomerIds.includes(c.id) &&
      c.name.toLowerCase().includes(customerSearch.toLowerCase())
  );

  const getCustomerName = (id: string) => customerOptions.find(c => c.id === id)?.name || 'Unknown';

  const linkedCount = effectiveCustomerIds.length - selectedCustomerIds.length;
  const scope = selectedCustomerIds.length === 0 ? 'All customers'
    : selectedCustomerIds.length > 1 ? `${selectedCustomerIds.length} selected customers`
    : getCustomerName(selectedCustomerIds[0]) + (linkedCount ? ` + ${linkedCount} linked farm${linkedCount === 1 ? '' : 's'}` : '');

  // ── CSV export ──
  const handleCSV = () => {
    // exportToCSV writes no file for no rows, so say so rather than claim an export (#3521).
    if (!canExport) return;
    if (!rows.length) {
      toast('info', 'Nothing to export: this report has no rows.');
      return;
    }
    if (tab === 'detail') {
      const cols = [
        { key: 'order_date', header: 'Date', format: fmtDateCSV },
        { key: 'order_number', header: 'Order #' },
        { key: 'customer_name', header: 'Customer' },
        { key: 'product_name', header: 'Product' },
        { key: 'sku', header: 'SKU' },
        { key: 'category', header: 'Category' },
        { key: 'quantity', header: 'Ordered Qty' },
        { key: 'unit', header: 'Unit' },
        { key: 'unit_price', header: 'Unit Price', format: (v: unknown) => fmtCSV(v) },
        { key: 'total_price', header: 'Ordered Total', format: (v: unknown) => fmtCSV(v) },
        ...(showCost ? [
          { key: 'cost', header: 'Cost', format: (v: unknown) => fmtCSV(v) },
          { key: 'profit', header: 'Profit', format: (v: unknown) => fmtCSV(v) },
          { key: 'margin_pct', header: 'Margin %' },
        ] : []),
        ...(!customerView ? [{ key: 'sales_rep_name', header: 'Sales Rep' }] : []),
      ];
      exportToCSV(detailData as unknown as Record<string, unknown>[], cols,
        (customerView ? 'purchase_history' : 'sales_detail') + (filterNote ? '_filtered' : ''));
    } else {
      const cols = [
        { key: 'group_key', header: tab === 'by_product' ? 'Product' : tab === 'by_customer' ? 'Customer' : tab === 'by_month' ? 'Month' : tab === 'by_sales_rep' ? 'Sales Rep' : 'Group' },
        { key: 'units', header: 'Units Ordered', format: (v: unknown) => unitTotalsCSV(v as UnitTotals | null) },
        { key: 'total_revenue', header: 'Ordered Revenue', format: (v: unknown) => fmtCSV(v) },
        ...(showCost ? [
          { key: 'total_cost', header: 'Cost', format: (v: unknown) => fmtCSV(v) },
          { key: 'total_profit', header: 'Profit', format: (v: unknown) => fmtCSV(v) },
          { key: 'margin_pct', header: 'Margin %' },
        ] : []),
        { key: 'order_count', header: 'Orders' },
        { key: 'line_count', header: 'Line Items' },
      ];
      exportToCSV(summaryData as unknown as Record<string, unknown>[], cols,
        (customerView ? 'purchase_summary' : `sales_by_${tab.replace('by_', '')}`) + (filterNote ? '_filtered' : ''));
    }
    toast('success', 'CSV exported');
  };

  // ── PDF export ──
  // One PDF at a time (#3818): the spinner disables the button, and the ref also stops a click that lands before that render.
  const pdfInFlightRef = useRef(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const handlePDF = async () => {
    if (!canExport || pdfInFlightRef.current) return;
    if (!rows.length) {
      toast('info', 'Nothing to export: this report has no rows.');
      return;
    }
    const pdfTitle = customerView ? 'Purchase History' : 'Sales Report';
    const subtitle = [ORDERED_BASIS, selectedCustomerIds.length ? scope : '', filterNote ? `Search ${filterNote}` : ''].filter(Boolean).join(' · ');

    let columns: ReportPdfColumn[];
    if (tab === 'detail') {
      columns = [
        { key: 'order_date', header: 'Date', format: (v: unknown) => v ? parseLocalDate(v as string).toLocaleDateString() : '' },
        { key: 'order_number', header: 'Order #' },
        { key: 'customer_name', header: 'Customer' },
        { key: 'product_name', header: 'Product' },
        { key: 'quantity', header: 'Ordered Qty', align: 'right' as const, format: (v: unknown) => fmtQty(Number(v) || 0) },
        { key: 'unit', header: 'Unit' },
        { key: 'unit_price', header: 'Unit Price', align: 'right' as const, format: (v: unknown) => fmtCurrency(Number(v) || 0) },
        { key: 'total_price', header: 'Ordered Total', align: 'right' as const, format: (v: unknown) => fmtCurrency(Number(v) || 0) },
        ...(showCost ? [
          { key: 'profit', header: 'Profit', align: 'right' as const, format: (v: unknown) => fmtCurrency(Number(v) || 0) },
          { key: 'margin_pct', header: 'Margin', align: 'right' as const, format: (v: unknown) => `${Number(v || 0).toFixed(1)}%` },
        ] : []),
      ];
    } else {
      columns = [
        { key: 'group_key', header: tab === 'by_product' ? 'Product' : tab === 'by_customer' ? 'Customer' : tab === 'by_month' ? 'Month' : 'Sales Rep' },
        { key: 'units', header: 'Units Ordered', align: 'right' as const, format: (v: unknown) => formatUnitTotals(v as UnitTotals | null) },
        { key: 'total_revenue', header: 'Ordered Revenue', align: 'right' as const, format: (v: unknown) => fmtCurrency(Number(v) || 0) },
        ...(showCost ? [
          { key: 'total_profit', header: 'Profit', align: 'right' as const, format: (v: unknown) => fmtCurrency(Number(v) || 0) },
          { key: 'margin_pct', header: 'Margin', align: 'right' as const, format: (v: unknown) => `${Number(v || 0).toFixed(1)}%` },
        ] : []),
        { key: 'order_count', header: 'Orders', align: 'right' as const },
      ];
    }
    pdfInFlightRef.current = true;
    setPdfBusy(true);
    try {
      await downloadReportPdf({
        title: pdfTitle,
        subtitle,
        dateRange: startDate || endDate ? { start: startDate, end: endDate } : undefined,
        columns,
        data: rows as unknown as Record<string, unknown>[],
        footerNote: `${rowCount}  •  ${formatExactCents(totals.revenueCents)} total${filterNote ? `  •  ${filterNote}` : ''}`,
      });
    } catch (e) {
      Sentry.captureException(e);
      toast('error', 'Could not create or download the PDF. Try again; if it keeps failing, export CSV instead.');
      return;
    } finally {
      pdfInFlightRef.current = false;
      setPdfBusy(false);
    }
    toast('success', 'PDF downloaded');
  };

  // ── Active filters indicator ──
  const activeFilterCount = [productId, salesRepId, category, season, startDate || endDate]
    .filter(Boolean).length + (selectedCustomerIds.length > 0 ? 1 : 0);

  // ── Tab definitions ──
  const tabs: { key: Tab; label: string; hidden?: boolean }[] = [
    { key: 'detail', label: 'Sales Detail' },
    { key: 'by_product', label: 'By Product' },
    { key: 'by_customer', label: 'By Customer' },
    { key: 'by_month', label: 'By Month' },
    { key: 'by_sales_rep', label: 'By Sales Rep', hidden: customerView },
  ];

  // ─── Detail columns ────────────────────────────────────────
  const detailColumns: Column<SalesDetailRow>[] = useMemo(() => [
    { key: 'order_date', header: 'Date', sortable: true, render: (r) => r.order_date ? new Date(r.order_date + 'T00:00:00').toLocaleDateString() : '' },
    { key: 'order_number', header: 'Order #', sortable: true },
    { key: 'customer_name', header: 'Customer', sortable: true },
    { key: 'product_name', header: 'Product', sortable: true },
    { key: 'category', header: 'Category', sortable: true },
    { key: 'quantity', header: 'Ordered Qty', sortable: true, className: 'text-right', render: (r) => fmtQty(r.quantity) },
    { key: 'unit', header: 'Unit' },
    { key: 'unit_price', header: 'Unit Price', sortable: true, className: 'text-right', render: (r) => fmtCurrency(r.unit_price) },
    { key: 'total_price', header: 'Ordered Total', sortable: true, className: 'text-right font-medium', render: (r) => fmtCurrency(r.total_price) },
    ...(showCost ? [
      { key: 'cost', header: 'Cost', sortable: true, className: 'text-right', render: (r: SalesDetailRow) => fmtOpt(r.cost) },
      { key: 'profit', header: 'Profit', sortable: true, className: 'text-right', render: (r: SalesDetailRow) => fmtOpt(r.profit) },
      { key: 'margin_pct', header: 'Margin', sortable: true, className: 'text-right', render: (r: SalesDetailRow) => marginCell(r.margin_pct) },
    ] as Column<SalesDetailRow>[] : []),
    ...(!customerView ? [
      { key: 'sales_rep_name', header: 'Rep', sortable: true },
    ] as Column<SalesDetailRow>[] : []),
  ], [customerView, showCost]);

  // ─── Summary columns ────────────────────────────────────────
  const summaryColumns: Column<SummaryRow>[] = useMemo(() => {
    const groupHeader = tab === 'by_product' ? 'Product' : tab === 'by_customer' ? 'Customer' : tab === 'by_month' ? 'Month' : tab === 'by_sales_rep' ? 'Sales Rep' : 'Group';
    return [
      { key: 'group_key', header: groupHeader, sortable: true },
      { key: 'units_order', header: 'Units Ordered', sortable: true, className: 'text-right', render: (r) => formatUnitTotals(r.units) },
      { key: 'total_revenue', header: 'Ordered Revenue', sortable: true, className: 'text-right font-medium', render: (r) => fmtCurrency(r.total_revenue) },
      ...(showCost ? [
        { key: 'total_cost', header: 'Cost', sortable: true, className: 'text-right', render: (r: SummaryRow) => fmtOpt(r.total_cost) },
        { key: 'total_profit', header: 'Profit', sortable: true, className: 'text-right', render: (r: SummaryRow) => fmtOpt(r.total_profit) },
        { key: 'margin_pct', header: 'Margin', sortable: true, className: 'text-right', render: (r: SummaryRow) => marginCell(r.margin_pct) },
      ] as Column<SummaryRow>[] : []),
      { key: 'order_count', header: 'Orders', sortable: true, className: 'text-right' },
      { key: 'line_count', header: 'Lines', sortable: true, className: 'text-right' },
    ];
  }, [tab, showCost]);

  // ─────────────────────────── RENDER ───────────────────────────
  return (
    <div className="space-y-6">
      {/* ── Header ── */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <SplitHeading title="Sales &" accent="Chemical History" />
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setCustomerView(!customerView)}
            // A PDF still being made is for the view it started in: a staff copy must not land in Customer View.
            disabled={pdfBusy}
            className={`flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium rounded-lg border transition-colors disabled:opacity-50 ${
              customerView
                ? 'bg-crx-green text-white border-crx-green'
                : 'border-gray-200 text-secondary hover:border-crx-green hover:text-crx-green'
            }`}
          >
            {customerView ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            Customer View
          </button>
          <Button variant="secondary" size="sm" icon={<Download className="w-4 h-4" />} showChevron={false} onClick={handleCSV} disabled={!canExport}>CSV</Button>
          <Button variant="secondary" size="sm" icon={<FileText className="w-4 h-4" />} showChevron={false} onClick={handlePDF} disabled={!canExport} loading={pdfBusy}>PDF</Button>
        </div>
      </div>

      {customerSearch.trim() ? (
        <p role="status">Select a customer from the list or clear the customer search to export.</p>
      ) : reportCurrent && (
        <p className="text-sm text-secondary">Export includes {scope} · {rowCount} · {formatExactCents(totals.revenueCents)} total{filterNote && ` · ${filterNote}`}</p>
      )}

      {/* ── Customer View banner ── */}
      {customerView && (
        <div className="flex items-center gap-2 px-4 py-2 bg-crx-green-tint border border-crx-green/20 rounded-lg text-sm text-crx-green font-medium">
          <EyeOff className="w-4 h-4" />
          {needsCustomer ? 'Select a customer to see purchase history.' : 'Customer View includes all sales reps. Cost, profit and margin are hidden.'}
        </div>
      )}

      {/* ── Filter Bar ── */}
      <Card>
        <div className="space-y-3">
          {/* Row 1: Date range + presets */}
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label className="block text-xs font-medium text-secondary mb-1">Start Date</label>
              <input type="date" aria-label="Start Date" value={startDate} onChange={e => setStartDate(e.target.value)}
                className="px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green" />
            </div>
            <div>
              <label className="block text-xs font-medium text-secondary mb-1">End Date</label>
              <input type="date" aria-label="End Date" value={endDate} onChange={e => setEndDate(e.target.value)}
                className="px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green" />
            </div>
            <div className="flex flex-wrap gap-1.5">
              {[
                { key: 'all', label: 'All Time' },
                { key: 'this_season', label: 'This Season' },
                { key: 'last_season', label: 'Last Season' },
                { key: 'ytd', label: 'YTD' },
                { key: 'last30', label: 'Last 30d' },
                { key: 'last90', label: 'Last 90d' },
              ].map(p => (
                <button key={p.key} onClick={() => applyPreset(p.key)}
                  className="px-3 py-2 text-xs font-medium rounded-lg border border-gray-200 hover:bg-crx-green-tint hover:border-crx-green hover:text-crx-green transition-colors">
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          {/* Row 2: Dropdowns */}
          <div className="flex flex-wrap items-end gap-3">
            {/* Product */}
            <div>
              <label className="block text-xs font-medium text-secondary mb-1">Product</label>
              <ProductSearchPicker
                key={productPickerKey}
                value={productId}
                selectedLabel={productName}
                onSelect={p => { setProductId(p?.id ?? ''); setProductName(p?.product_name ?? ''); }}
                placeholder="All products (type to search)"
                ariaLabel="Filter by product"
                className="min-w-[240px]"
              />
            </div>

            {/* Customer multi-select */}
            <div className="relative">
              <label className="block text-xs font-medium text-secondary mb-1">Customer</label>
              <input
                type="text"
                aria-label="Customer"
                placeholder={selectedCustomerIds.length > 0 ? `${selectedCustomerIds.length} selected` : 'Search customers...'}
                value={customerSearch}
                onChange={e => { setCustomerSearch(e.target.value); setShowCustomerDropdown(true); }}
                onFocus={() => setShowCustomerDropdown(true)}
                className="px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green min-w-[200px]"
              />
              {showCustomerDropdown && customerSearch && filteredCustomerOptions.length > 0 && (
                <div className="absolute z-20 mt-1 w-full max-h-48 overflow-y-auto bg-white border border-gray-200 rounded-lg shadow-lg">
                  {filteredCustomerOptions.slice(0, 20).map(c => (
                    <button key={c.id} onClick={() => addCustomer(c.id)}
                      className="w-full text-left px-3 py-2 text-sm hover:bg-crx-green-tint transition-colors">
                      {c.name}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Sales Rep (hidden in customer view) */}
            {!customerView && (
              <div>
                <label className="block text-xs font-medium text-secondary mb-1">Sales Rep</label>
                <select aria-label="Sales Rep" value={salesRepId} onChange={e => setSalesRepId(e.target.value)}
                  className="px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green min-w-[160px]">
                  <option value="">All Reps</option>
                  {salesRepOptions.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
                </select>
              </div>
            )}

            {/* Category */}
            <div>
              <label className="block text-xs font-medium text-secondary mb-1">Category</label>
              <select aria-label="Category" value={category} onChange={e => setCategory(e.target.value)}
                className="px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green min-w-[140px]">
                <option value="">All Categories</option>
                {categoryOptions.map(c => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>

            {/* Season */}
            <div>
              <label className="block text-xs font-medium text-secondary mb-1">Season</label>
              <select aria-label="Season" value={season} onChange={e => setSeason(e.target.value)}
                className="px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green min-w-[100px]">
                <option value="">All</option>
                {seasonOptions.map(s => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>

            {/* Clear */}
            {activeFilterCount > 0 && (
              <button onClick={clearFilters}
                className="flex items-center gap-1 px-3 py-2 text-xs font-medium text-red-600 rounded-lg border border-red-200 hover:bg-red-50 transition-colors">
                <X className="w-3 h-3" /> Clear ({activeFilterCount})
              </button>
            )}
          </div>

          {/* Customer chips + farm group toggle */}
          {selectedCustomerIds.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              {selectedCustomerIds.map(id => (
                <span key={id} className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-crx-green-tint text-crx-green rounded-full">
                  {getCustomerName(id)}
                  <button onClick={() => removeCustomer(id)} className="hover:text-red-600"><X className="w-3 h-3" /></button>
                </span>
              ))}
              {/* Farm group toggle (only when 1 customer selected and group exists) */}
              {selectedCustomerIds.length === 1 && farmGroupMembers.length > 1 && (
                <label className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium border border-gray-200 rounded-full cursor-pointer hover:border-crx-green transition-colors">
                  <input type="checkbox" checked={includeFarmGroup} onChange={e => setIncludeFarmGroup(e.target.checked)}
                    className="w-3.5 h-3.5 rounded border-gray-300 text-crx-green focus:ring-crx-green" />
                  <Users className="w-3 h-3" />
                  Include {farmGroupMembers.length - 1} linked farm{farmGroupMembers.length - 1 > 1 ? 's' : ''}
                </label>
              )}
              {/* Show farm group members when included */}
              {includeFarmGroup && farmGroupMembers.length > 1 && (
                <>
                  {farmGroupMembers.filter(m => !selectedCustomerIds.includes(m.id)).map(m => (
                    <span key={m.id} className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-blue-50 text-blue-700 rounded-full">
                      <Users className="w-3 h-3" /> {m.farm_name}
                    </span>
                  ))}
                </>
              )}
            </div>
          )}
        </div>
      </Card>

      {!needsCustomer && loadFailed && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          This report could not be loaded completely, so its totals are not shown and it cannot be exported. Reload to try again.
        </div>
      )}

      {!needsCustomer && (
        <p className="text-sm text-secondary">
          {ORDERED_BASIS}{' '}
          {customerView ? 'Your invoices show what has been billed.'
            : canOpenReports ? <>For posted invoice lines, open <Link to="/reports?report=chemical_history" className="font-medium text-crx-green hover:underline">Chemical History</Link>{isAdmin ? '.' : ', which lists only customers whose commission split includes you.'}</>
              : 'This is not what each invoice billed.'}
        </p>
      )}

      {/* ── Summary Cards ── */}
      {!needsCustomer && !loadFailed && <div aria-busy={!reportCurrent} className={`grid grid-cols-1 gap-4 sm:grid-cols-2 ${showCost ? 'lg:grid-cols-4' : 'lg:grid-cols-3'}`}>
        <Card>
          <p className="text-xs font-medium text-secondary mb-1">Total Ordered Revenue</p>
          <p className="text-2xl font-bold text-nav-dark">{reportCurrent ? formatExactCents(totals.revenueCents) : '—'}</p>
        </Card>
        {totals.profitCents !== null && (
          <Card>
            <p className="text-xs font-medium text-secondary mb-1">Total Profit</p>
            <p className="text-2xl font-bold text-nav-dark">{reportCurrent ? formatExactCents(totals.profitCents) : '—'}</p>
            {reportCurrent && <p className="text-xs text-secondary mt-0.5">{fmtDec(salesMarginPct(totals.profitCents, totals.revenueCents))}% margin</p>}
          </Card>
        )}
        <Card>
          <p className="text-xs font-medium text-secondary mb-1">Units Ordered</p>
          <p className="text-2xl font-bold text-nav-dark">{reportCurrent ? formatUnitTotals(totals.units) : '—'}</p>
        </Card>
        <Card>
          <p className="text-xs font-medium text-secondary mb-1">Orders</p>
          <p className="text-2xl font-bold text-nav-dark">{reportCurrent ? totals.orders?.toLocaleString() ?? 'Unavailable for filtered groups' : '—'}</p>
        </Card>
      </div>}

      {/* ── Tabs ── */}
      <div className="flex flex-wrap gap-1 border-b border-gray-200">
        {tabs.filter(t => !t.hidden).map(t => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 transition-colors ${
              tab === t.key
                ? 'border-crx-green text-crx-green'
                : 'border-transparent text-secondary hover:text-nav-dark hover:border-gray-300'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* ── Data Table ── */}
      {needsCustomer || loadFailed ? null : tab === 'detail' ? (
        <DataTable<SalesDetailRow>
          data={detailData}
          columns={detailColumns}
          searchable
          searchPlaceholder="Search sales..."
          {...tableControls}
          emptyTitle={search ? 'No sales match your search' : 'No sales found'}
          emptyDescription="Adjust your filters or date range to see results."
        />
      ) : (
        <DataTable<SummaryRow>
          data={summaryData}
          columns={summaryColumns}
          searchable
          searchPlaceholder="Search..."
          {...tableControls}
          emptyTitle={search ? 'No groups match your search' : 'No data found'}
          emptyDescription="Adjust your filters or date range to see results."
        />
      )}
    </div>
  );
}
