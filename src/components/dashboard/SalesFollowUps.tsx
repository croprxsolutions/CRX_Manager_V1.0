import { useState, type ReactNode } from 'react';
import { ClipboardList } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useLoad, type LoadState } from '../../hooks/useLoad';
import { DEFAULT_STALE_QUOTE_DAYS, getCallListStaleQuotes, type StaleQuoteRow } from '../../lib/callLists';
import { localToday, parseLocalDate } from '../../lib/dateUtils';
import { supabase } from '../../lib/db';
import { hasPageAccess } from '../../lib/pagePermissions';
import { fetchAllRows, pageWithList } from '../../lib/pagedRead';
import { Sentry } from '../../lib/sentry';
import { toSentryError } from '../../lib/sentryError';
import type { Profile } from '../../types';
import QuickTaskModal from '../team/QuickTaskModal';
import CallbackAssignmentModal, { type AssignmentTask } from './CallbackAssignmentModal';
import Button from '../ui/Button';
import { LoadFailedState } from '../ui/EmptyState';
import SectionCard from '../ui/SectionCard';

const PREVIEW_SIZE = 6;
type CallbackView = 'attention' | 'all';
const linkClass = 'inline-flex min-h-11 max-w-full items-center rounded font-medium text-crx-green hover:underline focus-visible:ring-2 focus-visible:ring-crx-green';
const shortDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const contactDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/Chicago' });

async function readNames(ids: (string | null)[]) {
  const present = [...new Set(ids.filter((id): id is string => id !== null))];
  if (!present.length) return { names: new Map<string, string>(), error: null };
  const { data, error } = await supabase.from('profile_public_view').select('id, full_name')
    .in('id', present).eq('is_active', true).neq('role', 'entity_recipient');
  const names = new Map((data ?? []).flatMap((row) => row.id ? [[row.id, row.full_name?.trim() || 'Name unavailable'] as const] : []));
  return { names, error };
}

function reportContextError(error: unknown) {
  if (error) Sentry.captureException(toSentryError(error), { tags: { action: 'load_sales_followup_details' } });
  return Boolean(error);
}

async function readStaleQuotes() {
  const page = await getCallListStaleQuotes(DEFAULT_STALE_QUOTE_DAYS, null);
  const rows = page.rows.slice(0, PREVIEW_SIZE);
  const [directory, callbacks] = await Promise.all([
    readNames(rows.map((row) => row.assigned_sales_rep)),
    readQuoteCallbacks(rows),
  ]);
  return {
    rows, total: page.total, names: directory.names, byQuote: callbacks.byQuote,
    directoryUnavailable: Boolean(directory.error),
    callbacksUnavailable: Boolean(callbacks.error),
    detailsUnavailable: reportContextError(directory.error ?? callbacks.error),
  };
}

async function readQuoteCallbacks(quotes: StaleQuoteRow[]) {
  const byQuote = new Map<string, string>();
  if (!quotes.length) return { byQuote, error: null };
  // A quote can already have a callback owned by another rep or awaiting assignment, either on the quote or on its
  // farm: a Team Board callback schedules its follow-up on the farm (Mason, 2026-12-06).
  const entityIds = [...new Set(quotes.flatMap((row) => [row.quote_id, row.customer_id]))];
  const result = await fetchAllRows((from, to) => pageWithList(supabase.from('team_notes')
    .select('id, linked_entity_type, linked_entity_id', { count: 'exact' })
    .eq('note_type', 'todo').eq('is_completed', false).is('deleted_at', null)
    .in('linked_entity_type', ['quote', 'customer']).in('linked_entity_id', entityIds)
    .order('due_date', { nullsFirst: false }).order('id').range(from, to)));
  if (result.error || !result.data) return { byQuote, error: result.error ?? new Error('Missing quote callback list') };
  const first = (type: string, id: string) => result.data?.find((row) => row.linked_entity_type === type && row.linked_entity_id === id)?.id;
  for (const quote of quotes) {
    const task = first('quote', quote.quote_id) ?? first('customer', quote.customer_id);
    if (task) byQuote.set(quote.quote_id, task);
  }
  return { byQuote, error: null };
}

async function readCallbacks({ userId, isAdmin, entityTypes, page, overdueBefore }: {
  userId: string; isAdmin: boolean; entityTypes: string[]; page: number; overdueBefore: string | null;
}) {
  let query = supabase.from('team_notes')
    .select('id, title, due_date, assigned_to, linked_entity_type, linked_entity_id, updated_at', { count: 'exact' })
    .eq('note_type', 'todo').eq('is_completed', false).is('deleted_at', null)
    .in('linked_entity_type', entityTypes).not('linked_entity_id', 'is', null);
  if (!isAdmin) query = query.eq('assigned_to', userId);
  if (overdueBefore) query = query.or(`assigned_to.is.null,due_date.lt.${overdueBefore}`);
  const from = page * PREVIEW_SIZE;
  const { data: rows, count, error } = await query.order('due_date', { nullsFirst: false }).order('id').range(from, from + PREVIEW_SIZE - 1);
  if (error || !rows || count === null) throw error ?? new Error('Missing callback list');
  const farmIds = rows.flatMap((row) => row.linked_entity_type === 'customer' && row.linked_entity_id ? [row.linked_entity_id] : []);
  const quoteIds = rows.flatMap((row) => row.linked_entity_type === 'quote' && row.linked_entity_id ? [row.linked_entity_id] : []);
  const [directory, farms, quotes] = await Promise.all([
    readNames(rows.map((row) => row.assigned_to)),
    farmIds.length ? supabase.from('customers').select('id, farm_name').in('id', farmIds) : null,
    quoteIds.length ? supabase.from('quotes').select('id, quote_number, customer:customers(farm_name)').in('id', quoteIds).is('deleted_at', null) : null,
  ]);
  const detailsUnavailable = reportContextError(directory.error ?? farms?.error ?? quotes?.error);
  const farmNames = new Map(farms?.data?.map((row) => [row.id, row.farm_name]));
  const quoteDetails = new Map(quotes?.data?.map((row) => [row.id, row]));
  return { rows, total: count, names: directory.names, farmNames, quoteDetails, detailsUnavailable };
}

function assigneeLabel(id: string | null, names: Map<string, string>) {
  return id ? names.get(id) ?? 'Assignee unavailable' : 'Unassigned';
}

function dueLabel(dueDate: string | null, today: string) {
  if (!dueDate) return 'No due date';
  const day = dueDate.slice(0, 10);
  if (day === today) return 'Due today';
  const label = day < today ? 'Overdue' : 'Upcoming';
  return `${label} · ${shortDate.format(parseLocalDate(day))}`;
}

type CallbackListData = Awaited<ReturnType<typeof readCallbacks>>;
type CallbackRow = CallbackListData['rows'][number];

function hasLinkedRecord(row: CallbackRow, list: CallbackListData): row is AssignmentTask {
  if (!row.linked_entity_id) return false;
  return (row.linked_entity_type === 'quote' && list.quoteDetails.has(row.linked_entity_id))
    || (row.linked_entity_type === 'customer' && list.farmNames.has(row.linked_entity_id));
}

function CallbackRows({ list, today, onAssign, view }: {
  list: CallbackListData; today: string; onAssign?: (task: AssignmentTask) => void; view?: CallbackView;
}) {
  if (!list.rows.length) return <p className="py-2 text-sm text-secondary">
    {list.total ? 'No callbacks on this page.' : view === 'attention' ? 'No overdue or unassigned callbacks.' : 'No open callbacks.'}
  </p>;
  return (
    <>
      <ul className="divide-y divide-gray-100">
        {list.rows.map((row) => {
          const id = row.linked_entity_id ?? '';
          const quote = row.linked_entity_type === 'quote' ? list.quoteDetails.get(id) : undefined;
          const farm = row.linked_entity_type === 'customer' ? list.farmNames.get(id) : quote?.customer?.farm_name;
          return (
            <li key={row.id} className="min-w-0 py-1">
              <Link className={`${linkClass} break-words`} to={`/team-board?note=${row.id}`}>{row.title}</Link>
              <p className="break-words pb-2 text-sm text-secondary">
                {farm ?? (row.linked_entity_type === 'quote' ? 'Quote' : 'Farm unavailable')}{quote && ` · #${quote.quote_number}`}
                {` · ${assigneeLabel(row.assigned_to, list.names)} · `}
                <span className={row.due_date && row.due_date.slice(0, 10) < today ? 'font-medium text-red-700' : undefined}>
                  {dueLabel(row.due_date, today)}
                </span>
              </p>
              {onAssign && hasLinkedRecord(row, list) && (
                <Button variant="secondary" size="sm" className="mb-2 min-h-11" onClick={() => onAssign(row)}
                  aria-label={`${row.assigned_to ? 'Reassign' : 'Assign'} ${row.title}`}>
                  {row.assigned_to ? 'Reassign' : 'Assign'}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {!view && list.total > list.rows.length && <p className="pt-2 text-sm text-secondary">Showing {list.rows.length} of {list.total} open callbacks.</p>}
    </>
  );
}

function CallbackPager({ page, total, onPage }: { page: number; total: number; onPage: (page: number) => void }) {
  if (!page && total <= PREVIEW_SIZE) return null;
  return (
    <nav aria-label="Team callbacks pages" className="flex flex-wrap items-center justify-between gap-2 pt-2">
      <Button variant="secondary" size="sm" className="min-h-11" disabled={page === 0} onClick={() => onPage(page - 1)}>Previous page</Button>
      <span className="text-sm text-secondary">Page {page + 1}</span>
      <Button variant="secondary" size="sm" className="min-h-11" disabled={(page + 1) * PREVIEW_SIZE >= total}
        onClick={() => onPage(page + 1)}>Next page</Button>
    </nav>
  );
}

function CallbackViewButtons({ view, onView }: { view: CallbackView; onView: (view: CallbackView) => void }) {
  return (
    <div className="flex flex-wrap gap-2 py-2" role="group" aria-label="Filter team callbacks">
      {(['attention', 'all'] as const).map((option) => (
        <Button key={option} variant={view === option ? 'primary' : 'secondary'} size="sm" className="min-h-11"
          aria-pressed={view === option} onClick={() => onView(option)}>{option === 'attention' ? 'Needs attention' : 'All open'}</Button>
      ))}
    </div>
  );
}

function StaleQuoteRows({ list, refreshing, onSchedule }: {
  list: Awaited<ReturnType<typeof readStaleQuotes>>;
  refreshing: boolean;
  onSchedule: (row: StaleQuoteRow) => void;
}) {
  if (!list.total) return <p className="py-2 text-sm text-secondary">No stale quotes.</p>;
  return (
    <>
      <ul className="divide-y divide-gray-100">
        {list.rows.map((row) => {
          const task = list.byQuote.get(row.quote_id);
          return (
            <li key={row.quote_id} className="py-1">
              <Link className={`${linkClass} break-words`} to={`/quotes/${row.quote_id}`}>
                {row.farm_name || 'Unnamed farm'} · #{row.quote_number}
              </Link>
              <p className="break-words text-sm text-secondary">
                {assigneeLabel(row.assigned_sales_rep, list.names)} · {row.quote_age_days} days untouched
                {' · Last farm contact '}{row.last_interaction_at ? contactDate.format(new Date(row.last_interaction_at)) : 'never'}
              </p>
              {task ? (
                <Link className={`${linkClass} text-sm`} to={`/team-board?note=${task}`} aria-label={`Open callback for quote ${row.quote_number}`}>Open callback</Link>
              ) : (
                <Button variant="ghost" size="sm" className="min-h-11 px-0" disabled={refreshing || list.callbacksUnavailable} onClick={() => onSchedule(row)}
                  aria-label={`Schedule callback for quote ${row.quote_number}`}>Schedule callback</Button>
              )}
            </li>
          );
        })}
      </ul>
      {list.total > list.rows.length && <p className="pt-2 text-sm text-secondary">Showing {list.rows.length} of {list.total} stale quotes.</p>}
    </>
  );
}

function FollowUpPanel({ title, link, state, subject, detailsUnavailable, children }: {
  title: string;
  link: { to: string; label: string };
  state: LoadState<unknown> & { reload: () => Promise<unknown> };
  subject: 'callbacks' | 'stale quotes';
  detailsUnavailable?: boolean;
  children: ReactNode;
}) {
  if (state.status === 'idle') return null;
  const failed = state.status === 'failed' || (state.status === 'loaded' && state.stale);
  return (
    <section className="min-w-0 px-4 pb-3" aria-label={title}>
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <h3 className="font-semibold text-nav-dark">{title}</h3>
        <Link className={linkClass} to={link.to}>{link.label}</Link>
      </div>
      {state.status === 'loading' && <p role="status" className="py-2 text-sm text-secondary">Loading {subject}…</p>}
      {failed && <LoadFailedState title={`${subject === 'callbacks' ? 'Callbacks' : 'Stale quotes'} could not be loaded`}
        onRetry={() => void state.reload()} />}
      {detailsUnavailable && (
        <div className="flex flex-wrap items-center gap-x-2 text-sm text-secondary">
          <p role="status">Some details could not be loaded.</p>
          <Button variant="ghost" size="sm" className="min-h-11" onClick={() => void state.reload()}>Retry details</Button>
        </div>
      )}
      {children}
    </section>
  );
}

function freshData<T>(state: LoadState<T>): T | null {
  return state.status === 'loaded' && !state.stale ? state.data : null;
}

function TeamCallbacksPanel({ userId, isAdmin, entityTypes, refreshToken }: {
  userId: string; isAdmin: boolean; entityTypes: string[]; refreshToken: number;
}) {
  const [view, setView] = useState<CallbackView>('attention');
  const [managerPage, setManagerPage] = useState(0);
  const [assignmentTask, setAssignmentTask] = useState<AssignmentTask | null>(null);
  const today = localToday();
  const page = isAdmin ? managerPage : 0;
  const overdueBefore = isAdmin && view === 'attention' ? today : null;
  const callbacks = useLoad(entityTypes.length ? `${userId}:${isAdmin}:${entityTypes.join(',')}:${overdueBefore ?? ''}:${page}` : null,
    () => readCallbacks({ userId, isAdmin, entityTypes, page, overdueBefore }), { refreshToken });
  const data = freshData(callbacks);

  return (
    <FollowUpPanel title={isAdmin ? 'Team callbacks' : 'My callbacks'} subject="callbacks" state={callbacks}
      detailsUnavailable={data?.detailsUnavailable} link={{ to: '/team-board', label: 'Team Board' }}>
      {isAdmin && <CallbackViewButtons view={view} onView={(next) => { setView(next); setManagerPage(0); }} />}
      {data && <CallbackRows list={data} today={today} view={isAdmin ? view : undefined}
        onAssign={isAdmin && callbacks.status === 'loaded' && !callbacks.refreshing ? setAssignmentTask : undefined} />}
      {isAdmin && <CallbackPager page={page} total={data?.total ?? 0} onPage={setManagerPage} />}
      {isAdmin && assignmentTask && (
        <CallbackAssignmentModal task={assignmentTask} onClose={() => {
          setAssignmentTask(null);
          if (page) setManagerPage(0);
          else void callbacks.reload();
        }} />
      )}
    </FollowUpPanel>
  );
}

export default function SalesFollowUps({ profile, deniedPages }: { profile: Pick<Profile, 'id' | 'role'>; deniedPages: string[] }) {
  const { id: userId, role } = profile;
  const canOpenQuotes = hasPageAccess(role, deniedPages, 'quotes');
  const canOpenCustomers = hasPageAccess(role, deniedPages, 'customers');
  const canReadStaleQuotes = canOpenQuotes && hasPageAccess(role, deniedPages, 'call-lists');
  const entityTypes = [...(canOpenCustomers ? ['customer'] : []), ...(canOpenQuotes ? ['quote'] : [])];
  const staleQuotes = useLoad(canReadStaleQuotes ? `${userId}:${role}` : null, readStaleQuotes);
  const [callbackRefresh, setCallbackRefresh] = useState(0);
  const [selectedQuoteId, setSelectedQuoteId] = useState<string | null>(null);
  const quoteData = freshData(staleQuotes);
  const selectedQuote = quoteData?.rows.find((row) => row.quote_id === selectedQuoteId);
  const refreshLists = () => { setCallbackRefresh((value) => value + 1); void staleQuotes.reload(); };

  async function scheduleCallback(row: StaleQuoteRow) {
    const refreshed = await staleQuotes.reload();
    if (refreshed.status !== 'applied') return;
    const current = refreshed.data;
    if (current.callbacksUnavailable || current.byQuote.has(row.quote_id)) return;
    if (current.rows.some((quote) => quote.quote_id === row.quote_id)) setSelectedQuoteId(row.quote_id);
  }

  return (
    <SectionCard id="cockpit-sales-followups" title="Sales Follow-ups" icon={<ClipboardList className="h-5 w-5" />}>
      <div className="grid grid-cols-1 divide-y divide-gray-200 lg:grid-cols-2 lg:divide-x lg:divide-y-0">
        <TeamCallbacksPanel userId={userId} isAdmin={role === 'admin'} entityTypes={entityTypes} refreshToken={callbackRefresh} />
        <FollowUpPanel title="Stale quotes" subject="stale quotes" state={staleQuotes}
          detailsUnavailable={quoteData?.detailsUnavailable} link={{ to: '/call-lists?list=stale-quotes', label: 'View Call Lists' }}>
          {staleQuotes.status === 'loaded' && quoteData && (
            <StaleQuoteRows list={quoteData} refreshing={staleQuotes.refreshing} onSchedule={(row) => void scheduleCallback(row)} />
          )}
        </FollowUpPanel>
      </div>
      {selectedQuote && quoteData && (
        <QuickTaskModal
          open callbackOnly
          entityType="quote" entityId={selectedQuote.quote_id}
          // Team Board shows titles to every role; the quote number stays behind the quote link (Sol r3).
          prefillTitle="Follow up on a stale quote"
          prefillAssignee={quoteData.directoryUnavailable || quoteData.names.has(selectedQuote.assigned_sales_rep ?? '')
            ? selectedQuote.assigned_sales_rep ?? '' : ''}
          onCreated={refreshLists}
          onClose={(saved) => {
            setSelectedQuoteId(null);
            if (!saved) refreshLists();
          }}
        />
      )}
    </SectionCard>
  );
}
