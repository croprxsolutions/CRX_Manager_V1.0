// What every report on the Season Reports page has: load states, the lines table, Print and the CSV download.
import { useEffect, useState, type ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { Download, Printer } from 'lucide-react';
import Button from '../ui/Button';
import Card from '../ui/Card';
import DataTable, { type Column } from '../ui/DataTable';
import EmptyState, { LoadFailedState } from '../ui/EmptyState';
import SectionCard from '../ui/SectionCard';
import type { LoadState } from '../../hooks/useLoad';
import { exportToCSV } from '../../lib/csvExport';
import type { FieldReport } from '../../lib/fieldSeasonReportsApi';
import type { ReportColumn } from '../../lib/fieldSeasonReportFormatting';

interface FieldReportFrameProps<T> {
  title: string;
  icon: ReactNode;
  /** The season, service and date pickers. */
  controls: ReactNode;
  state: LoadState<FieldReport<T>>;
  onRetry: () => void;
  /** The lines to show, print and export. */
  rows: T[];
  columns: ReportColumn<T>[];
  /** Screen-only drawing for a column that needs more than its text. */
  renderers?: Record<string, (row: T) => ReactNode>;
  phoneRow: (row: T) => ReactNode;
  /** One line on what the rows add up to. */
  summary: string;
  /** What was picked, for the print heading, the CSV and its file name. */
  scope: string;
  /** What the rows leave out, on screen and in print. Shown even when there are no rows. The prefix keeps ids unique. */
  leftOut?: (idPrefix: string) => ReactNode;
  /** Totals, on screen and in print. */
  totals?: (idPrefix: string) => ReactNode;
  /** Limits of the report, in plain words. */
  notes: string[];
  empty: { title: string; description: string };
  /** CSV lines under the rows, before the notes. */
  csvExtraLines?: Record<string, string>[];
}

// The print copy is built only while printing (Print, or the browser's own print).
function usePrinting() {
  const [printing, setPrinting] = useState(false);
  useEffect(() => {
    const before = () => flushSync(() => setPrinting(true));
    const after = () => setPrinting(false);
    window.addEventListener('beforeprint', before);
    window.addEventListener('afterprint', after);
    return () => { window.removeEventListener('beforeprint', before); window.removeEventListener('afterprint', after); };
  }, []);
  return printing;
}

/** Others can log work while the page is open, so a copy says how old its figures are. */
const readText = (state: LoadState<FieldReport<unknown>>) =>
  (state.status === 'loaded' ? `Figures read ${state.data.readAt.toLocaleString('en-US', { dateStyle: 'short', timeStyle: 'short' })}` : '');

const align = (column: { right?: boolean }) => (column.right ? 'text-right tabular-nums' : '');

function PrintCopy<T>({ state, title, scope, summary, leftOut, totals, notes, columns: all, rows }: FieldReportFrameProps<T>) {
  const columns = all.filter((c) => !c.csvOnly);
  return createPortal(
    <div className="crx-print-report hidden print:block text-[10px] text-black">
      <div className="mb-2 flex justify-between border-b border-black pb-1">
        <strong className="text-sm">{title}</strong>
        <span>Crop Rx Solutions · printed {new Date().toLocaleDateString('en-US')}</span>
      </div>
      <p className="mb-2">{scope} · {summary} · {readText(state)}</p>
      <div className="space-y-2">{totals?.('print-')}{leftOut?.('print-')}</div>
      <table className="my-2 w-full border-collapse">
        <thead>
          <tr className="border-b border-black text-left">{columns.map((c) => <th key={c.key} className={`pr-2 ${align(c)}`}>{c.header}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className="border-b border-gray-300 align-top">{columns.map((c) => <td key={c.key} className={`pr-2 ${align(c)}`}>{c.text(row)}</td>)}</tr>
          ))}
        </tbody>
      </table>
      <ul className="list-disc pl-4">{notes.map((note) => <li key={note}>{note}</li>)}</ul>
    </div>,
    document.body,
  );
}

function downloadCsv<T>({ state, title, scope, columns, rows, notes, csvExtraLines = [] }: FieldReportFrameProps<T>) {
  const lines = [
    ...rows.map((row) => Object.fromEntries(columns.map((c) => [c.key, (c.csv ?? c.text)(row)]))),
    ...csvExtraLines,
    {},
    ...[`${title} · ${scope} · ${readText(state)}`, 'How to read these numbers', ...notes].map((note) => ({ [columns[0].key]: note })),
  ];
  exportToCSV(lines, columns.map(({ key, header }) => ({ key, header })), `${title} ${scope}`.toLowerCase().replace(/[^a-z0-9]+/g, '_'));
}

function Notes({ notes }: { notes: string[] }) {
  return (
    <Card>
      <h2 className="font-heading text-lg font-bold text-nav-dark">How to read these numbers</h2>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-secondary">{notes.map((note) => <li key={note}>{note}</li>)}</ul>
    </Card>
  );
}

function LoadedReport<T>(props: FieldReportFrameProps<T>) {
  const { state, title, icon, rows, columns, renderers, phoneRow, summary, leftOut, totals, notes, empty } = props;
  // The notes stay on an empty report: they say what is left out, which may be why it is empty.
  if (rows.length === 0) return <>{leftOut && totals?.('')}{leftOut?.('')}<Card><EmptyState icon={icon} title={empty.title} description={empty.description} /><p className="text-center text-sm text-secondary">{readText(state)}</p></Card><Notes notes={notes} /></>;
  const tableColumns = columns.filter((c) => !c.csvOnly).map((c): Column<Record<string, unknown>> => ({
    key: c.key, header: c.header, className: align(c), render: (row) => (renderers?.[c.key] ?? c.text)(row as T),
  }));
  return (
    <>
      {totals?.('')}
      {leftOut?.('')}
      <Notes notes={notes} />
      <SectionCard id="field-report-lines" icon={icon} title={title}>
        <div className="space-y-3 p-4 sm:p-5">
          <p className="text-sm font-semibold text-nav-dark">{summary}</p>
          <p className="text-sm text-secondary">{readText(state)}</p>
          <DataTable data={rows as Record<string, unknown>[]} columns={tableColumns} mobileRow={(row) => phoneRow(row as T)} />
        </div>
      </SectionCard>
    </>
  );
}

function ReportBody<T>(props: FieldReportFrameProps<T>) {
  const { state, title, onRetry } = props;
  if (state.status === 'idle') return null;
  if (state.status === 'loading') return <Card><p role="status" className="py-8 text-center text-sm text-secondary">Loading {title.toLowerCase()}…</p></Card>;
  if (state.status === 'failed') return <Card><LoadFailedState title={`${title} could not be loaded`} onRetry={onRetry} /></Card>;
  if (state.data.denied) {
    return <Card><EmptyState title="Your login can't see this report" description="It needs the Job Schedule page. An admin can turn that page on for you in Settings." /></Card>;
  }
  return <LoadedReport {...props} />;
}

export default function FieldReportFrame<T>(props: FieldReportFrameProps<T>) {
  const { controls, state, rows, leftOut } = props;
  const printing = usePrinting();
  const ready = state.status === 'loaded' && (rows.length > 0 || !!leftOut);
  return (
    <div className="space-y-4">
      <Card>
        <div className="flex flex-wrap items-start gap-3">
          {controls}
          <div className="flex gap-2 md:ml-auto md:mt-6">
            <Button variant="secondary" showChevron={false} icon={<Printer className="h-4 w-4" />} disabled={!ready} onClick={() => window.print()}>Print</Button>
            <Button variant="secondary" showChevron={false} icon={<Download className="h-4 w-4" />} disabled={!ready} onClick={() => downloadCsv(props)}>Download CSV</Button>
          </div>
        </div>
      </Card>
      <ReportBody {...props} />
      {ready && printing && <PrintCopy {...props} />}
    </div>
  );
}
