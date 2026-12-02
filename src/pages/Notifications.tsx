import { useEffect, useState, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bell, BellOff, CheckCheck } from 'lucide-react';
import Card from '../components/ui/Card';
import Button from '../components/ui/Button';
import EmptyState, { LoadFailedState } from '../components/ui/EmptyState';
import Input from '../components/ui/Input';
import PageHeader from '../components/ui/PageHeader';
import { useToast } from '../components/ui/Toast';
import { useAuth } from '../contexts/AuthContext';
import { sanitizeError, supabase, checkMutationResult } from '../lib/db';
import { Sentry } from '../lib/sentry';
import { fetchAllRows, PAGE_SIZE } from '../lib/pagedRead';
import { withSenderNames } from '../lib/activityLogger';
import { useRealtimeSubscription } from '../hooks/useRealtimeSubscription';
import type { Notification as NotificationType } from '../types';
import { toSentryError } from '../lib/sentryError';

const REALTIME_DEBOUNCE_MS = 150;
const REALTIME_MAX_WAIT_MS = 1000;
const INBOX_REALTIME_EVENTS = ['INSERT', 'UPDATE'] as const;

function patchReadNotifications(rows: NotificationType[], readById: ReadonlyMap<string, boolean>) {
  if (readById.size === 0) return rows;
  return rows.map((row) => {
    const isRead = readById.get(row.id);
    return isRead === undefined || isRead === row.is_read ? row : { ...row, is_read: isRead };
  });
}

async function readNotificationRows(profileId: string, knownIds: ReadonlySet<string> | null, isCurrent: () => boolean) {
  const loadAll = () => fetchAllRows<NotificationType>((from, to) => supabase.from('notifications')
    .select('*', { count: 'exact' })
    .eq('user_id', profileId)
    .order('created_at', { ascending: false })
    .order('id')
    .range(from, to));

  if (knownIds === null) return { ...await loadAll(), mergedIds: null };

  const page = await supabase.from('notifications')
    .select('*', { count: 'exact' })
    .eq('user_id', profileId)
    .order('created_at', { ascending: false })
    .order('id')
    .range(0, PAGE_SIZE - 1);
  if (!isCurrent()) return null;
  if (page.error) return { data: null, error: page.error, mergedIds: null };

  const mergedIds = new Set(knownIds);
  for (const row of page.data ?? []) mergedIds.add(row.id);
  if (page.count === mergedIds.size) return { data: page.data, error: null, mergedIds };

  // A deletion can leave a stale row anywhere in the inbox. Reconcile only
  // when the server count disagrees with the merged list.
  return { ...await loadAll(), mergedIds: null };
}

function useNotificationInbox(profileId: string | null) {
  const [notifications, setNotifications] = useState<NotificationType[]>([]);
  const [loading, setLoading] = useState(true);
  // The last load failed: an error shows instead of "You're all caught up!".
  const [loadFailed, setLoadFailed] = useState(false);
  // Whose notifications are on screen (null: nobody's).
  const shownProfileId = useRef<string | null>(null);
  const loadedIds = useRef<Set<string> | null>(null);
  const activeLoad = useRef<Map<string, boolean> | null>(null);
  const refreshAfterLoad = useRef(false);
  const pendingReadById = useRef(new Map<string, boolean>());
  const pendingInsert = useRef(false);
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const maxWaitTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const fetchNotifications = useCallback(async function load(refresh = false) {
    if (refresh && activeLoad.current) {
      refreshAfterLoad.current = true;
      return;
    }
    // A new person (or none) supersedes any read still in flight, and the last
    // person's list leaves the screen at once rather than when the new read lands.
    if (shownProfileId.current !== profileId) {
      shownProfileId.current = profileId;
      loadedIds.current = null;
      setNotifications([]);
      setLoadFailed(false);
    }
    // Guard: Ensure profile is loaded
    if (!profileId) {
      setLoading(false);
      return;
    }

    const knownIds = loadedIds.current;
    const reads = new Map<string, boolean>();
    activeLoad.current = reads;
    pendingInsert.current = false;
    const isCurrent = () => activeLoad.current === reads;
    const result = await readNotificationRows(profileId, refresh ? knownIds : null, isCurrent);
    if (!result || !isCurrent()) return;
    const { data, error, mergedIds } = result;
    const rows = error ? [] : await withSenderNames(data ?? []);
    if (!isCurrent()) return;
    activeLoad.current = null;
    if (error) {
      Sentry.captureException(error, { extra: { context: 'load_notifications' } });
      if (refresh) pendingInsert.current = true;
      if (!refresh || knownIds === null) {
        loadedIds.current = null;
        setNotifications([]);
        setLoadFailed(true);
      }
    } else {
      // A request already in flight may still contain a pre-event snapshot.
      const fresh = patchReadNotifications(rows, reads);
      if (mergedIds) {
        const freshIds = new Set(fresh.map((row) => row.id));
        // A new row can push an existing one past the first-page boundary.
        setNotifications((current) => [...fresh, ...current.filter((row) => !freshIds.has(row.id))]);
      } else {
        setNotifications(fresh);
      }
      loadedIds.current = mergedIds ?? new Set(fresh.map((row) => row.id));
      setLoadFailed(false);
    }
    if (!refresh) setLoading(false);
    if (refreshAfterLoad.current) {
      refreshAfterLoad.current = false;
      void load(true);
    }
  }, [profileId]);

  useEffect(() => {
    // Runs signed out too, so the last person's notifications are cleared.
    void fetchNotifications();
    const pending = pendingReadById.current;
    return () => {
      activeLoad.current = null;
      refreshAfterLoad.current = false;
      clearTimeout(debounceTimer.current);
      clearTimeout(maxWaitTimer.current);
      maxWaitTimer.current = undefined;
      pending.clear();
      pendingInsert.current = false;
    };
  }, [fetchNotifications]);

  function scheduleRealtimeUpdate() {
    const flush = () => {
      clearTimeout(debounceTimer.current);
      clearTimeout(maxWaitTimer.current);
      maxWaitTimer.current = undefined;
      if (pendingReadById.current.size > 0) {
        const reads = new Map(pendingReadById.current);
        pendingReadById.current.clear();
        setNotifications((current) => patchReadNotifications(current, reads));
      }
      if (pendingInsert.current) {
        pendingInsert.current = false;
        void fetchNotifications(true);
      }
    };
    clearTimeout(debounceTimer.current);
    debounceTimer.current = setTimeout(flush, REALTIME_DEBOUNCE_MS);
    maxWaitTimer.current ??= setTimeout(flush, REALTIME_MAX_WAIT_MS);
  }

  // The saved update is the same whether it originated in the bell or another tab.
  useRealtimeSubscription({
    table: 'notifications',
    event: INBOX_REALTIME_EVENTS,
    filter: profileId ? `user_id=eq.${profileId}` : undefined,
    disabled: !profileId,
    onUpdate: ({ new: row }) => {
      if (!profileId || row.user_id !== profileId || typeof row.is_read !== 'boolean' || typeof row.id !== 'string') return;
      pendingReadById.current.set(row.id, row.is_read);
      activeLoad.current?.set(row.id, row.is_read);
      scheduleRealtimeUpdate();
    },
    onInsert: ({ new: row }) => {
      if (!profileId || row.user_id !== profileId) return;
      pendingInsert.current = true;
      scheduleRealtimeUpdate();
    },
  });

  return { notifications, setNotifications, loading, loadFailed, fetchNotifications };
}

export default function Notifications() {
  const { profile } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const { notifications, setNotifications, loading, loadFailed, fetchNotifications } = useNotificationInbox(profile?.id ?? null);
  const [search, setSearch] = useState('');
  const [unreadOnly, setUnreadOnly] = useState(false);

  const markAsRead = async (notification: NotificationType) => {
    if (!notification.is_read) {
      try {
        const readResult = await supabase
          .from('notifications')
          .update({ is_read: true })
          .eq('id', notification.id)
          .select();
        checkMutationResult(readResult, 'Mark notification as read');
        setNotifications((prev) =>
          prev.map((n) => (n.id === notification.id ? { ...n, is_read: true } : n))
        );
      } catch (err: unknown) {
        Sentry.captureException(toSentryError(err), { extra: { context: 'mark_notification_read' } });
        toast('error', sanitizeError(err));
      }
    }
    if (notification.related_entity_type && notification.related_entity_id) {
      // Team notes live on the board behind a query param, not a /:id route
      // (mirrors NotificationsPanel — covers 'mention' and 'task_assigned').
      if (notification.related_entity_type === 'team_note') {
        navigate(`/team-board?note=${notification.related_entity_id}`);
        return;
      }
      const routes: Record<string, string> = {
        quote: '/quotes',
        order: '/orders',
        delivery: '/deliveries',
        purchase_order: '/purchase-orders',
        invoice: '/invoices',
        payment: '/payments',
        return: '/returns',
        job: '/jobs',
        product: '/products',
        customer: '/customers',
        commission: '/commission-payments',
        blend_ticket: '/blend-tickets',
      };
      const base = routes[notification.related_entity_type];
      if (base) navigate(`${base}/${notification.related_entity_id}`);
    }
  };

  const markAllRead = async () => {
    // Guard: Ensure profile is loaded
    if (!profile) return;
    // No unread notifications — nothing to do. Skip the call so the
    // zero-rows-affected outcome below doesn't surface a false error toast.
    if (!notifications.some((n) => !n.is_read)) return;

    try {
      const markAllResult = await supabase
        .from('notifications')
        .update({ is_read: true })
        .eq('user_id', profile.id)
        .eq('is_read', false)
        .select();
      // Zero rows is a valid outcome here (a concurrent read may have already
      // cleared them), so only a real error counts as failure — do NOT use
      // checkMutationResult, which treats an empty result array as denial.
      if (markAllResult.error) throw markAllResult.error;
      setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
    } catch (err: unknown) {
      Sentry.captureException(toSentryError(err), { extra: { context: 'mark_all_notifications_read' } });
      toast('error', sanitizeError(err));
    }
  };

  const unreadCount = notifications.filter((n) => !n.is_read).length;
  const query = search.trim().toLowerCase();
  const filtered = unreadOnly || Boolean(query);
  const visibleNotifications = filtered ? notifications.filter((n) =>
    (!unreadOnly || !n.is_read)
    && (!query || [n.title, n.message, n.sender_name].some((value) => value?.toLowerCase().includes(query)))
  ) : notifications;

  const clearFilters = () => {
    setSearch('');
    setUnreadOnly(false);
  };

  if (loading) {
    return (
      <div className="space-y-3">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="h-20 bg-gray-100 rounded-xl animate-pulse" />
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Your"
        accent="Notifications"
        subtitle={loadFailed ? undefined : `${unreadCount.toLocaleString()} unread · ${notifications.length.toLocaleString()} total`}
        actions={unreadCount > 0 && (
          <Button
            variant="ghost"
            size="sm"
            className="min-h-11 md:min-h-10"
            icon={<CheckCheck className="w-4 h-4" />}
            showChevron={false}
            onClick={markAllRead}
          >
            Mark All Read
          </Button>
        )}
      />

      {notifications.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="w-full sm:w-72">
            <Input
              type="search"
              aria-label="Search notifications"
              placeholder="Search notifications…"
              className="min-h-11 max-md:text-base"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
          <Button
            variant="secondary"
            className={`min-h-11 md:min-h-10 ${unreadOnly ? 'bg-crx-green-light! text-crx-green!' : ''}`}
            aria-pressed={unreadOnly}
            onClick={() => setUnreadOnly(!unreadOnly)}
          >
            Unread only
          </Button>
          <p role="status" className="text-sm text-secondary">
            {filtered ? `${visibleNotifications.length.toLocaleString()} matching` : ''}
          </p>
        </div>
      )}

      {loadFailed ? (
        <Card>
          <LoadFailedState title="Notifications could not be loaded" onRetry={() => void fetchNotifications()} />
        </Card>
      ) : notifications.length === 0 ? (
        <Card>
          <EmptyState
            icon={<BellOff className="w-6 h-6 text-gray-400" />}
            title="No notifications"
            description="You're all caught up!"
          />
        </Card>
      ) : visibleNotifications.length === 0 ? (
        <Card>
          <EmptyState
            title="No matching notifications"
            action={<Button variant="secondary" onClick={clearFilters}>Clear filters</Button>}
          />
        </Card>
      ) : (
        <div className="space-y-2">
          {visibleNotifications.map((n) => (
            <NotificationCard key={n.id} notification={n} onOpen={markAsRead} />
          ))}
        </div>
      )}
    </div>
  );
}

function NotificationCard({
  notification: n,
  onOpen,
}: {
  notification: NotificationType;
  onOpen: (notification: NotificationType) => void;
}) {
  return (
    <Card
      role="button"
      tabIndex={0}
      hover
      className={`cursor-pointer ${!n.is_read ? 'border-crx-green/30 bg-crx-green-tint/30' : ''}`}
      onClick={() => onOpen(n)}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(n); } }}
    >
      <div className="flex items-start gap-3">
        <div
          className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${
            n.is_read ? 'bg-gray-100' : 'bg-crx-green-light'
          }`}
        >
          <Bell className={`w-5 h-5 ${n.is_read ? 'text-gray-400' : 'text-crx-green'}`} />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <h4 className={`min-w-0 break-words text-sm ${n.is_read ? 'text-secondary' : 'font-medium text-nav-dark'}`}>
              {n.title}
            </h4>
            {!n.is_read && (
              <span className="w-2 h-2 rounded-full bg-crx-green shrink-0">
                <span className="sr-only">Unread</span>
              </span>
            )}
          </div>
          <p className={`text-xs text-secondary mt-0.5 break-words ${n.notification_type === 'delivery_issue_reported' ? 'whitespace-pre-wrap' : 'line-clamp-2'}`}>{n.message}</p>
          {n.sender_name && <p className="text-xs text-secondary mt-0.5">From {n.sender_name}</p>}
          <p className="text-xs text-gray-400 mt-1">
            {new Date(n.created_at).toLocaleString()}
          </p>
        </div>
      </div>
    </Card>
  );
}
