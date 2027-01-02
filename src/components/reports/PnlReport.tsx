import { useEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import Card from '../ui/Card';
import DataTable, { type Column } from '../ui/DataTable';
import PnlCommissionDetail from './PnlCommissionDetail';
import { formatExactUSD } from '../../lib/money';
import { COMMISSIONS_LINE } from '../../lib/pnlCommissionDetail';
import type { PnLRow } from '../../types';

interface PnlReportProps {
  /** The P&L loaded for exactly these dates; empty while they have none. */
  rows: PnLRow[];
  startDate: string;
  endDate: string;
  loading: boolean;
  /** Takes the P&L that came with the commission detail. Must keep its identity while the dates stay the same. */
  onFreshPnl: (rows: PnLRow[]) => void;
}

const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-crx-green focus-visible:ring-offset-2';

/** Bottom Line P&L: a card per line, the same lines as a table, and the entries behind Commissions. */
export default function PnlReport({ rows, startDate, endDate, loading, onFreshPnl }: PnlReportProps) {
  const [detailOpen, setDetailOpen] = useState(false);
  const card = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    // The dialog gives focus back to its opener. A table row opener is gone if the width changed to or from a phone's.
    if (wasOpen.current && !detailOpen && document.activeElement === document.body) card.current?.focus();
    wasOpen.current = detailOpen;
  }, [detailOpen]);
  const openDetail = { type: 'button' as const, 'aria-haspopup': 'dialog' as const, disabled: loading, onClick: () => setDetailOpen(true) };

  const figures = (row: PnLRow) => (
    <>
      <span className="mb-1 block text-xs text-secondary">{row.line_item}</span>
      <span className={`block break-words text-lg font-bold font-mono ${row.line_item === 'Net Profit' ? 'text-crx-green' : 'text-nav-dark'}`}>{formatExactUSD(row.amount)}</span>
      <span className="block text-xs text-secondary">{row.pct_of_revenue.toFixed(1)}% of revenue</span>
    </>
  );
  const viewDetails = <span className="inline-flex items-center gap-0.5 whitespace-nowrap font-medium text-crx-green underline underline-offset-2">View details<ChevronRight className="h-4 w-4" aria-hidden="true" /></span>;

  const columns: Column<PnLRow>[] = [
    {
      key: 'line_item', header: 'Line Item', render: (r) => (r.line_item === COMMISSIONS_LINE ? (
        <button {...openDetail} className={`inline-flex min-h-11 flex-wrap items-center gap-x-3 rounded text-left ${FOCUS} disabled:opacity-50`}>
          {r.line_item} <span className="text-sm">{viewDetails}</span>
        </button>
      ) : <span className={r.line_item === 'Net Profit' || r.line_item === 'Revenue' ? 'font-bold text-nav-dark' : ''}>{r.line_item}</span>),
    },
    { key: 'amount', header: 'Amount', render: (r) => <span className={`font-mono ${r.line_item === 'Net Profit' ? 'text-crx-green font-bold text-lg' : ''}`}>{formatExactUSD(r.amount)}</span> },
    { key: 'pct_of_revenue', header: '% of Revenue', render: (r) => `${r.pct_of_revenue.toFixed(1)}%` },
  ];

  const phoneRow = (r: PnLRow) => {
    const strong = r.line_item === 'Net Profit' || r.line_item === 'Revenue';
    const line = (
      <>
        <span className="min-w-0">
          <span className={`block ${strong ? 'font-bold' : ''} text-nav-dark`}>{r.line_item}</span>
          {r.line_item === COMMISSIONS_LINE && <span className="block text-sm">{viewDetails}</span>}
        </span>
        <span className="shrink-0 text-right">
          <span className={`block whitespace-nowrap font-mono ${r.line_item === 'Net Profit' ? 'text-lg font-bold text-crx-green' : 'text-nav-dark'}`}>{formatExactUSD(r.amount)}</span>
          <span className="block text-xs text-secondary">{r.pct_of_revenue.toFixed(1)}% of revenue</span>
        </span>
      </>
    );
    const layout = 'flex w-full items-center justify-between gap-3 px-4 py-3';
    return r.line_item === COMMISSIONS_LINE
      ? <button {...openDetail} className={`${layout} rounded text-left ${FOCUS} disabled:opacity-50`}>{line}</button>
      : <div className={layout}>{line}</div>;
  };

  return (
    <>
      {rows.length > 0 && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
          {rows.map((row) => (row.line_item === COMMISSIONS_LINE ? (
            <button key={row.line_item} ref={card} {...openDetail}
              className={`rounded-xl border border-crx-green/40 bg-white p-5 text-center shadow-card transition-shadow hover:border-crx-green hover:shadow-card-hover ${FOCUS} disabled:opacity-50`}>
              {figures(row)}
              <span className="mt-2 block text-sm">{viewDetails}</span>
            </button>
          ) : (
            <Card key={row.line_item}><div className="text-center">{figures(row)}</div></Card>
          )))}
        </div>
      )}
      <Card padding={false}>
        <div className="p-5">
          <DataTable data={rows as unknown as Record<string, unknown>[]} columns={columns as unknown as Column<Record<string, unknown>>[]} mobileRow={(row) => phoneRow(row as unknown as PnLRow)} emptyTitle="No P&L data" emptyDescription="Select a date range to generate P&L" loading={loading} />
        </div>
      </Card>
      {detailOpen && <PnlCommissionDetail startDate={startDate} endDate={endDate} shownPnl={rows} onClose={() => setDetailOpen(false)} onFreshPnl={onFreshPnl} />}
    </>
  );
}
