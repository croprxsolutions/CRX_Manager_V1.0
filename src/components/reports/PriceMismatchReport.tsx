// T1.4: Reports › Operational › Price Mismatches (board MisReport). Lines of posted chemical-sale invoices billed
// off the customer's quoted price, from get_price_mismatch_report (admin only; the database refuses others).
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, Download, Info } from 'lucide-react';
import Card from '../ui/Card';
import Button from '../ui/Button';
import Dropdown from '../ui/Dropdown';
import DatePicker from '../ui/DatePicker';
import DataTable, { type Column } from '../ui/DataTable';
import EmptyState, { LoadFailedState } from '../ui/EmptyState';
import { supabase, assertRpcResult } from '../../lib/db';
import { fetchAllRows } from '../../lib/pagedRead';
import { exportToCSV } from '../../lib/csvExport';
import { formatCents } from '../../lib/money';
import { parseLocalDate, todayInBusinessTz } from '../../lib/dateUtils';
import { applyTableSearchSort, type SortDir } from '../../lib/tableSearchSort';
import { possiblePricesByQuote, possiblePriceUnit, priceWords, type PossibleQuotePrice } from '../../lib/quotePriceMismatch';
import { signedCents, signedPerUnit } from '../../lib/quotePriceScreens';
import PossibleQuotePrices from '../pricing/PossibleQuotePrices';
import { useIsBelowLg } from '../../hooks/useIsPhone';
import {
  CANT_TELL, MISMATCH_CSV_COLUMNS, MISMATCH_PRESETS, documentLabel, isCounted, mismatchCsvRows, mismatchPresetDates, mismatchRangeLabel, mismatchTotals,
  noReasonGiven, notCountedText, reasonWords, type CountedRow, type MismatchPreset, type PriceMismatchRow, type ReportRow,
} from '../../lib/priceMismatchReport';

const label = 'block text-xs font-medium text-secondary mb-1';
const NO_ROWS: PriceMismatchRow[] = [];
const shortDate = (date: string) => parseLocalDate(date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const fmtQty = (r: PriceMismatchRow) => `${Number(r.quantity)} ${r.unit_size ?? ''}`.trim();
const newestFirst = (a: PriceMismatchRow, b: PriceMismatchRow) => b.invoice_date.localeCompare(a.invoice_date) || b.line_id.localeCompare(a.line_id);

function docLink(r: PriceMismatchRow) {
  return (
    <Link to={`/invoices/${r.invoice_id}`}
      className="inline-flex min-h-11 items-center text-crx-green underline hover:text-crx-green-hover md:min-h-0">{documentLabel(r)}</Link>
  );
}
function reasonText(r: PriceMismatchRow) {
  const look = noReasonGiven(r) ? 'font-medium text-[#92400e]' : r.reason?.trim() ? 'break-words' : 'text-secondary';
  return <span className={look}>{reasonWords(r)}</span>;
}
// Board colours: charged under the quote in amber-brown, over it in near-black.
const tone = (cents: number) => (cents < 0 ? 'text-[#92400e]' : 'text-[#2e2e2e]');
const notCounted = <div className="text-right"><div className="font-semibold text-nav-dark">{CANT_TELL}</div><div className="text-xs text-secondary">not counted</div></div>;
const difference = (r: PriceMismatchRow) => (!isCounted(r) ? notCounted : (
  <div className="text-right tabular-nums">
    <div className={`font-semibold ${tone(r.difference_cents)}`}>{signedPerUnit(r.difference_cents, r.unit_size)}</div>
    <div className="text-xs text-secondary">{signedCents(r.line_difference_cents)} on the line</div>
  </div>
));
/** The table's list: a quote's number and price stay on one line, and so does another unit; the dates are on the cards and in the CSV. */
const possiblePrices = (prices: PossibleQuotePrice[]) => possiblePricesByQuote(prices).flatMap((q) => q.prices.map((p, i) => (
  <div key={`${q.quoteId}-${i}`} className="text-xs text-secondary">
    <span className="whitespace-nowrap">{i === 0 ? `${q.quoteNumber}: ` : ''}{formatCents(p.price_cents)}{possiblePriceUnit(p) ? '' : ','}</span>{' '}
    {possiblePriceUnit(p) && <><span className="whitespace-nowrap">{possiblePriceUnit(p)},</span>{' '}</>}{priceWords(p)}
  </div>
)));
const onQuote = (r: CountedRow) => (r.quote_number ? ` on ${r.quote_number}` : '');

const COLUMNS: Column<PriceMismatchRow>[] = [
  { key: 'invoice_date', header: 'Date', render: (r) => <span className="whitespace-nowrap">{shortDate(r.invoice_date)}</span> },
  { key: 'customer_name', header: 'Customer', render: (r) => <span className="font-medium text-nav-dark">{r.customer_name}</span> },
  { key: 'product_name', header: 'Product', render: (r) => (
    <div><div className="font-medium text-nav-dark">{r.product_name}</div><div className="text-xs text-secondary">{docLink(r)} · {fmtQty(r)}</div></div>) },
  { key: 'quote_price_cents', header: 'Quote price', className: 'text-right', render: (r) => (
    <div className="text-right tabular-nums">
      {isCounted(r) ? <><div>{formatCents(r.quote_price_cents)}</div><div className="text-xs text-secondary">{r.quote_number}</div></>
        : <><div className="min-w-[152px] font-semibold text-nav-dark">{CANT_TELL}</div>{possiblePrices(r.possible_prices)}</>}
    </div>) },
  { key: 'charged_price_cents', header: 'Charged', className: 'text-right', render: (r) => <span className="tabular-nums">{formatCents(r.charged_price_cents)}</span> },
  { key: 'difference_cents', header: 'Charged vs quote', sortable: true, className: 'text-right', render: difference },
  { key: 'actor_name', header: 'Who', sortable: true, render: (r) => r.actor_name ?? '—' },
  { key: 'reason', header: 'Reason', className: 'max-w-[220px]', render: reasonText },
];

function MismatchCard({ r }: { r: PriceMismatchRow }) {
  return (
    <li className="rounded-xl border border-gray-200 bg-white p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-semibold text-nav-dark break-words">{r.product_name}</p>
          <p className="text-sm text-secondary break-words">{r.customer_name}</p>
        </div>
        {isCounted(r) ? (
          <div className="shrink-0 text-right tabular-nums">
            <div className={`font-semibold ${tone(r.line_difference_cents)}`}>{signedCents(r.line_difference_cents)}</div>
            <div className="text-xs text-secondary">{signedPerUnit(r.difference_cents, r.unit_size)}</div>
          </div>
        ) : <div className="shrink-0">{notCounted}</div>}
      </div>
      {!isCounted(r) && <PossibleQuotePrices prices={r.possible_prices} className="mt-2 text-[13px] text-secondary" />}
      <p className={isCounted(r) ? 'mt-2 text-sm' : 'text-sm'}>
        {isCounted(r) ? <>Quoted <strong>{formatCents(r.quote_price_cents)}</strong>{onQuote(r)} · charged</> : 'Charged'}{' '}
        <strong>{formatCents(r.charged_price_cents)}</strong> · {fmtQty(r)}
      </p>
      <p className="mt-2 rounded-lg bg-[#f9fafb] px-3 py-2 text-sm">{reasonText(r)}</p>
      <div className="mt-1 flex flex-wrap items-center justify-between gap-x-3 text-xs text-secondary">
        <span>{shortDate(r.invoice_date)} · {r.actor_name ?? '—'}</span>
        {docLink(r)}
      </div>
    </li>
  );
}

/** The rows for the dates and rep; a newer request replaces an older one, and a failed read shows as failed, never empty. */
function useMismatchRows(from: string, to: string, repId: string) {
  const [retry, setRetry] = useState(0);
  const key = JSON.stringify([from, to, repId, retry]);
  const [done, setDone] = useState<{ key: string; rows: PriceMismatchRow[]; failed: boolean } | null>(null);
  const ready = Boolean(from && to && from <= to);
  useEffect(() => {
    if (!ready) return;
    const stop = new AbortController();
    const finish = (rows: PriceMismatchRow[], failed: boolean) => { if (!stop.signal.aborted) setDone({ key, rows, failed }); };
    (async () => {
      const { data, error } = await fetchAllRows<ReportRow>((start, end) => supabase.rpc('get_price_mismatch_report', { p_from: from, p_to: to, p_rep_id: repId || undefined }, { count: 'exact' })
        .order('invoice_date', { ascending: false }).order('line_id', { ascending: false }).range(start, end).abortSignal(stop.signal));
      if (error) finish(NO_ROWS, true);
      else finish([...assertRpcResult<PriceMismatchRow[]>(data, 'get_price_mismatch_report')].sort(newestFirst), false);
    })().catch(() => finish(NO_ROWS, true));
    // The answer goes with its request: back on an earlier filter, its old rows are not shown while it is read again.
    return () => { stop.abort(); setDone(null); };
  }, [key, from, to, repId, ready]);
  const mine = done?.key === key ? done : null;
  return { rows: mine?.rows ?? NO_ROWS, loading: ready && !mine, failed: Boolean(mine?.failed), retry: () => setRetry((n) => n + 1) };
}

/** Sales reps for the Rep filter; a failed read leaves "All reps" only. */
function useReps() {
  const [reps, setReps] = useState<{ value: string; label: string }[]>([]);
  useEffect(() => {
    let live = true;
    supabase.from('profile_public_view').select('id, full_name').eq('role', 'sales_rep').order('full_name')
      .then(({ data }) => {
        if (live) setReps((data ?? []).flatMap((p) => (p.id ? [{ value: p.id, label: p.full_name || 'Unnamed user' }] : [])));
      }, () => {});
    return () => { live = false; };
  }, []);
  return reps;
}

function SummaryStrip({ rows }: { rows: PriceMismatchRow[] }) {
  const totals = mismatchTotals(rows);
  const uncounted = notCountedText(totals.notCounted);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1 rounded-xl border border-[#fde68a] bg-[#fffbeb] px-5 py-3 text-sm text-[#78350f] tabular-nums" aria-label="Summary">
        <span><span className="font-semibold">Charged under quote:</span> {formatCents(-totals.underCents)}</span>
        <span><span className="font-semibold">No reason given:</span> {totals.noReason} of {totals.lines} {totals.lines === 1 ? 'line' : 'lines'}</span>
        <span className="opacity-80">Over quote {formatCents(totals.overCents)} · net {signedCents(totals.netCents)}</span>
      </div>
      {uncounted && (
        <p className="flex items-start gap-2 text-[13px] text-secondary">
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /><span>{uncounted}</span>
        </p>
      )}
    </div>
  );
}

/** The board's total row, inside the table: "Total · N lines" over five columns, the net under "Charged vs quote". */
function TotalRow({ rows }: { rows: PriceMismatchRow[] }) {
  const t = mismatchTotals(rows);
  return (
    <tr className="border-t-2 border-[#e5e7eb] bg-[#fafaf9] font-semibold">
      <td colSpan={5} className="px-4 py-3">
        Total · {t.lines} {t.lines === 1 ? 'line' : 'lines'}
        {t.notCounted > 0 && <span className="font-normal text-secondary"> ({t.notCounted} more not counted)</span>}
      </td>
      <td className={`px-4 py-3 text-right tabular-nums ${tone(t.netCents)}`}>{signedCents(t.netCents)}</td>
      <td /><td />
    </tr>
  );
}

function Results({ failed, retry, loading, rows, shown, cards, sort, setSort, caption, empty }: {
  failed: boolean; retry: () => void; loading: boolean; rows: PriceMismatchRow[]; shown: PriceMismatchRow[]; cards: boolean;
  sort: { key: string | null; dir: SortDir }; setSort: (s: { key: string | null; dir: SortDir }) => void; caption: string; empty: ReactNode;
}) {
  if (failed) {
    return <Card><LoadFailedState title="Price mismatches could not be loaded. Nothing is shown, and Export is off until it loads." onRetry={retry} /></Card>;
  }
  const body = loading ? <p className="py-8 text-center text-sm text-secondary">Loading…</p>
    : shown.length === 0 ? empty
      : <DataTable data={shown} columns={COLUMNS as unknown as Column<Record<string, unknown>>[]} sortState={sort} onSortChange={setSort}
        caption={caption} footer={<TotalRow rows={shown} />} />;
  return (
    <>
      {!loading && rows.length > 0 && <SummaryStrip rows={rows} />}
      {!loading && shown.length > 0 && cards
        ? <ul className="grid grid-cols-1 gap-3">{shown.map((r) => <MismatchCard key={r.line_id} r={r} />)}</ul>
        : <Card padding={false}><div className="p-5 pt-3">{body}</div></Card>}
    </>
  );
}

function dateRangeProblem(from: string, to: string): string | null {
  if (!from || !to) return 'Pick both dates.';
  return from > to ? 'The From date is after the To date.' : null;
}

export default function PriceMismatchReport() {
  const [preset, setPreset] = useState<MismatchPreset>('this_month');
  const [range, setRange] = useState(() => mismatchPresetDates('this_month', todayInBusinessTz()));
  const [repId, setRepId] = useState('');
  const [onlyNoReason, setOnlyNoReason] = useState(false);
  const [sort, setSort] = useState<{ key: string | null; dir: SortDir }>({ key: null, dir: 'asc' });
  const cards = useIsBelowLg();
  const reps = useReps();
  const { rows, loading, failed, retry } = useMismatchRows(range.from, range.to, repId);
  const filtered = useMemo(() => (onlyNoReason ? rows.filter(noReasonGiven) : rows), [rows, onlyNoReason]);
  const shown = useMemo(() => (cards ? filtered : applyTableSearchSort(filtered, [], '', sort.key, sort.dir)), [filtered, cards, sort]);
  const rangeText = range.from && range.to ? mismatchRangeLabel(range.from, range.to) : '';
  // A blank or backwards range is a date message, never the empty state: nothing is read for it.
  const dateProblem = dateRangeProblem(range.from, range.to);
  const repText = reps.find((r) => r.value === repId)?.label ?? 'all reps';
  const caption = `Price mismatches, ${rangeText.replace(' – ', ' to ')}, ${repId ? repText : 'all reps'}`;

  const pickPreset = (key: MismatchPreset) => {
    setPreset(key);
    if (key !== 'custom') setRange(mismatchPresetDates(key, todayInBusinessTz()));
  };
  // Typing a date makes the range Custom (board: the presets fill the fields).
  const setDate = (end: 'from' | 'to', v: string | null) => {
    setPreset('custom');
    setRange((r) => ({ ...r, [end]: v ?? '' }));
  };
  const exportCsv = () => exportToCSV(mismatchCsvRows(shown), MISMATCH_CSV_COLUMNS, 'price_mismatches');

  const filteredOut = onlyNoReason && rows.length > 0;
  const empty = (
    <EmptyState icon={<CheckCircle2 className="w-6 h-6" aria-hidden="true" />} title={filteredOut ? 'No lines to show' : 'No price mismatches'}
      description={filteredOut ? 'No line in this range is marked "No reason given".'
        : `No mismatches found in ${rangeText}. Only lines with a quoted price on record are compared. Orders priced before this report was added aren't checked.`} />
  );

  return (
    <div className="space-y-4">
      <h2 className="font-heading text-lg font-semibold text-nav-dark lg:hidden">Price Mismatches</h2>
      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Date range">
            {MISMATCH_PRESETS.map((p) => (
              <button key={p.key} type="button" aria-pressed={preset === p.key} onClick={() => pickPreset(p.key)}
                className={`min-h-11 px-3 py-2 text-xs font-medium rounded-lg border transition-colors md:min-h-0 ${preset === p.key ? 'border-crx-green bg-crx-green-tint text-crx-green' : 'border-gray-200 hover:bg-crx-green-tint hover:border-crx-green hover:text-crx-green'}`}>
                {p.label}
              </button>
            ))}
          </div>
          <div className="grid w-full grid-cols-2 gap-3 sm:flex sm:w-auto">
            <div className="sm:w-[150px]">
              <span className={label}>From</span>
              <DatePicker aria-label="From" value={range.from || null} onChange={(v) => setDate('from', v)} />
            </div>
            <div className="sm:w-[150px]">
              <span className={label}>To</span>
              <DatePicker aria-label="To" value={range.to || null} onChange={(v) => setDate('to', v)} />
            </div>
          </div>
          <div className="w-full sm:w-[180px]">
            <span className={label}>Rep</span>
            <Dropdown aria-label="Rep" noHelperRow value={repId} onChange={setRepId}
              options={[{ value: '', label: 'All reps' }, ...reps]} />
          </div>
          <label className="inline-flex min-h-11 items-center gap-2 text-sm md:min-h-0">
            <input type="checkbox" checked={onlyNoReason} onChange={(e) => setOnlyNoReason(e.target.checked)} className="h-4 w-4 accent-crx-green" />
            Only no reason given
          </label>
          <div className="w-full sm:ml-auto sm:w-auto">
            <Button variant="secondary" showChevron={false} icon={<Download className="w-4 h-4" />} className="w-full sm:w-auto"
              onClick={exportCsv} disabled={loading || failed || Boolean(dateProblem) || shown.length === 0}>Export CSV</Button>
          </div>
        </div>
        {dateProblem && <p role="alert" className="mt-2 text-sm text-red-700">{dateProblem}</p>}
        <p className="mt-3 text-[13px] text-[#4e4e4e]">
          Lines on posted chemical-sale invoices billed at a price other than the customer&apos;s quoted price, and lines where CRX can&apos;t tell the quoted price.{' '}
          {/* The cards below 1024 have no sort. */}
          Read only. Newest first{cards ? '' : '; sort by Charged vs quote or Who'}. A minus means charged less than quoted.
        </p>
      </Card>

      {!dateProblem && (
        <Results failed={failed} retry={retry} loading={loading} rows={rows} shown={shown} cards={cards} sort={sort} setSort={setSort}
          caption={caption} empty={empty} />
      )}
    </div>
  );
}
