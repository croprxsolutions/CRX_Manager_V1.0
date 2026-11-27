import { useEffect, useMemo, useState } from 'react';
import { Beaker, Download, Printer, Sprout } from 'lucide-react';
import Button from '../components/ui/Button';
import EmptyState, { LoadFailedState } from '../components/ui/EmptyState';
import PageHeader from '../components/ui/PageHeader';
import SectionCard from '../components/ui/SectionCard';
import { useToast } from '../components/ui/Toast';
import { Sentry } from '../lib/sentry';
import { exportToCSV } from '../lib/csvExport';
import { loadBlendReport, loadSeasonAcresReport, reportDateRangeError, sumExactAcresToHundredths } from '../lib/fieldSeasonReportsApi';
import type { BlendReportJob, BlendReportRow, ReportReadResult, SeasonAcresReportRow } from '../lib/fieldSeasonReportsApi';
import { businessDateOnly, businessDateTime, businessTimeOnly, growerDisplayNames } from '../lib/fieldSeasonReportFormatting';
import { computeSeason } from '../utils/season';
import FieldSeasonReportControls, { type ServiceOption } from '../components/reports/FieldSeasonReportControls';

type ReportTab = 'acres' | 'blend';
type LoadState = 'loading' | 'ready' | 'unavailable' | 'failed';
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
  confirmed: string;
  rig: string;
  jobs: string;
  growers: string;
  product: string;
  amount: number;
  unit: string;
  source: string;
  linkedWorkCount: number;
  linkedWork: string;
};
type AcresTotal = { key: string | null; label: string; acresHundredths: bigint };

const REPORTS_UNAVAILABLE_MESSAGE = 'These reports are not available yet — waiting for the field database.';

function formatServiceName(row: SeasonAcresReportRow): string {
  if (row.applicationServiceId === null) return 'No service';
  const name = row.serviceName || 'Service name unavailable';
  const vendor = row.outsideVendorId === null ? 'CRX' : row.outsideVendorName || 'Vendor name unavailable';
  return `${name} · ${vendor}`;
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

function blendSource(row: BlendReportRow): string {
  if (row.sourceVendorId === null) return 'CRX stock';
  return row.sourceVendorName || 'Vendor name unavailable';
}

function blendJobs(row: BlendReportRow): string {
  return row.jobs.map((job) => job.jobNumber || job.jobId).join(', ') || 'No work linked';
}

function blendGrowers(row: BlendReportRow): string {
  const growersByCustomer = new Map<string, BlendReportJob>();
  row.jobs.forEach((job) => {
    if (!growersByCustomer.has(job.customerId)) growersByCustomer.set(job.customerId, job);
  });
  const growers = [...growersByCustomer.values()];
  const nameCounts = new Map<string, number>();
  growers.forEach((job) => nameCounts.set(job.customerName, (nameCounts.get(job.customerName) ?? 0) + 1));
  return growers.map((job) => (nameCounts.get(job.customerName) ?? 0) > 1
    ? `${job.customerName} [${job.jobNumber || job.jobId}]`
    : job.customerName).join(', ') || 'No work linked';
}

function blendLinkedWork(row: BlendReportRow): string {
  return row.linkedWork
    .map((entry) => `${entry.fieldName ?? 'Field not assigned yet'} (${entry.sprayDate})`)
    .join('; ') || 'No linked entries';
}

function summarizeAcres(
  rows: SeasonAcresReportRow[],
  groupKey: (row: SeasonAcresReportRow) => string | null,
  label: (row: SeasonAcresReportRow) => string,
): AcresTotal[] {
  const totals = new Map<string | null, { label: string; acres: Array<number | string> }>();
  rows.forEach((row) => {
    const key = groupKey(row);
    const current = totals.get(key);
    if (current) current.acres.push(row.acres);
    else totals.set(key, { label: label(row), acres: [row.acres] });
  });
  return [...totals.entries()]
    .map(([key, total]) => ({ key, label: total.label, acresHundredths: sumExactAcresToHundredths(total.acres) }))
    .sort((a, b) => a.label.localeCompare(b.label) || (a.key ?? '').localeCompare(b.key ?? ''));
}

function servicePairKey(applicationServiceId: string, outsideVendorId: string | null): string {
  return JSON.stringify([applicationServiceId, outsideVendorId]);
}

function shortId(value: string): string {
  return value.replace(/-/g, '').slice(-6) || value.slice(-6);
}

function serviceOptions(rows: SeasonAcresReportRow[]): ServiceOption[] {
  const services = new Map<string, Omit<ServiceOption, 'label'> & { baseLabel: string }>();
  rows.forEach((row) => {
    if (row.applicationServiceId === null) return;
    const key = servicePairKey(row.applicationServiceId, row.outsideVendorId);
    if (services.has(key)) return;
    const vendor = row.outsideVendorId === null ? 'CRX' : row.outsideVendorName || 'Vendor name unavailable';
    const name = row.serviceName || 'Service name unavailable';
    services.set(key, {
      key,
      id: row.applicationServiceId,
      outsideVendorId: row.outsideVendorId,
      baseLabel: `${name} · ${vendor}`,
    });
  });
  const options = [...services.values()];
  const baseLabelCounts = new Map<string, number>();
  options.forEach((option) => baseLabelCounts.set(option.baseLabel, (baseLabelCounts.get(option.baseLabel) ?? 0) + 1));
  const labeled = options.map((option): ServiceOption => ({
    key: option.key,
    id: option.id,
    outsideVendorId: option.outsideVendorId,
    label: (baseLabelCounts.get(option.baseLabel) ?? 0) > 1
      ? `${option.baseLabel} · ${option.outsideVendorId ? shortId(option.outsideVendorId) : 'CRX'}-${shortId(option.id)}`
      : option.baseLabel,
  }));
  const labelCounts = new Map<string, number>();
  labeled.forEach((option) => labelCounts.set(option.label, (labelCounts.get(option.label) ?? 0) + 1));
  return labeled
    .map((option) => (labelCounts.get(option.label) ?? 0) > 1
      ? { ...option, label: `${option.label} · ${option.outsideVendorId ?? 'crx'}-${option.id}` }
      : option)
    .sort((a, b) => a.label.localeCompare(b.label));
}

function serviceScopeName(choices: ServiceOption[], serviceKey: string): string {
  const selected = choices.find((service) => service.key === serviceKey);
  if (selected) return selected.label;
  return serviceKey ? 'Selected service' : 'All services';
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
                <td data-label="Field">
                  {row.fieldName}
                  {row.fieldId === null && row.note ? <span className="text-secondary print:hidden"> · {row.note}</span> : null}
                </td>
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
  const serviceLabels = new Map(serviceOptions(rows).map((service) => [service.key, service.label]));
  const serviceTotals = summarizeAcres(
    rows,
    (row) => row.applicationServiceId === null ? null : servicePairKey(row.applicationServiceId, row.outsideVendorId),
    (row) => row.applicationServiceId === null
      ? formatServiceName(row)
      : serviceLabels.get(servicePairKey(row.applicationServiceId, row.outsideVendorId)) ?? formatServiceName(row),
  );
  const growerNames = growerDisplayNames(rows);
  const growerTotals = summarizeAcres(rows, (row) => row.customerId, (row) => growerNames.get(row.customerId) ?? row.customerName);
  const totalAcresHundredths = sumExactAcresToHundredths(rows.map((row) => row.acres));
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
    <div className="overflow-x-auto px-4 pb-4 sm:px-5">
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
            <th scope="col">Linked entries</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const jobNames = blendJobs(row);
            const growers = blendGrowers(row);
            const hasNoLinkedWork = row.linkedWork.length === 0;
            const date = businessDateOnly(row.confirmedAt);
            const time = businessTimeOnly(row.confirmedAt);
            const source = blendSource(row);
            const linkedWork = blendLinkedWork(row);
            const spokenRow = `${date} ${time} · ${row.vehicleName || 'Rig not listed'} · ${jobNames} · ${growers} · ${row.productName} · ${formatAmount(row.amount)} ${row.unit} · sourced from ${source} · ${row.linkedWorkCount} linked work · ${linkedWork}`;
            return (
              <tr
                key={row.loadInputId}
                aria-label={spokenRow}
                data-no-work={hasNoLinkedWork ? 'true' : 'false'}
                className={hasNoLinkedWork ? 'border-l-4 border-amber-500 bg-amber-50' : undefined}
              >
                <td data-label="Date">{date} {time}</td>
                <td data-label="Rig">{row.vehicleName || 'Rig not listed'}</td>
                <td data-label="Job(s)">{jobNames}</td>
                <td data-label="Grower(s)">{growers}</td>
                <td data-label="Product"><span className="font-medium">{row.productName}</span></td>
                <td data-label="Amount" className="text-right tabular-nums">{formatAmount(row.amount)} {row.unit}</td>
                <td data-label="Sourced from">{source}</td>
                <td data-label="Linked work">
                  {hasNoLinkedWork ? <span className="font-semibold text-amber-800">0 · No work linked</span> : row.linkedWorkCount}
                </td>
                <td data-label="Linked entries">{linkedWork}</td>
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
  dateRangeError: string | null;
  tab: ReportTab;
  currentState: LoadState;
  seasonRows: SeasonAcresReportRow[];
  seasonSkippedCount: number;
  blendRows: BlendReportRow[];
  blendSkippedCount: number;
  onRetry: () => void;
}) {
  const { seasonInputMatches, dateRangeError, tab, currentState, seasonRows, seasonSkippedCount, blendRows, blendSkippedCount, onRetry } = props;
  if (!seasonInputMatches) return <p className="px-4 py-3 text-sm text-secondary">Enter a valid four-digit season to load its report.</p>;
  if (tab === 'blend' && dateRangeError) return <p role="status" className="px-4 py-3 text-sm text-secondary">{dateRangeError}</p>;
  if (tab === 'acres') return <SeasonPanel state={currentState} rows={seasonRows} skippedCount={seasonSkippedCount} onRetry={onRetry} />;
  return <BlendPanel state={currentState} rows={blendRows} skippedCount={blendSkippedCount} onRetry={onRetry} />;
}

function toSeasonCsvRows(rows: SeasonAcresReportRow[]): SeasonCsvRow[] {
  const csvRows = rows.map((row) => ({
    date: dateOnly(row.sprayDate),
    grower: row.customerName,
    field: row.fieldName,
    acres: String(row.acres),
    products: formatProductList(row),
    service: formatServiceName(row),
    billedByCrx: row.billsCustomer ? 'Yes' : 'No',
  }));
  csvRows.push({
    date: 'Total',
    grower: '',
    field: '',
    acres: formatAcres(sumExactAcresToHundredths(rows.map((row) => row.acres))),
    products: '',
    service: '',
    billedByCrx: '',
  });
  return csvRows;
}

function toBlendCsvRows(rows: BlendReportRow[]): BlendCsvRow[] {
  return rows.map((row) => ({
    date: businessDateOnly(row.confirmedAt),
    confirmed: businessDateTime(row.confirmedAt),
    rig: row.vehicleName || 'Rig not listed',
    jobs: blendJobs(row),
    growers: blendGrowers(row),
    product: row.productName,
    amount: row.amount,
    unit: row.unit,
    source: blendSource(row),
    linkedWorkCount: row.linkedWorkCount,
    linkedWork: blendLinkedWork(row),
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
    { key: 'confirmed', header: 'Confirmed' },
    { key: 'rig', header: 'Rig' },
    { key: 'jobs', header: 'Job(s)' },
    { key: 'growers', header: 'Grower(s)' },
    { key: 'product', header: 'Product' },
    { key: 'amount', header: 'Amount' },
    { key: 'unit', header: 'Unit' },
    { key: 'source', header: 'Sourced from' },
    { key: 'linkedWorkCount', header: 'Linked work count' },
    { key: 'linkedWork', header: 'Linked entries' },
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
  const [serviceKey, setServiceKey] = useState('');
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
  const seasonFilterKey = JSON.stringify([season, serviceKey, retryVersion]);
  const blendFilterKey = JSON.stringify([season, fromDate, toDate, retryVersion]);
  const blendDateRangeError = reportDateRangeError(fromDate, toDate);
  const serviceChoices = useMemo(() => serviceOptions(allSeasonRows), [allSeasonRows]);
  const selectedService = serviceChoices.find((service) => service.key === serviceKey) ?? null;

  useEffect(() => {
    if (tab !== 'acres') return undefined;
    let current = true;
    setSeasonState('loading');
    loadSeasonAcresReport(season, selectedService?.id ?? null)
      .then((result: ReportReadResult<SeasonAcresReportRow>) => {
        if (!current) return;
        const rows = selectedService
          ? result.rows.filter((row) => row.applicationServiceId === selectedService.id && row.outsideVendorId === selectedService.outsideVendorId)
          : result.rows;
        setSeasonRows(rows);
        setSeasonSkippedCount(result.skippedCount);
        if (!selectedService) setAllSeasonRows(result.rows);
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
  }, [tab, season, serviceKey, retryVersion, seasonFilterKey, selectedService]);

  useEffect(() => {
    if (tab !== 'blend' || blendDateRangeError) return undefined;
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
  }, [tab, season, fromDate, toDate, retryVersion, blendFilterKey, blendDateRangeError]);

  const selectedServiceName = serviceScopeName(serviceChoices, serviceKey);
  const currentState: LoadState = tab === 'acres'
    ? (seasonLoadedKey === seasonFilterKey ? seasonState : 'loading')
    : (blendLoadedKey === blendFilterKey ? blendState : 'loading');
  const currentCount = reportRowCount(tab, seasonRows, blendRows);
  const seasonInputMatches = seasonInput === String(season);
  const currentSkippedCount = tab === 'acres' ? seasonSkippedCount : blendSkippedCount;
  const exportReady = currentState === 'ready' && currentCount > 0 && seasonInputMatches && currentSkippedCount === 0;
  const skippedExportReason = currentSkippedCount > 0
    ? `${currentSkippedCount} rows could not be read — the export would be incomplete. Reload or report it.`
    : null;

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
    setServiceKey('');
    if (nextSeason !== season) setAllSeasonRows([]);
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
            <div className="field-report-screen-controls flex flex-wrap items-center gap-2">
              <Button type="button" variant="secondary" icon={<Printer className="h-4 w-4" />} onClick={() => window.print()} disabled={!exportReady}>
                Print
              </Button>
              <Button type="button" variant="secondary" icon={<Download className="h-4 w-4" />} onClick={downloadCsv} disabled={!exportReady} aria-describedby={skippedExportReason ? 'field-season-export-blocked-reason' : undefined}>
                Download CSV
              </Button>
              {skippedExportReason && <p id="field-season-export-blocked-reason" role="status" className="max-w-xs text-sm text-secondary">{skippedExportReason}</p>}
            </div>
          )}
        />

        <FieldSeasonReportControls
          tab={tab}
          seasonInput={seasonInput}
          serviceKey={serviceKey}
          serviceChoices={serviceChoices}
          fromDate={fromDate}
          toDate={toDate}
          dateError={blendDateRangeError}
          onSeasonChange={updateSeason}
          onServiceChange={setServiceKey}
          onFromDateChange={setFromDate}
          onToDateChange={setToDate}
          onSelectTab={selectTab}
        />

        <div id="field-season-report-panel" role="tabpanel" aria-labelledby={`field-season-report-tab-${tab}`}>
          <CurrentReportPanel
            seasonInputMatches={seasonInputMatches}
            dateRangeError={blendDateRangeError}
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
