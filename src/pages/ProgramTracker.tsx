import { useEffect, useState, useCallback, useRef, Fragment } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CheckSquare, ChevronDown, ChevronRight } from 'lucide-react';
import Card from '../components/ui/Card';
import { LoadFailedState } from '../components/ui/EmptyState';
import Badge, { type BadgeVariant } from '../components/ui/Badge';
import SplitHeading from '../components/ui/SplitHeading';
import { useToast } from '../components/ui/Toast';
import { supabase, assertRpcResult } from '../lib/db';
import { Sentry } from '../lib/sentry';
import { computeSeason } from '../utils/season';
import { toSentryError } from '../lib/sentryError';

// Money safety: invoiced_amount_cents is bigint cents, display / 100
const fmtDollars = (cents: number) =>
  '$' + (cents / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

interface ProgramRow {
  customer_id: string;
  customer_name: string;
  quote_id: string;
  quote_number: string;
  section_id: string;
  program_name: string;
  needed_by_date: string | null;
  planned_acres: number;
  completed_acres: number;
  completion_pct: number;
  status: 'not_started' | 'in_progress' | 'completed';
  job_count: number;
  blend_ticket_count: number;
  invoiced_amount_cents: number;
}

const statusBadge: Record<string, BadgeVariant> = { not_started: 'default', in_progress: 'warning', completed: 'success' };
const statusLabel: Record<string, string> = { not_started: 'Not Started', in_progress: 'In Progress', completed: 'Completed' };

export default function ProgramTracker() {
  const [filters, setFilters] = useSearchParams();
  const { toast } = useToast();
  const [programs, setPrograms] = useState<ProgramRow[]>([]);
  const [pending, setLoading] = useState(true);
  const [loadedSeason, setLoadedSeason] = useState<number | null>(null);
  const [loadError, setLoadError] = useState(false);
  const currentSeason = computeSeason();
  const requestedSeason = Number(filters.get('season'));
  const season = Math.abs(requestedSeason - currentSeason) <= 1 && Number.isInteger(requestedSeason)
    ? requestedSeason
    : currentSeason;
  const loading = pending || loadedSeason !== season;
  const requestedStatus = filters.get('status') ?? '';
  const statusFilter = Object.hasOwn(statusLabel, requestedStatus) ? requestedStatus : '';
  const customerFilter = filters.get('customer') ?? '';
  const setSeason = (value: number) => setFilters((current) => {
    const next = new URLSearchParams(current);
    next.set('season', String(value));
    next.delete('customer');
    return next;
  });
  const setFilter = (key: 'customer' | 'status', value: string) => setFilters((current) => {
    const next = new URLSearchParams(current);
    if (value) next.set(key, value); else next.delete(key);
    return next;
  });
  const setCustomerFilter = (value: string) => setFilter('customer', value);
  const setStatusFilter = (value: string) => setFilter('status', value);
  const [expandedRows, setExpandedRows] = useState<Set<string>>(new Set());

  // Only the newest read (e.g. the last season picked) may change the list or its error state.
  const loadSeqRef = useRef(0);
  const fetchPrograms = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    try {
      const { data, error } = await supabase.rpc('get_payer_program_completion', { p_season: season });
      if (error) throw error;
      const result = assertRpcResult<ProgramRow[]>(data, 'get_payer_program_completion');
      if (seq !== loadSeqRef.current) return;
      if (!Array.isArray(result)) throw new Error('Invalid program completion response');
      setPrograms(result);
      setLoadError(false);
    } catch (err: unknown) {
      Sentry.captureException(toSentryError(err));
      if (seq !== loadSeqRef.current) return;
      toast('error', 'Failed to load program data');
      setPrograms([]);
      setLoadError(true);
    }
    setLoadedSeason(season);
    setLoading(false);
  }, [season, toast]);

  useEffect(() => { fetchPrograms(); }, [fetchPrograms]);

  const filtered = programs.filter((p) => {
    if (statusFilter && p.status !== statusFilter) return false;
    if (customerFilter && p.customer_id !== customerFilter) return false;
    return true;
  });

  const uniqueCustomers = [...new Map(programs.map((p) => [p.customer_id, p.customer_name])).entries()]
    .sort((a, b) => a[1].localeCompare(b[1]));

  // A failed load shows dashes in the summary cards, never zeroes that read as "no programs".
  const unavailable = loading || loadError;
  const total = filtered.length;
  const avgPct = total > 0 ? Math.round(filtered.reduce((s, p) => s + Math.min(p.completion_pct, 100), 0) / total) : 0;
  const inProgress = filtered.filter((p) => p.status === 'in_progress').length;
  const notStarted = filtered.filter((p) => p.status === 'not_started').length;

  const toggleRow = (sectionId: string) => {
    setExpandedRows((prev) => {
      const next = new Set(prev);
      if (next.has(sectionId)) next.delete(sectionId); else next.add(sectionId);
      return next;
    });
  };

  return (
    <div className="space-y-6">
      <SplitHeading title="Program" accent="Tracker" />

      <div className="flex gap-3 flex-wrap">
        <div>
          <label className="block text-xs text-secondary mb-1">Season</label>
          <select aria-label="Season" value={season} onChange={(e) => setSeason(Number(e.target.value))} className="px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green">
            {[computeSeason() - 1, computeSeason(), computeSeason() + 1].map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
        <div>
          <label className="block text-xs text-secondary mb-1">Customer</label>
          <select aria-label="Customer" value={customerFilter} onChange={(e) => setCustomerFilter(e.target.value)} className="px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green">
            <option value="">All Customers</option>
            {customerFilter && !uniqueCustomers.some(([cid]) => cid === customerFilter) && (
              <option value={customerFilter}>Selected customer</option>
            )}
            {uniqueCustomers.map(([cid, name]) => <option key={cid} value={cid}>{name}</option>)}
          </select>
        </div>
        <div>
          <label className="block text-xs text-secondary mb-1">Status</label>
          <select aria-label="Status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-crx-green/20 focus:border-crx-green">
            <option value="">All</option>
            <option value="not_started">Not Started</option>
            <option value="in_progress">In Progress</option>
            <option value="completed">Completed</option>
          </select>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <Card><div className="text-center"><p className="text-2xl font-bold text-nav-dark">{unavailable ? '—' : total}</p><p className="text-xs text-secondary">Total Programs</p></div></Card>
        <Card><div className="text-center"><p className="text-2xl font-bold text-crx-green">{unavailable ? '—' : `${avgPct}%`}</p><p className="text-xs text-secondary">Avg Completion</p></div></Card>
        <Card><div className="text-center"><p className="text-2xl font-bold text-amber-600">{unavailable ? '—' : inProgress}</p><p className="text-xs text-secondary">In Progress</p></div></Card>
        <Card><div className="text-center"><p className="text-2xl font-bold text-gray-500">{unavailable ? '—' : notStarted}</p><p className="text-xs text-secondary">Not Started</p></div></Card>
      </div>

      <Card padding={false}>
        <div className="p-3 sm:p-5">
          {loading ? (
            <div className="space-y-3">{[1,2,3].map((i) => <div key={i} className="h-10 bg-gray-100 rounded animate-pulse" />)}</div>
          ) : loadError ? (
            <LoadFailedState onRetry={() => void fetchPrograms()} />
          ) : filtered.length === 0 ? (
            <div className="text-center py-12">
              <CheckSquare className="w-12 h-12 text-gray-300 mx-auto mb-3" />
              <p className="text-lg font-medium text-gray-500">
                {programs.length ? 'No programs match these filters' : 'No planned programs for this season'}
              </p>
              {programs.length ? (
                <button type="button" className="min-h-11 text-sm text-crx-green underline" onClick={() => setFilters({ season: String(season) })}>
                  Clear filters
                </button>
              ) : <p className="mt-1 text-sm text-secondary">Create a planned quote to start tracking programs.</p>}
            </div>
          ) : (
            <ProgramResults rows={filtered} expandedRows={expandedRows} onToggle={toggleRow} />
          )}
        </div>
      </Card>
    </div>
  );
}

function ProgramResults({ rows, expandedRows, onToggle }: {
  rows: ProgramRow[];
  expandedRows: ReadonlySet<string>;
  onToggle: (sectionId: string) => void;
}) {
  return (
    <div className="overflow-x-auto" role="region" aria-label="Program results" tabIndex={0}>
    <table className="w-full text-sm sm:min-w-[34rem] lg:min-w-[48rem]">
      <thead>
        <tr className="text-left text-secondary border-b border-gray-100">
          <th className="w-11 pb-2 pr-2"><span className="sr-only">Details</span></th>
          <th className="hidden pb-2 pr-3 sm:table-cell">Customer</th>
          <th className="pb-2 pr-3"><span className="sm:hidden">Customer / </span>Program</th>
          <th className="hidden pb-2 pr-3 text-right lg:table-cell">Planned</th>
          <th className="hidden pb-2 pr-3 text-right lg:table-cell">Completed</th>
          <th className="hidden w-36 pb-2 pr-3 sm:table-cell">Progress</th>
          <th className="hidden pb-2 pr-3 text-center lg:table-cell">Jobs</th>
          <th className="hidden pb-2 pr-3 text-right lg:table-cell">Invoiced</th>
          <th className="pb-2">Status</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-gray-50">
        {rows.map((p) => (
          <Fragment key={p.section_id}>
          <tr className="hover:bg-gray-50">
            <td className="pr-2">
              <button
                type="button"
                aria-label={`Details for ${p.program_name}, ${p.customer_name}`}
                aria-expanded={expandedRows.has(p.section_id)}
                onClick={() => onToggle(p.section_id)}
                className="inline-flex size-11 items-center justify-center rounded text-secondary hover:bg-gray-100"
              >
                {expandedRows.has(p.section_id) ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
              </button>
            </td>
            <td className="hidden py-2.5 pr-3 font-medium text-nav-dark sm:table-cell">{p.customer_name}</td>
            <td className="break-words py-2.5 pr-3">
              <span className="block font-medium text-nav-dark sm:hidden">{p.customer_name}</span>
              <Link to={`/quotes/${p.quote_id}`} className="inline-flex min-h-11 items-center text-crx-green hover:underline">{p.program_name}</Link>
              {p.needed_by_date && <span className="ml-2 text-xs text-secondary">by {p.needed_by_date}</span>}
            </td>
            <td className="hidden py-2.5 pr-3 text-right font-mono lg:table-cell">{p.planned_acres.toLocaleString()} ac</td>
            <td className="hidden py-2.5 pr-3 text-right font-mono lg:table-cell">{p.completed_acres.toLocaleString()} ac</td>
            <td className="hidden py-2.5 pr-3 sm:table-cell">
              <div className="flex items-center gap-2">
                <div className="flex-1 h-2 bg-gray-200 rounded-full overflow-hidden">
                  <div className={`h-full rounded-full transition-all ${p.completion_pct >= 100 ? 'bg-crx-green' : p.completion_pct > 0 ? 'bg-amber-400' : 'bg-gray-300'}`} style={{ width: `${Math.min(p.completion_pct, 100)}%` }} />
                </div>
                <span className="text-xs font-medium w-10 text-right">{Math.min(p.completion_pct, 100)}%</span>
              </div>
            </td>
            <td className="hidden py-2.5 pr-3 text-center lg:table-cell">{p.job_count}</td>
            <td className="hidden py-2.5 pr-3 text-right font-mono lg:table-cell">{p.invoiced_amount_cents > 0 ? fmtDollars(p.invoiced_amount_cents) : '-'}</td>
            <td className="py-2.5">
              <Badge variant={statusBadge[p.status]}>{statusLabel[p.status]}</Badge>
              <span className="mt-1 block text-xs text-secondary sm:hidden">{Math.min(p.completion_pct, 100)}%</span>
            </td>
          </tr>
          {expandedRows.has(p.section_id) && (
            <tr className="bg-gray-50">
              <td colSpan={9} className="px-3 py-3 sm:px-8">
                <div className="flex flex-wrap gap-x-6 gap-y-2 text-xs text-secondary">
                  <span>Quote {p.quote_number}</span>
                  <span className="lg:hidden">Planned {p.planned_acres.toLocaleString()} ac</span>
                  <span className="lg:hidden">Completed {p.completed_acres.toLocaleString()} ac</span>
                  <span className="lg:hidden">Invoiced {fmtDollars(p.invoiced_amount_cents)}</span>
                  <span>Jobs: {p.job_count}</span>
                  <span>Blend Tickets: {p.blend_ticket_count}</span>
                  {p.completion_pct > 100 && <span className="text-amber-600 font-medium">Over-applied: {p.completion_pct}% of planned acres</span>}
                </div>
              </td>
            </tr>
          )}
          </Fragment>
        ))}
      </tbody>
    </table>
    </div>
  );
}
