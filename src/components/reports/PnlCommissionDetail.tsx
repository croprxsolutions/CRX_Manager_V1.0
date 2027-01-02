import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Link } from 'react-router-dom';
import Badge, { type BadgeVariant } from '../ui/Badge';
import Button from '../ui/Button';
import DataTable, { type Column } from '../ui/DataTable';
import { LoadFailedState } from '../ui/EmptyState';
import Modal from '../ui/Modal';
import { useIsPhone } from '../../hooks/useIsPhone';
import { supabase, assertRpcResult } from '../../lib/db';
import { formatExactCents } from '../../lib/money';
import { dayAt, entryLabel, readPnlCommissionDetail, searchEntries, sumCents, type PnlCommissionDetail as Detail, type PnlCommissionEntry } from '../../lib/pnlCommissionDetail';
import { Sentry } from '../../lib/sentry';
import { toSentryError } from '../../lib/sentryError';
import type { PnLRow } from '../../types';

const PAGE = 200;
const SEARCH_FROM = 10;
const LINK = 'text-crx-green font-medium underline underline-offset-2 hover:text-crx-green-hover rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-crx-green';
const money = (cents: number | bigint) => formatExactCents(BigInt(cents));
const day = (date: string) => dayAt(date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const LABEL_TONE: Record<ReturnType<typeof entryLabel>, BadgeVariant> = { Earned: 'default', 'Taken back': 'warning', 'Given back': 'info' };

/** The same lines with other amounts. */
const differs = (rows: PnLRow[], others: PnLRow[]) => rows.some((row) => others.find((o) => o.line_item === row.line_item)?.amount !== row.amount);

/**
 * Tab from a place that only holds focus (its button went away) when nothing after it can take focus: on to the
 * dialog's first control. Left alone, the browser would move focus out of the dialog.
 */
function keepTabInside(e: KeyboardEvent<HTMLElement>) {
  const from = e.target as HTMLElement;
  if (e.key !== 'Tab' || e.shiftKey || from.tabIndex !== -1) return;
  const stops = Array.from(from.closest('[role="dialog"]')?.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), input:not(:disabled)') ?? []);
  if (stops.length === 0 || stops.some((stop) => from.compareDocumentPosition(stop) & Node.DOCUMENT_POSITION_FOLLOWING)) return;
  e.preventDefault();
  e.stopPropagation();
  stops[0].focus();
}

const EntryBadge = ({ entry }: { entry: PnlCommissionEntry }) => {
  const label = entryLabel(entry);
  return <Badge variant={LABEL_TONE[label]} normalCase>{label}</Badge>;
};

/** Opens in a new tab, so the report and its dates stay as they are. */
function RecordLink({ to, children }: { to: string; children: string }) {
  return <Link to={to} target="_blank" rel="noopener noreferrer" className={`${LINK} max-xl:inline-flex max-xl:min-h-11 max-xl:items-center`}>{children}<span className="sr-only"> (opens in a new tab)</span></Link>;
}

function Source({ entry }: { entry: PnlCommissionEntry }) {
  return (
    <span className="inline-flex flex-wrap gap-x-3">
      {entry.order_id && <RecordLink to={`/orders/${entry.order_id}`}>{entry.order_number ?? 'Order'}</RecordLink>}
      {entry.job_id && <RecordLink to={`/jobs/${entry.job_id}`}>{entry.job_number ?? 'Job'}</RecordLink>}
      {!entry.order_id && !entry.job_id && '-'}
    </span>
  );
}

function Invoices({ entry }: { entry: PnlCommissionEntry }) {
  if (entry.invoices.length === 0) return <>-</>;
  const base = entry.job_id ? '/field-invoices' : '/invoices';
  return (
    <span className="inline-flex flex-wrap gap-x-3">
      {entry.invoices.map((i) => <RecordLink key={i.id} to={`${base}/${i.id}`}>{i.number ?? 'Invoice'}</RecordLink>)}
    </span>
  );
}

const columns: Column<PnlCommissionEntry>[] = [
  { key: 'date', header: 'Date', className: 'whitespace-nowrap', render: (e) => day(e.date) },
  { key: 'rep', header: 'Rep', render: (e) => e.rep ?? 'Rep unavailable' },
  { key: 'kind', header: 'Type', className: 'whitespace-nowrap', render: (e) => <EntryBadge entry={e} /> },
  { key: 'order_number', header: 'Order or job', render: (e) => <Source entry={e} /> },
  { key: 'invoices', header: 'Invoice', render: (e) => <Invoices entry={e} /> },
  { key: 'amount_cents', header: 'Amount', className: 'text-right tabular-nums whitespace-nowrap', render: (e) => money(e.amount_cents) },
];

const phoneRow = (e: PnlCommissionEntry) => (
  <div className="px-4 py-3">
    <div className="flex items-start justify-between gap-3">
      <span className="min-w-0 break-words font-medium text-nav-dark">{e.rep ?? 'Rep unavailable'}</span>
      <span className="shrink-0 font-semibold tabular-nums text-nav-dark">{money(e.amount_cents)}</span>
    </div>
    <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-secondary"><EntryBadge entry={e} /> {day(e.date)}</div>
    <div className="mt-1 flex flex-wrap gap-x-4 text-sm">
      <Source entry={e} />
      {e.invoices.length > 0 && <Invoices entry={e} />}
    </div>
  </div>
);

function Entries({ detail, datesReversed }: { detail: Detail; datesReversed: boolean }) {
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const found = useMemo(() => searchEntries(detail.entries, search), [detail, search]);
  const shown = useMemo(() => found.slice(0, limit), [found, limit]);
  const count = useRef<HTMLSpanElement>(null);
  const showMore = () => {
    if (limit + PAGE >= found.length) count.current?.focus();  // the button that was pressed goes away
    setLimit(limit + PAGE);
  };
  return (
    <div>
      <DataTable
        data={shown as unknown as Record<string, unknown>[]}
        columns={columns as unknown as Column<Record<string, unknown>>[]}
        serverSide
        searchable={detail.entries.length > SEARCH_FROM}
        searchPlaceholder="Search rep, order, job or invoice"
        searchValue={search}
        onSearchChange={(value) => { setSearch(value); setLimit(PAGE); }}
        mobileRow={(row) => phoneRow(row as unknown as PnlCommissionEntry)}
        emptyTitle={detail.entries.length > 0 ? 'No matching entries' : 'No commission activity in these dates'}
        emptyDescription={datesReversed ? 'The start date is after the end date.' : undefined}
      />
      {search.trim() !== '' && found.length > 0 && (
        <p className="mt-3 text-sm text-secondary">
          {found.length} matching {found.length === 1 ? 'entry' : 'entries'}, net <span className="tabular-nums">{money(sumCents(found))}</span>
        </p>
      )}
      {found.length > PAGE && (
        <div className="mt-3 flex flex-wrap items-center gap-3 text-sm text-secondary">
          <span ref={count} tabIndex={-1} className="focus:outline-none">Showing {shown.length} of {found.length} entries. The totals above include all of them.</span>
          {found.length > shown.length && <Button variant="secondary" onClick={showMore}>Show more</Button>}
        </div>
      )}
    </div>
  );
}

function Totals({ detail }: { detail: Detail }) {
  const returns = detail.entries.filter((e) => e.kind === 'return');
  const taken = sumCents(returns.filter((e) => e.amount_cents < 0));
  const given = sumCents(returns.filter((e) => e.amount_cents > 0));
  const tile = 'rounded-lg border border-gray-200 px-4 py-3';
  const amount = 'mt-1 text-xl font-semibold tabular-nums text-nav-dark break-words';
  return (
    <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <div className={tile}>
        <dt className="text-sm text-secondary">Commissions earned</dt>
        <dd className={amount}>{money(detail.earnedCents)}</dd>
      </div>
      <div className={tile}>
        <dt className="text-sm text-secondary">Return adjustments</dt>
        <dd className={amount}>{money(detail.adjustmentCents)}</dd>
        {given > 0 && <dd className="mt-0.5 text-sm tabular-nums text-secondary">{money(taken)} taken back, {money(given)} given back</dd>}
      </div>
      <div className={`${tile} bg-crx-green-tint`}>
        <dt className="text-sm text-secondary">Net commission</dt>
        <dd className={amount}>{money(detail.netCents)}</dd>
      </div>
    </dl>
  );
}

interface PnlCommissionDetailProps {
  startDate: string;
  endDate: string;
  /** The P&L on the page. */
  shownPnl: PnLRow[];
  onClose: () => void;
  /** Takes the P&L that came with the detail. Must keep its identity while the dates stay the same. */
  onFreshPnl: (rows: PnLRow[]) => void;
}

/** What makes up the P&L's Commissions line for its dates. Mounted only while open, for one pair of dates. */
export default function PnlCommissionDetail({ startDate, endDate, shownPnl, onClose, onFreshPnl }: PnlCommissionDetailProps) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [failed, setFailed] = useState(false);
  const [openedOn] = useState(shownPnl);
  const pnlChanged = detail !== null && differs(detail.pnl, openedOn);
  const request = useRef(0);
  const body = useRef<HTMLDivElement>(null);
  const isPhone = useIsPhone();

  const load = useCallback(async () => {
    const mine = ++request.current;
    if (body.current?.contains(document.activeElement)) body.current.focus();  // what held focus goes away
    setDetail(null);
    setFailed(false);
    try {
      const { data, error } = await supabase.rpc('get_pnl_commission_detail', { p_start_date: startDate, p_end_date: endDate });
      if (mine !== request.current) return;
      if (error) throw error;
      const fresh = readPnlCommissionDetail(assertRpcResult(data, 'get_pnl_commission_detail'), startDate, endDate);
      onFreshPnl(fresh.pnl);
      setDetail(fresh);
    } catch (err) {
      if (mine !== request.current) return;
      Sentry.captureException(toSentryError(err), { extra: { context: 'pnl_commission_detail' } });
      setFailed(true);
    }
  }, [startDate, endDate, onFreshPnl]);

  useEffect(() => {
    void load();
    // Closing, or other dates: whatever is still on its way is for nobody.
    return () => { request.current += 1; };
  }, [load]);

  // The page read its P&L again while this was open: read the detail again, so the two always agree.
  useEffect(() => {
    if (detail && shownPnl.length > 0 && differs(detail.pnl, shownPnl)) void load();
  }, [detail, shownPnl, load]);

  // The table and the phone list are swapped for each other: focus that was on a link in the old one stays in the dialog.
  useEffect(() => {
    if (document.activeElement === document.body) body.current?.focus();
  }, [isPhone]);

  return (
    <Modal open onClose={onClose} size="large" title="Commissions" subtitle={`${day(startDate)} to ${day(endDate)}`}>
      <div ref={body} tabIndex={-1} onKeyDown={keepTabInside} className="phone-touch space-y-5 focus:outline-none" aria-busy={!detail && !failed}>
        {failed ? <LoadFailedState title="The commission detail could not be loaded" onRetry={() => { void load(); }} /> : !detail ? (
          <div className="space-y-3" aria-hidden="true">
            <div className="h-20 rounded-lg bg-gray-100 motion-safe:animate-pulse" />
            {Array.from({ length: 4 }, (_, i) => <div key={i} className="h-12 rounded bg-gray-100 motion-safe:animate-pulse" />)}
          </div>
        ) : (
          <>
            {pnlChanged && (
              <p role="status" className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-900">
                Figures changed since the P&amp;L was loaded. The P&amp;L has been updated to match this detail.
              </p>
            )}
            <Totals detail={detail} />
            <p className="text-sm text-secondary">Commission counts on the day its sale is billed. A return counts on the day it is taken back or given back.</p>
            <Entries detail={detail} datesReversed={dayAt(startDate) > dayAt(endDate)} />
          </>
        )}
        <p role="status" className="sr-only">{detail ? `Net commission ${money(detail.netCents)}` : failed ? '' : 'Loading commission detail'}</p>
      </div>
    </Modal>
  );
}
