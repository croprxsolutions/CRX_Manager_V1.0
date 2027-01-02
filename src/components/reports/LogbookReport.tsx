/**
 * LogbookReport — 4 sub-tabs: by Customer / Applicator / Field / FAA
 * Entity selector + date range + DataTable
 *
 * Sprint 9: Reporting Engine
 */
import { useEffect, useState, useCallback, useRef } from 'react';
import Card from '../ui/Card';
import DataTable, { type Column } from '../ui/DataTable';
import Badge from '../ui/Badge';
import RecordNumber from './RecordNumber';
import { requiredDateRangePrompt } from '../../lib/paymentDateRange';
import ReportShell from './ReportShell';
import { supabase, assertRpcResult } from '../../lib/db';
import { useToast } from '../ui/Toast';
import { exportToCSV, fmtDateCSV } from '../../lib/csvExport';
import { filedProductText } from '../../lib/filedProductText';
import { formatRatePerAcre } from '../../lib/chemicalApplicationReportData';
import { correctionStatusColumn, markedRecordNumber } from '../../lib/beingCorrected';
import { fetchAllRows } from '../../lib/pagedRead';
import { Sentry } from '../../lib/sentry';
import { downloadReportPdf, type ReportPdfColumn } from '../../lib/reportPdf';
import type { LogbookRow, FAALogbookRow, ApplicationProduct } from '../../types';

type LogbookTab = 'customer' | 'applicator' | 'field' | 'faa';
type LogbookLoad = { selectionKey: string } & ({ rows: LogbookRow[] | FAALogbookRow[] } | { failed: true });

interface EntityOption {
  id: string;
  label: string;
}

/** By Customer goes to one farmer: on a shared spray record its rows hold that farm's part and never name the other farm (20270507110000). */
const FARM_PART_NOTE = "On a spray shared with another farm, acres and amounts are this farm's part, by acres, where known. A spray on fields this farm no longer owns is shown whole.";

/** What the CSV's and the PDF's acres column, and their volume and product columns, hold. */
const FILE_SCOPE: Record<LogbookTab, { acres: string; amounts: string }> = {
  customer: { acres: ' (part, if shared)', amounts: ' (part, if shared)' },
  applicator: { acres: '', amounts: '' },
  field: { acres: '', amounts: ' (whole record)' },
  faa: { acres: '', amounts: '' },
};

/** To four decimals: some spray records hold a long one, such as 7.974999999999999. One that would round to 0 stays as filed. */
function plainAmount(value: unknown): string {
  if (value == null || value === '') return '';
  const n = Number(value);
  return Number.isFinite(n) ? String(Number(n.toFixed(4)) || n) : String(value);
}

/** An older record can hold words where a number belongs: they print as filed, said not to be a measured number. */
function filedNumberText(label: string, value: unknown, unit: string | null, print: (n: number) => string): string {
  const text = String(value ?? '').trim();
  if (!text) return '';
  const n = Number(text);
  return Number.isFinite(n) ? print(n) : `${[label, 'filed as', `"${text}"`, unit].filter(Boolean).join(' ')}, not a measured number`;
}

/** Older records can hold a rate that is not per acre ("oz/cwt"): its own unit prints, never "/ac" after it. */
function filedRate(n: number, unit: string | null): string {
  if (!unit) return `rate ${formatRatePerAcre(n, unit)} (unit not filed)`;
  return /\/|\bper\b/i.test(unit) ? `rate ${plainAmount(n)} ${unit}` : `rate ${formatRatePerAcre(n, unit)}`;
}

/** The PDF font has no thirds, eighths or prime marks: one of them garbles the whole line. */
const PDF_SYMBOLS: Record<string, string> = { '⅓': '1/3', '⅔': '2/3', '⅛': '1/8', '⅜': '3/8', '⅝': '5/8', '⅞': '7/8', '′': "'", '″': '"' };
const pdfSymbols = (text: string) => text.replace(/[⅓⅔⅛⅜⅝⅞′″]/g, (c) => PDF_SYMBOLS[c]);

/** A product as the files print it: amount, rate per acre, EPA number and restricted-use mark, all as filed. */
function fileProductText(p: ApplicationProduct): string {
  const amount = filedNumberText('amount', p.quantity, p.unit, (n) => `${plainAmount(n)} ${p.unit || '(unit not filed)'}`) || 'amount not known';
  const rate = filedNumberText('rate', p.rate_per_acre, p.rate_unit, (n) => filedRate(n, p.rate_unit));
  return `${filedProductText(p, [amount, rate].filter(Boolean).join(', '))}${p.is_rup ? ' [Restricted use]' : ''}`;
}

function formatProducts(products: ApplicationProduct[]): string {
  if (!products || !Array.isArray(products)) return '';
  return products.map(fileProductText).join(', ');
}

/** One product per line in the PDF, its mark never split over two lines. */
function pdfProducts(products: ApplicationProduct[]): string {
  if (!products || !Array.isArray(products)) return '';
  return products.map((p) => fileProductText(p).replace('[Restricted use]', '[Restricted\u00A0use]')).join('\n');
}

/** '' when nothing is known. On a record with several fields the county list already carries each state, and field_state is empty. */
function countyAndState(row: Record<string, unknown>): string {
  return [row.field_county, row.field_state].filter(Boolean).join(', ');
}

function volumeWithUnit(row: LogbookRow): string {
  return row.total_volume == null ? '' : `${plainAmount(row.total_volume)} ${row.total_volume_unit || '(unit not filed)'}`;
}

/** A row as the PDF prints it. The legal description goes under the field name, because the page has no room for one more column. */
function pdfRow(row: LogbookRow) {
  return {
    ...row,
    record_number: markedRecordNumber(row),
    field_name: [row.field_name, row.field_legal_description && `Legal (on file today): ${pdfSymbols(row.field_legal_description)}`].filter(Boolean).join('\n'),
    field_county: countyAndState(row),
    total_volume: volumeWithUnit(row),
  };
}

function formatWeather(w: LogbookRow['weather_conditions']): string {
  if (!w) return '';
  const parts: string[] = [];
  if (w.wind_speed != null) parts.push(`Wind: ${w.wind_speed} mph ${w.wind_direction || ''}`);
  if (w.temperature != null) parts.push(`${w.temperature}°F`);
  if (w.humidity != null) parts.push(`${w.humidity}% RH`);
  return parts.join(', ');
}

export default function LogbookReport() {
  const { toast } = useToast();
  const [tab, setTab] = useState<LogbookTab>('customer');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [entityId, setEntityId] = useState('');
  const [entities, setEntities] = useState<EntityOption[]>([]);
  const [load, setLoad] = useState<LogbookLoad | null>(null);
  // Only the newest logbook load, and the newest tab's picker list, may set state.
  const logbookLoadSeq = useRef(0);
  const entityLoadSeq = useRef(0);
  // The current tab's picker choices failed to load.
  const [entitiesFailed, setEntitiesFailed] = useState(false);
  const missingSelection = tab !== 'faa' && !entityId ? `Select a ${tab} and date range to view logbook` : undefined;
  const prompt = requiredDateRangePrompt(startDate, endDate, missingSelection);
  const canLoad = !prompt;
  const selectionKey = JSON.stringify([tab, entityId, startDate, endDate]);
  const currentLoad = load?.selectionKey === selectionKey ? load : null;
  const currentData = currentLoad && 'rows' in currentLoad ? currentLoad.rows : [];
  const canExport = currentData.length > 0;
  // By Field shows one field's acres, but volume and products are filed for the whole record, which can cover several fields (#3807).
  const wholeRecord = tab === 'field' ? ' (whole record)' : '';
  const isFarmTab = tab === 'customer';
  const fileScope = FILE_SCOPE[tab];

  // Load entity options when tab changes
  useEffect(() => {
    setEntities([]);
    setEntitiesFailed(false);
    // Every choice, page by page (customers and fields were capped at 500,
    // applicators at 200). Only the newest tab's list may fill the picker.
    const seq = ++entityLoadSeq.current;
    if (tab === 'faa') return;

    async function loadEntities() {
      if (tab === 'customer') {
        const { data: rows, error } = await fetchAllRows<{ id: string; farm_name: string }>((from, to) => supabase
          .from('customers')
          .select('id, farm_name', { count: 'exact' })
          .order('farm_name')
          .order('id')
          .range(from, to));
        if (seq !== entityLoadSeq.current) return;
        if (error) { toast('error', 'Failed to load customers'); setEntitiesFailed(true); return; }
        setEntities((rows || []).map((r) => ({ id: r.id, label: r.farm_name })));
      } else if (tab === 'applicator') {
        // PR-07 follow-up: profile_public_view exposes only id/full_name/role/is_active.
        const { data: rows, error } = await fetchAllRows<{ id: string | null; full_name: string | null }>((from, to) => supabase
          .from('profile_public_view')
          .select('id, full_name, role', { count: 'exact' })
          .in('role', ['applicator', 'admin', 'sales_rep'])
          .eq('is_active', true)
          .order('full_name')
          .order('id')
          .range(from, to));
        if (seq !== entityLoadSeq.current) return;
        if (error) { toast('error', 'Failed to load applicators'); setEntitiesFailed(true); return; }
        setEntities((rows || []).map((r) => ({ id: r.id ?? '', label: r.full_name ?? '' })));
      } else if (tab === 'field') {
        const { data: rows, error } = await fetchAllRows((from, to) => supabase
          .from('fields')
          .select('id, field_name, customer:customers(farm_name)', { count: 'exact' })
          .eq('is_active', true)
          .order('field_name')
          .order('id')
          .range(from, to));
        if (seq !== entityLoadSeq.current) return;
        if (error) { toast('error', 'Failed to load fields'); setEntitiesFailed(true); return; }
        // Supabase's inferred type for the embedded customer join doesn't narrow
        // cleanly, so assert the exact row shape we selected (no `any`).
        type FieldEntityRow = { id: string; field_name: string; customer: { farm_name: string } | null };
        setEntities(((rows || []) as unknown as FieldEntityRow[]).map((r) => ({ id: r.id, label: `${r.field_name} — ${r.customer?.farm_name || 'Unknown'}` })));
      }
    }
    loadEntities();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  // Each logbook is read page by page (the server cuts a function's rows off at
  // 1,000), sorted on the functions' own order (newest application first) and then
  // the unique record id. Only the newest load may set state, and a failed load
  // shows an error with no rows, never the previous logbook or a partial one.
  // Returns the rows it put on screen, or null when it failed or a newer load took over.
  const fetchLogbook = useCallback(async (): Promise<LogbookRow[] | null> => {
    const seq = ++logbookLoadSeq.current;
    setLoad(null);
    // PR-19 follow-up: per-branch literal rpc names so the assertRpcCoverage
    // regex can match each capture (it only counts string literals, not
    // variable references). Was a single `supabase.rpc(rpcName, ...)` call
    // with a computed name — assert was correctly placed but uncounted.
    const dateParams = { p_start_date: startDate, p_end_date: endDate };
    let result: { rows: LogbookRow[] } | { error: { message: string } };
    if (tab === 'customer') {
      const { data: rows, error } = await fetchAllRows((from, to) => supabase
        .rpc('get_logbook_by_customer', { p_customer_id: entityId, ...dateParams }, { count: 'exact' })
        .order('application_date', { ascending: false })
        .order('application_time', { ascending: false, nullsFirst: false })
        .order('record_id')
        .range(from, to));
      result = error ? { error } : { rows: assertRpcResult<LogbookRow[]>(rows, 'get_logbook_by_customer') };
    } else if (tab === 'applicator') {
      const { data: rows, error } = await fetchAllRows((from, to) => supabase
        .rpc('get_logbook_by_applicator', { p_applicator_id: entityId, ...dateParams }, { count: 'exact' })
        .order('application_date', { ascending: false })
        .order('application_time', { ascending: false, nullsFirst: false })
        .order('record_id')
        .range(from, to));
      result = error ? { error } : { rows: assertRpcResult<LogbookRow[]>(rows, 'get_logbook_by_applicator') };
    } else {
      const { data: rows, error } = await fetchAllRows((from, to) => supabase
        .rpc('get_logbook_by_field', { p_field_id: entityId, ...dateParams }, { count: 'exact' })
        .order('application_date', { ascending: false })
        .order('application_time', { ascending: false, nullsFirst: false })
        .order('record_id')
        .range(from, to));
      result = error ? { error } : { rows: assertRpcResult<LogbookRow[]>(rows, 'get_logbook_by_field') };
    }
    if (seq !== logbookLoadSeq.current) return null;
    if ('error' in result) {
      toast('error', `Failed to load logbook: ${result.error.message}`);
      setLoad({ selectionKey, failed: true });
      return null;
    }
    setLoad({ selectionKey, rows: result.rows });
    return result.rows;
  }, [tab, entityId, startDate, endDate, selectionKey, toast]);

  const fetchFAA = useCallback(async (): Promise<FAALogbookRow[] | null> => {
    const seq = ++logbookLoadSeq.current;
    setLoad(null);
    const { data: rows, error } = await fetchAllRows((from, to) => supabase
      .rpc('get_logbook_faa', { p_start_date: startDate, p_end_date: endDate }, { count: 'exact' })
      .order('application_date', { ascending: false })
      .order('application_time', { ascending: false, nullsFirst: false })
      .order('record_id')
      .range(from, to));
    if (seq !== logbookLoadSeq.current) return null;
    if (error) {
      toast('error', `Failed to load FAA logbook: ${error.message}`);
      setLoad({ selectionKey, failed: true });
      return null;
    }
    const faaRows = assertRpcResult<FAALogbookRow[]>(rows, 'get_logbook_faa');
    setLoad({ selectionKey, rows: faaRows });
    return faaRows;
  }, [startDate, endDate, selectionKey, toast]);

  // The logbook RPCs require both dates. Invalidate the old request even if the
  // new selection is incomplete and does not start another read.
  // A thrown read (not just a returned error) must not leave the table spinning.
  const reloadLogbook = useCallback((): Promise<LogbookRow[] | null> => {
    const seq = logbookLoadSeq.current + 1; // the fetch below takes this number
    return (tab === 'faa' ? fetchFAA() : fetchLogbook()).catch((err: unknown) => {
      if (seq !== logbookLoadSeq.current) return null;
      // Same as a returned error: a toast and a Sentry report, not only the Try again state (#3022).
      Sentry.captureException(err);
      toast('error', 'Failed to load logbook. Try again.');
      setLoad({ selectionKey, failed: true });
      return null;
    });
  }, [tab, fetchFAA, fetchLogbook, selectionKey, toast]);

  useEffect(() => {
    if (!canLoad) return;
    void reloadLogbook();
    return () => { logbookLoadSeq.current += 1; };
  }, [canLoad, reloadLogbook]);

  const handleDateChange = (s: string, e: string) => {
    setStartDate(s);
    setEndDate(e);
  };

  // Both exports read the logbook again first, so the file and the screen show the records as they are now, marks included.
  // A changed selection takes over the load, and then nothing is exported.
  const handleCSV = async () => {
    if (!canExport) return;
    const fresh = await reloadLogbook();
    if (!fresh?.length) return;
    const rows = fresh as unknown as Record<string, unknown>[];
    const dateColumn = { key: 'application_date', header: `Date (report period ${startDate} to ${endDate})`, format: fmtDateCSV };
    if (tab === 'faa') {
      exportToCSV(rows, [
        dateColumn,
        { key: 'record_number', header: 'Record #' },
        correctionStatusColumn,
        { key: 'customer_name', header: 'Customer' },
        { key: 'applicator_name', header: 'Pilot' },
        { key: 'faa_certificate', header: 'FAA Certificate' },
        { key: 'field_name', header: 'Field' },
        { key: 'field_legal_description', header: 'Legal description (on file today)' },
        { key: 'field_county', header: 'County / State', format: (_v, row) => countyAndState(row) },
        { key: 'total_acres', header: 'Acres', format: plainAmount },
        { key: 'vehicle_name', header: 'Aircraft' },
        { key: 'vehicle_registration', header: 'N-Number' },
        { key: 'product_data', header: 'Products', format: (v) => formatProducts(v as ApplicationProduct[]) },
      ], `faa_logbook`);
    } else {
      exportToCSV(rows, [
        dateColumn,
        { key: 'record_number', header: 'Record #' },
        correctionStatusColumn,
        { key: 'customer_name', header: 'Customer' },
        { key: 'applicator_name', header: 'Applicator' },
        { key: 'field_name', header: 'Field' },
        { key: 'field_legal_description', header: 'Legal description (on file today)' },
        { key: 'total_acres', header: `Acres${fileScope.acres}`, format: plainAmount },
        { key: 'total_volume', header: `Volume${fileScope.amounts}`, format: plainAmount },
        // Its own column, so the volumes stay numbers a spreadsheet can add.
        { key: 'total_volume_unit', header: 'Volume unit', format: (v, row) => (row.total_volume == null ? '' : String(v ?? '')) },
        { key: 'vehicle_name', header: 'Vehicle' },
        { key: 'product_data', header: `Products${fileScope.amounts}`, format: (v) => formatProducts(v as ApplicationProduct[]) },
        { key: 'weather_conditions', header: 'Weather', format: (v) => formatWeather(v as LogbookRow['weather_conditions']) },
      ], `logbook_by_${tab}`);
    }
    toast('success', 'Logbook exported to CSV');
  };

  // PDF export
  const handlePDF = async () => {
    if (!canExport) return;
    const fresh = await reloadLogbook();
    if (!fresh?.length) return;
    const pdfCols: ReportPdfColumn[] = tab === 'faa'
      ? [
          { header: 'Date', key: 'application_date' },
          { header: 'Record #', key: 'record_number' },
          { header: 'Customer', key: 'customer_name' },
          { header: 'Pilot', key: 'applicator_name' },
          { header: 'FAA Cert', key: 'faa_certificate' },
          { header: 'Field and legal description', key: 'field_name' },
          { header: 'County / State', key: 'field_county' },
          { header: 'Acres', key: 'total_acres', align: 'right', format: plainAmount },
          { header: 'Aircraft', key: 'vehicle_name' },
          { header: 'N-Number', key: 'vehicle_registration' },
          { header: 'Products', key: 'product_data', format: (v) => pdfProducts(v as ApplicationProduct[]) },
        ]
      : [
          { header: 'Date', key: 'application_date' },
          { header: 'Record #', key: 'record_number' },
          { header: 'Customer', key: 'customer_name' },
          { header: 'Applicator', key: 'applicator_name' },
          { header: 'Field and legal description', key: 'field_name' },
          { header: `Acres${fileScope.acres}`, key: 'total_acres', align: 'right', format: plainAmount },
          { header: `Volume${fileScope.amounts}`, key: 'total_volume', align: 'right' },
          { header: 'Vehicle', key: 'vehicle_name' },
          { header: `Products${fileScope.amounts}`, key: 'product_data', format: (v) => pdfProducts(v as ApplicationProduct[]) },
          { header: 'Weather', key: 'weather_conditions', format: (v) => formatWeather(v as LogbookRow['weather_conditions']) },
        ];

    const title = tab === 'faa' ? 'FAA Aerial Application Logbook' : `Application Logbook — By ${tab.charAt(0).toUpperCase() + tab.slice(1)}`;

    try {
      await downloadReportPdf({
        title,
        subtitle: entityId ? entities.find((e) => e.id === entityId)?.label : undefined,
        dateRange: { start: startDate, end: endDate },
        columns: pdfCols,
        data: fresh.map(pdfRow),
        orientation: 'landscape',
        footerNote: `${fresh.length} application records${isFarmTab ? `. ${FARM_PART_NOTE}` : ''}`,
      });
    } catch (err) {
      Sentry.captureException(err);
      toast('error', 'Could not create or download the PDF. Try again; if it keeps failing, export CSV instead.');
      return;
    }
    toast('success', 'Logbook PDF generated');
  };

  const tabs: { key: LogbookTab; label: string }[] = [
    { key: 'customer', label: 'By Customer' },
    { key: 'applicator', label: 'By Applicator' },
    { key: 'field', label: 'By Field' },
    { key: 'faa', label: 'FAA Aerial' },
  ];

  // Standard logbook columns
  const logbookCols: Column<LogbookRow>[] = [
    { key: 'application_date', header: 'Date', sortable: true, render: (r) => new Date(r.application_date + 'T00:00:00').toLocaleDateString() },
    { key: 'record_number', header: 'Record #', sortable: true, render: (r) => <RecordNumber record={r} className="font-medium text-nav-dark" /> },
    { key: 'customer_name', header: 'Customer', sortable: true },
    { key: 'applicator_name', header: 'Applicator', sortable: true, render: (r) => r.applicator_name || '-' },
    { key: 'field_name', header: 'Field', sortable: true, render: (r) => r.field_name || '-' },
    { key: 'total_acres', header: 'Acres', sortable: true, render: (r) => r.total_acres?.toLocaleString() || '-' },
    { key: 'total_volume', header: `Volume${wholeRecord}`, render: (r) => volumeWithUnit(r) || '-' },
    { key: 'vehicle_name', header: 'Vehicle', render: (r) => r.vehicle_name || '-' },
    { key: 'product_data', header: 'Products', render: (r) => {
      const prods = r.product_data as ApplicationProduct[];
      if (!prods || prods.length === 0) return '-';
      return (
        <div className="space-y-0.5">
          {prods.slice(0, 3).map((p, i) => (
            <div key={i} className="text-xs">
              {p.product_name}
              {p.is_rup && <Badge variant="error" className="ml-1 text-[10px]">RUP</Badge>}
            </div>
          ))}
          {prods.length > 3 && <div className="text-xs text-secondary">+{prods.length - 3} more</div>}
        </div>
      );
    }},
    { key: 'invoice_number', header: 'Invoice', render: (r) => r.invoice_number || <span className="text-secondary">—</span> },
  ];

  // FAA-specific columns
  const faaCols: Column<FAALogbookRow>[] = [
    { key: 'application_date', header: 'Date', sortable: true, render: (r) => new Date(r.application_date + 'T00:00:00').toLocaleDateString() },
    { key: 'record_number', header: 'Record #', sortable: true, render: (r) => <RecordNumber record={r} className="font-medium text-nav-dark" /> },
    { key: 'customer_name', header: 'Customer', sortable: true },
    { key: 'applicator_name', header: 'Pilot', sortable: true },
    { key: 'faa_certificate', header: 'FAA Cert', render: (r) => r.faa_certificate || '-' },
    { key: 'field_name', header: 'Field', sortable: true },
    { key: 'field_county', header: 'County / State', render: (r) => countyAndState(r) || '-' },
    { key: 'total_acres', header: 'Acres', sortable: true, render: (r) => r.total_acres?.toLocaleString() || '-' },
    { key: 'vehicle_name', header: 'Aircraft', render: (r) => r.vehicle_name || '-' },
    { key: 'vehicle_registration', header: 'N-Number', render: (r) => r.vehicle_registration || '-' },
    { key: 'product_data', header: 'Products', render: (r) => {
      const prods = r.product_data as ApplicationProduct[];
      if (!prods || prods.length === 0) return '-';
      return (
        <div className="space-y-0.5">
          {prods.map((p, i) => (
            <div key={i} className="text-xs">
              {p.product_name} — {p.epa_registration || 'No EPA'}
              {p.is_rup && <Badge variant="error" className="ml-1 text-[10px]">RUP</Badge>}
            </div>
          ))}
        </div>
      );
    }},
  ];

  const table = tab === 'faa'
    ? { columns: faaCols, emptyTitle: 'No aerial application records' }
    : { columns: logbookCols, emptyTitle: 'No application records' };

  return (
    <div className="space-y-4">
      {/* Sub-tab bar */}
      <div className="flex gap-1 bg-gray-100 p-1 rounded-lg w-fit">
        {tabs.map((t) => (
          <button
            key={t.key}
            onClick={() => {
              if (t.key === tab) return;
              setEntityId('');
              setTab(t.key);
            }}
            className={`px-4 py-2 text-sm font-medium rounded-md transition-colors ${
              tab === t.key ? 'bg-white text-nav-dark shadow-sm' : 'text-secondary hover:text-nav-dark'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <ReportShell
        onDateChange={handleDateChange}
        showAllTime={false}
        onExportCSV={canExport ? handleCSV : undefined}
        onExportPDF={canExport ? handlePDF : undefined}
        extraControls={
          tab !== 'faa' ? (
            <div>
              <label className="block text-xs font-medium text-secondary mb-1">
                {tab === 'customer' ? 'Customer' : tab === 'applicator' ? 'Applicator' : 'Field'}
              </label>
              <select
                value={entityId}
                onChange={(e) => setEntityId(e.target.value)}
                aria-label={`Select ${tab}`}
                className="px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green min-w-[200px]"
              >
                <option value="">— Select —</option>
                {entities.map((e) => (
                  <option key={e.id} value={e.id}>{e.label}</option>
                ))}
              </select>
              {/* An empty picker after a failed read must not look like "no choices". */}
              {entitiesFailed && (
                <p role="alert" className="mt-1 text-xs text-red-600">The choices could not be loaded. Reload the page to try again.</p>
              )}
            </div>
          ) : undefined
        }
      >
        <Card padding={false}>
          <div className="p-5">
            {/* Not "no records": a failed read must not look like an empty logbook. */}
            <DataTable
                data={currentData as unknown as Record<string, unknown>[]}
                columns={table.columns as unknown as Column<Record<string, unknown>>[]}
                emptyTitle={prompt ?? table.emptyTitle}
                loading={canLoad && currentLoad === null}
                loadError={!!currentLoad && 'failed' in currentLoad}
                onRetry={() => void reloadLogbook()}
              />
            {isFarmTab && canExport && <p className="mt-3 text-xs text-secondary">{FARM_PART_NOTE}</p>}
          </div>
        </Card>
      </ReportShell>
    </div>
  );
}
