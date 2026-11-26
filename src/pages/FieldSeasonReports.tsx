import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { Beaker, Download, Printer, Sprout } from 'lucide-react';
import Button from '../components/ui/Button';
import EmptyState, { LoadFailedState } from '../components/ui/EmptyState';
import PageHeader from '../components/ui/PageHeader';
import SectionCard from '../components/ui/SectionCard';
import { useToast } from '../components/ui/Toast';
import { Sentry } from '../lib/sentry';
import { exportToCSV } from '../lib/csvExport';
import { todayInBusinessTz } from '../lib/dateUtils';
import { loadBlendReport, loadSeasonAcresReport } from '../lib/fieldSeasonReportsApi';
import type { BlendReportRow, ReportReadResult, SeasonAcresReportRow } from '../lib/fieldSeasonReportsApi';
import { computeSeason } from '../utils/season';

type ReportTab = 'acres' | 'blend';
type LoadState = 'loading' | 'ready' | 'unavailable' | 'failed';
type ServiceOption = { id: string; label: string };
type SeasonCsvRow = Record<string, unknown> & {
  date: string;
  grower: string;
  field: string;
  acres: string;
  products: string;
  service: string;
  billedByCrx: string;
};
type BlendCsvRow = Record<string, unknown> & {
  date: string;
  rig: string;
  jobs: string;
  growers: string;
  product: string;
  amount: number;
  unit: string;
  source: string;
  linkedWorkCount: number;
};
type AcresTotal = { key: string | null; label: string; acresHundredths: bigint };

const REPORTS_UNAVAILABLE_MESSAGE = 'These reports are not available yet — waiting for the field database.';

function formatServiceName(row: SeasonAcresReportRow): string {
  if (row.applicationServiceId === null) return 'No service';
  if (!row.serviceName) return 'Service name unavailable';
  const vendor = row.outsideVendorName;
  if (!vendor || row.serviceName.includes(vendor)) return row.serviceName;
  return `${row.serviceName} ${vendor}`;
}

function formatAmount(amount: number): string {
  return amount.toLocaleString('en-US', { maximumFractionDigits: 4 });
}

function formatAcres(hundredths: bigint): string {
  const whole = hundredths / 100n;
  const fraction = (hundredths % 100n).toString().padStart(2, '0');
  return `${whole}.${fraction}`;
}

function formatProductList(row: SeasonAcresReportRow): string {
  return row.products.map((product) => `${product.name} ${formatAmount(product.amount)} ${product.unit}`).join(', ');
}

function dateOnly(value: string): string {
  return value.slice(0, 10);
}

function businessDateOnly(timestamp: string): string {
  return todayInBusinessTz(new Date(timestamp));
}

function blendSource(row: BlendReportRow): string {
  if (row.sourceVendorId === null) return 'CRX stock';
  return row.sourceVendorName || 'Vendor name unavailable';
}

function blendJobs(row: BlendReportRow): string {
  return row.jobs.map((job) => job.jobNumber || job.jobId).join(', ') || 'No work linked';
}

function blendGrowers(row: BlendReportRow): string {
  return [...new Set(row.jobs.map((job) => job.customerName))].join(', ') || 'No work linked';
}

function summarizeAcres(
  rows: SeasonAcresReportRow[],
  groupKey: (row: SeasonAcresReportRow) => string | null,
  label: (row: SeasonAcresReportRow) => string,
): AcresTotal[] {
  const totals = new Map<string | null, { label: string; acresHundredths: bigint }>();
  rows.forEach((row) => {
    const key = groupKey(row);
    const current = totals.get(key);
    totals.set(key, {
      label: current?.label ?? label(row),
      acresHundredths: (current?.acresHundredths ?? 0n) + row.acresHundredths,
    });
  });
  return [...totals.entries()]
    .map(([key, total]) => ({ key, ...total }))
    .sort((a, b) => a.label.localeCompare(b.label) || (a.key ?? '').localeCompare(b.key ?? ''));
}

function serviceOptions(rows: SeasonAcresReportRow[]): ServiceOption[] {
  const services = new Map<string, string>();
  rows.forEach((row) => {
    // First row's label wins, matching the service totals.
    if (row.applicationServiceId !== null && !services.has(row.applicationServiceId)) services.set(row.applicationServiceId, formatServiceName(row));
  });
  return [...services.entries()]
    .map(([id, label]) => ({ id, label }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

function serviceScopeName(choices: ServiceOption[], serviceId: string): string {
  const selected = choices.find((service) => service.id === serviceId);
  if (selected) return selected.label;
  return serviceId ? 'Selected service' : 'All services';
}

function SeasonAcresTable({ rows }: { rows: SeasonAcresReportRow[] }) {
  return (
    <div className="px-4 pb-4 sm:px-5">
      <table className="phone-stack w-full text-sm">
        <thead>
          <tr>
            <th scope="col">Date</th>
            <th scope="col">Grower</th>
            <th scope="col">Field</th>
            <th scope="col" className="text-right">Acres</th>
            <th scope="col">Products in tank</th>
            <th scope="col">Service</th>
            <th scope="col">Billed by CRX</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const products = formatProductList(row);
            const service = formatServiceName(row);
            const billed = row.billsCustomer ? 'Yes' : 'No';
            const spokenRow = `${dateOnly(row.sprayDate)} · ${row.customerName} · ${row.fieldName} · ${formatAcres(row.acresHundredths)} ac · ${products} · ${service} · billed: ${billed.toLowerCase()}`;
            return (
              <tr key={row.workEntryId} aria-label={spokenRow}>
                <td data-label="Date">{dateOnly(row.sprayDate)}</td>
                <td data-label="Grower"><span className="font-medium">{row.customerName}</span></td>
                <td data-label="Field">{row.fieldName}</td>
                <td data-label="Acres" className="text-right tabular-nums">{formatAcres(row.acresHundredths)} ac</td>
                <td data-label="Products in tank">{products || 'No product details'}</td>
                <td data-label="Service">{service}</td>
                <td data-label="Billed by CRX">{billed}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function AcresTotalsTable({ groupLabel, rows }: { groupLabel: string; rows: AcresTotal[] }) {
  return (
    <table className="phone-stack w-full text-sm">
      <thead>
        <tr><th scope="col">{groupLabel}</th><th scope="col" className="text-right">Acres</th></tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key ?? 'no-service'}>
            <td data-label={groupLabel}><span className="font-medium">{row.label}</span></td>
            <td data-label="Acres" className="text-right tabular-nums">{formatAcres(row.acresHundredths)} ac</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function SeasonAcresPanel({ rows }: { rows: SeasonAcresReportRow[] }) {
  const serviceTotals = summarizeAcres(rows, (row) => row.applicationServiceId, formatServiceName);
  const growerTotals = summarizeAcres(rows, (row) => row.customerId, (row) => row.customerName);
  const totalAcresHundredths = rows.reduce((total, row) => total + row.acresHundredths, 0n);
  return (
    <div className="space-y-5">
      <SectionCard id="season-acres-rows" icon={<Sprout className="h-5 w-5" />} title="Season acres">
        <div className="px-4 pt-4 text-sm text-secondary sm:px-5">
          {rows.length} work entr{rows.length === 1 ? 'y' : 'ies'} · {formatAcres(totalAcresHundredths)} ac total
        </div>
        <SeasonAcresTable rows={rows} />
      </SectionCard>
      <div className="grid gap-5 lg:grid-cols-2">
        <SectionCard id="season-acres-by-service" icon={<Sprout className="h-5 w-5" />} title="Totals by service">
          <div className="p-4 sm:p-5"><AcresTotalsTable groupLabel="Service" rows={serviceTotals} /></div>
        </SectionCard>
        <SectionCard id="season-acres-by-grower" icon={<Sprout className="h-5 w-5" />} title="Totals by grower">
          <div className="p-4 sm:p-5"><AcresTotalsTable groupLabel="Grower" rows={growerTotals} /></div>
        </SectionCard>
      </div>
    </div>
  );
}

function BlendTable({ rows }: { rows: BlendReportRow[] }) {
  return (
    <div className="px-4 pb-4 sm:px-5">
      <table className="phone-stack w-full text-sm">
        <thead>
          <tr>
            <th scope="col">Date</th>
            <th scope="col">Rig</th>
            <th scope="col">Job(s)</th>
            <th scope="col">Grower(s)</th>
            <th scope="col">Product</th>
            <th scope="col" className="text-right">Amount</th>
            <th scope="col">Sourced from</th>
            <th scope="col">Linked work</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const jobNames = blendJobs(row);
            const growers = blendGrowers(row);
            const date = businessDateOnly(row.confirmedAt);
            const source = blendSource(row);
            const spokenRow = `${date} · ${row.vehicleName || 'Rig not listed'} · ${jobNames} · ${growers} · ${row.productName} · ${formatAmount(row.amount)} ${row.unit} · sourced from ${source} · ${row.linkedWorkCount} linked work`;
            return (
              <tr
                key={row.loadInputId}
                aria-label={spokenRow}
                data-no-work={row.linkedWorkCount === 0 ? 'true' : 'false'}
                className={row.linkedWorkCount === 0 ? 'border-l-4 border-amber-500 bg-amber-50' : undefined}
              >
                <td data-label="Date">{date}</td>
                <td data-label="Rig">{row.vehicleName || 'Rig not listed'}</td>
                <td data-label="Job(s)">{jobNames}</td>
                <td data-label="Grower(s)">{growers}</td>
                <td data-label="Product"><span className="font-medium">{row.productName}</span></td>
                <td data-label="Amount" className="text-right tabular-nums">{formatAmount(row.amount)} {row.unit}</td>
                <td data-label="Sourced from">{source}</td>
                <td data-label="Linked work">
                  {row.linkedWorkCount === 0 ? <span className="font-semibold text-amber-800">0 · No work linked</span> : row.linkedWorkCount}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ReportSkeleton() {
  return (
    <div aria-label="Loading report" className="space-y-3 px-5 py-6">
      {[0, 1, 2, 3].map((row) => <div key={row} className="h-8 animate-pulse rounded bg-gray-100" />)}
    </div>
  );
}

function SkippedRowsWarning({ count }: { count: number }) {
  if (count <= 0) return null;
  return <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">{count} rows could not be read and are not in these totals — tell the office admin</p>;
}

function SeasonPanel({ state, rows, skippedCount, onRetry }: { state: LoadState; rows: SeasonAcresReportRow[]; skippedCount: number; onRetry: () => void }) {
  if (state === 'loading') return <ReportSkeleton />;
  if (state === 'unavailable') return <EmptyState title={REPORTS_UNAVAILABLE_MESSAGE} />;
  if (state === 'failed') return <LoadFailedState title="Season acres could not be loaded" onRetry={onRetry} />;
  if (rows.length === 0) return <div className="space-y-4"><SkippedRowsWarning count={skippedCount} /><EmptyState icon={<Sprout className="h-6 w-6" />} title="No season acres found" description="No sprayed work entries were returned for these filters." /></div>;
  return <div className="space-y-4"><SkippedRowsWarning count={skippedCount} /><SeasonAcresPanel rows={rows} /></div>;
}

function BlendPanel({ state, rows, skippedCount, onRetry }: { state: LoadState; rows: BlendReportRow[]; skippedCount: number; onRetry: () => void }) {
  if (state === 'loading') return <ReportSkeleton />;
  if (state === 'unavailable') return <EmptyState title={REPORTS_UNAVAILABLE_MESSAGE} />;
  if (state === 'failed') return <LoadFailedState title="The blend report could not be loaded" onRetry={onRetry} />;
  if (rows.length === 0) return <div className="space-y-4"><SkippedRowsWarning count={skippedCount} /><EmptyState icon={<Beaker className="h-6 w-6" />} title="No blend loads found" description="No loads were returned for this season and date range." /></div>;
  return (
    <div className="space-y-4">
      <SkippedRowsWarning count={skippedCount} />
      <SectionCard id="blend-report-rows" icon={<Beaker className="h-5 w-5" />} title="Blend">
        <div className="px-4 pt-4 text-sm text-secondary sm:px-5">One row per load, product and source. Shared loads list all linked jobs and growers once per row.</div>
        <BlendTable rows={rows} />
      </SectionCard>
    </div>
  );
}

function CurrentReportPanel(props: {
  seasonInputMatches: boolean;
  tab: ReportTab;
  currentState: LoadState;
  seasonRows: SeasonAcresReportRow[];
  seasonSkippedCount: number;
  blendRows: BlendReportRow[];
  blendSkippedCount: number;
  onRetry: () => void;
}) {
  const { seasonInputMatches, tab, currentState, seasonRows, seasonSkippedCount, blendRows, blendSkippedCount, onRetry } = props;
  if (!seasonInputMatches) return <p className="px-4 py-3 text-sm text-secondary">Enter a valid four-digit season to load its report.</p>;
  if (tab === 'acres') return <SeasonPanel state={currentState} rows={seasonRows} skippedCount={seasonSkippedCount} onRetry={onRetry} />;
  return <BlendPanel state={currentState} rows={blendRows} skippedCount={blendSkippedCount} onRetry={onRetry} />;
}

function toSeasonCsvRows(rows: SeasonAcresReportRow[]): SeasonCsvRow[] {
  return rows.map((row) => ({
    date: dateOnly(row.sprayDate),
    grower: row.customerName,
    field: row.fieldName,
    acres: formatAcres(row.acresHundredths),
    products: formatProductList(row),
    service: formatServiceName(row),
    billedByCrx: row.billsCustomer ? 'Yes' : 'No',
  }));
}

function toBlendCsvRows(rows: BlendReportRow[]): BlendCsvRow[] {
  return rows.map((row) => ({
    date: businessDateOnly(row.confirmedAt),
    rig: row.vehicleName || 'Rig not listed',
    jobs: blendJobs(row),
    growers: blendGrowers(row),
    product: row.productName,
    amount: row.amount,
    unit: row.unit,
    source: blendSource(row),
    linkedWorkCount: row.linkedWorkCount,
  }));
}

function filenameSlug(value: string): string {
  return value.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'service';
}

function exportSeasonCsv(rows: SeasonAcresReportRow[], season: number, serviceName: string): void {
  exportToCSV(toSeasonCsvRows(rows), [
    { key: 'date', header: 'Date' },
    { key: 'grower', header: 'Grower' },
    { key: 'field', header: 'Field' },
    { key: 'acres', header: 'Acres' },
    { key: 'products', header: 'Products in tank' },
    { key: 'service', header: 'Service' },
    { key: 'billedByCrx', header: 'Billed by CRX' },
  ], `season-acres-${season}-${filenameSlug(serviceName)}`);
}

function exportBlendCsv(rows: BlendReportRow[], season: number, fromDate: string, toDate: string): void {
  const dateRange = fromDate || toDate
    ? `-${fromDate ? `from-${fromDate}` : 'from-any'}-${toDate ? `to-${toDate}` : 'to-any'}`
    : '';
  exportToCSV(toBlendCsvRows(rows), [
    { key: 'date', header: 'Date' },
    { key: 'rig', header: 'Rig' },
    { key: 'jobs', header: 'Job(s)' },
    { key: 'growers', header: 'Grower(s)' },
    { key: 'product', header: 'Product' },
    { key: 'amount', header: 'Amount' },
    { key: 'unit', header: 'Unit' },
    { key: 'source', header: 'Sourced from' },
    { key: 'linkedWorkCount', header: 'Linked work count' },
  ], `blend-report-${season}${dateRange}`);
}

function reportRowCount(tab: ReportTab, acresRows: SeasonAcresReportRow[], blendRows: BlendReportRow[]): number {
  return tab === 'acres' ? acresRows.length : blendRows.length;
}

export default function FieldSeasonReports() {
  const { toast } = useToast();
  const [tab, setTab] = useState<ReportTab>('acres');
  const [season, setSeason] = useState(computeSeason);
  const [seasonInput, setSeasonInput] = useState(() => String(season));
  const [serviceId, setServiceId] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [retryVersion, setRetryVersion] = useState(0);
  const [seasonState, setSeasonState] = useState<LoadState>('loading');
  const [blendState, setBlendState] = useState<LoadState>('loading');
  const [seasonRows, setSeasonRows] = useState<SeasonAcresReportRow[]>([]);
  const [allSeasonRows, setAllSeasonRows] = useState<SeasonAcresReportRow[]>([]);
  const [seasonSkippedCount, setSeasonSkippedCount] = useState(0);
  const [blendRows, setBlendRows] = useState<BlendReportRow[]>([]);
  const [blendSkippedCount, setBlendSkippedCount] = useState(0);
  const [seasonLoadedKey, setSeasonLoadedKey] = useState<string | null>(null);
  const [blendLoadedKey, setBlendLoadedKey] = useState<string | null>(null);
  const seasonFilterKey = JSON.stringify([season, serviceId, retryVersion]);
  const blendFilterKey = JSON.stringify([season, fromDate, toDate, retryVersion]);

  useEffect(() => {
    if (tab !== 'acres') return undefined;
    let current = true;
    setSeasonState('loading');
    loadSeasonAcresReport(season, serviceId || null)
      .then((result: ReportReadResult<SeasonAcresReportRow>) => {
        if (!current) return;
        setSeasonRows(result.rows);
        setSeasonSkippedCount(result.skippedCount);
        if (!serviceId) setAllSeasonRows(result.rows);
        setSeasonState(result.status === 'available' ? 'ready' : 'unavailable');
        setSeasonLoadedKey(seasonFilterKey);
      })
      .catch((error: unknown) => {
        if (!current) return;
        Sentry.captureException(error, { tags: { source: 'fetch', action: 'load_field_season_acres_report' } });
        setSeasonState('failed');
        setSeasonSkippedCount(0);
        setSeasonLoadedKey(seasonFilterKey);
      });
    return () => { current = false; };
  }, [tab, season, serviceId, retryVersion, seasonFilterKey]);

  useEffect(() => {
    if (tab !== 'blend') return undefined;
    let current = true;
    setBlendState('loading');
    loadBlendReport(season, fromDate || null, toDate || null)
      .then((result: ReportReadResult<BlendReportRow>) => {
        if (!current) return;
        setBlendRows(result.rows);
        setBlendSkippedCount(result.skippedCount);
        setBlendState(result.status === 'available' ? 'ready' : 'unavailable');
        setBlendLoadedKey(blendFilterKey);
      })
      .catch((error: unknown) => {
        if (!current) return;
        Sentry.captureException(error, { tags: { source: 'fetch', action: 'load_field_blend_report' } });
        setBlendState('failed');
        setBlendSkippedCount(0);
        setBlendLoadedKey(blendFilterKey);
      });
    return () => { current = false; };
  }, [tab, season, fromDate, toDate, retryVersion, blendFilterKey]);

  const serviceChoices = useMemo(() => serviceOptions(allSeasonRows), [allSeasonRows]);
  const selectedServiceName = serviceScopeName(serviceChoices, serviceId);
  const currentState: LoadState = tab === 'acres'
    ? (seasonLoadedKey === seasonFilterKey ? seasonState : 'loading')
    : (blendLoadedKey === blendFilterKey ? blendState : 'loading');
  const currentCount = reportRowCount(tab, seasonRows, blendRows);
  const seasonInputMatches = seasonInput === String(season);
  const exportReady = currentState === 'ready' && currentCount > 0 && seasonInput === String(season);

  function downloadCsv(): void {
    if (tab === 'acres') exportSeasonCsv(seasonRows, season, selectedServiceName);
    else exportBlendCsv(blendRows, season, fromDate, toDate);
    toast('success', `${tab === 'acres' ? 'Season acres' : 'Blend'} CSV downloaded`);
  }

  function selectTab(nextTab: ReportTab): void {
    if (nextTab === tab) return;
    if (nextTab === 'acres') setSeasonState('loading');
    else setBlendState('loading');
    setTab(nextTab);
  }

  function updateSeason(value: string): void {
    setSeasonInput(value);
    if (!/^\d{4}$/.test(value)) return;
    const nextSeason = Number(value);
    if (!Number.isInteger(nextSeason) || nextSeason < 1900 || nextSeason > 2200) return;
    setSeason(nextSeason);
    setServiceId('');
    setAllSeasonRows([]);
  }

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number): void {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const nextIndex = (index + 1) % 2;
    const target = event.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="tab"]')[nextIndex];
    target?.focus();
    selectTab(nextIndex === 0 ? 'acres' : 'blend');
  }

  const retry = () => setRetryVersion((version) => version + 1);

  return (
    <div className="space-y-6">
      <style>{`
        .field-report-print-heading { display: none; }
        @media print {
          body * { visibility: hidden !important; }
          .field-season-report-print, .field-season-report-print * { visibility: visible !important; }
          .field-season-report-print { position: absolute !important; inset: 0 !important; width: 100% !important; padding: 0 !important; }
          .field-report-screen-controls { display: none !important; }
          .field-report-print-heading { display: block !important; margin-bottom: 1rem; }
          .field-season-report-print tr { break-inside: avoid; }
        }
      `}</style>
      <div className="field-season-report-print space-y-6">
        <div className="field-report-print-heading">
          <h1 className="text-2xl font-bold">{tab === 'acres' ? 'Season acres report' : 'Blend report'}</h1>
          <p className="text-sm">Season {season}
            {tab === 'acres' ? ` · Application service: ${selectedServiceName}` : ''}
            {tab === 'blend' && (fromDate || toDate) ? ` · Date range: ${fromDate || 'Any start'} to ${toDate || 'Any end'}` : ''}
          </p>
        </div>
        <PageHeader
          title="Field"
          accent="Reports"
          large
          subtitle="Review sprayed acres and blend loads by season. Cancelled jobs and closed unsprayed acres are excluded by the field database."
          actions={(
            <div className="field-report-screen-controls flex gap-2">
              <Button type="button" variant="secondary" icon={<Printer className="h-4 w-4" />} onClick={() => window.print()} disabled={!exportReady}>
                Print
              </Button>
              <Button type="button" variant="secondary" icon={<Download className="h-4 w-4" />} onClick={downloadCsv} disabled={!exportReady}>
                Download CSV
              </Button>
            </div>
          )}
        />

        <div className="field-report-screen-controls space-y-4">
          <div role="tablist" aria-label="Field reports" className="flex gap-2 border-b border-gray-200">
            <button type="button" id="field-season-report-tab-acres" role="tab" aria-controls="field-season-report-panel" aria-selected={tab === 'acres'} tabIndex={tab === 'acres' ? 0 : -1} onClick={() => selectTab('acres')} onKeyDown={(event) => handleTabKeyDown(event, 0)} className={`min-h-11 border-b-2 px-4 font-semibold ${tab === 'acres' ? 'border-crx-green text-crx-green' : 'border-transparent text-secondary hover:text-nav-dark'}`}>
              Season acres
            </button>
            <button type="button" id="field-season-report-tab-blend" role="tab" aria-controls="field-season-report-panel" aria-selected={tab === 'blend'} tabIndex={tab === 'blend' ? 0 : -1} onClick={() => selectTab('blend')} onKeyDown={(event) => handleTabKeyDown(event, 1)} className={`min-h-11 border-b-2 px-4 font-semibold ${tab === 'blend' ? 'border-crx-green text-crx-green' : 'border-transparent text-secondary hover:text-nav-dark'}`}>
              Blend
            </button>
          </div>

          <div className="flex flex-wrap items-end gap-4 rounded-lg border border-gray-200 bg-white p-4">
            <label className="flex flex-col gap-1 text-sm font-medium text-nav-dark">
              Season
              <input type="text" inputMode="numeric" value={seasonInput} onChange={(event) => updateSeason(event.target.value)} className="h-10 w-32 rounded-lg border border-gray-300 px-3" />
            </label>
            {tab === 'acres' ? (
              <label className="flex flex-col gap-1 text-sm font-medium text-nav-dark">
                Application service
                <select value={serviceId} onChange={(event) => setServiceId(event.target.value)} className="h-10 min-w-52 rounded-lg border border-gray-300 bg-white px-3">
                  <option value="">All services</option>
                  {serviceChoices.map((service) => <option key={service.id} value={service.id}>{service.label}</option>)}
                </select>
              </label>
            ) : (
              <>
                <label className="flex flex-col gap-1 text-sm font-medium text-nav-dark">
                  From
                  <input type="date" value={fromDate} max={toDate || undefined} onChange={(event) => setFromDate(event.target.value)} className="h-10 rounded-lg border border-gray-300 px-3" />
                </label>
                <label className="flex flex-col gap-1 text-sm font-medium text-nav-dark">
                  To
                  <input type="date" value={toDate} min={fromDate || undefined} onChange={(event) => setToDate(event.target.value)} className="h-10 rounded-lg border border-gray-300 px-3" />
                </label>
              </>
            )}
          </div>
        </div>

        <div id="field-season-report-panel" role="tabpanel" aria-labelledby={`field-season-report-tab-${tab}`}>
          <CurrentReportPanel
            seasonInputMatches={seasonInputMatches}
            tab={tab}
            currentState={currentState}
            seasonRows={seasonRows}
            seasonSkippedCount={seasonSkippedCount}
            blendRows={blendRows}
            blendSkippedCount={blendSkippedCount}
            onRetry={retry}
          />
        </div>
      </div>
    </div>
  );
}
