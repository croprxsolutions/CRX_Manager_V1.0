import { useEffect } from 'react';
import { supabase } from '../lib/db';
import { Sentry } from '../lib/sentry';
import { useLatestRef } from './useLatestRef';
import type { RealtimeChannel, RealtimePostgresChangesPayload } from '@supabase/supabase-js';

type RealtimePayload = RealtimePostgresChangesPayload<Record<string, unknown>>;
type SubscriptionCallback = (payload: RealtimePayload) => void;
type RealtimeEvent = 'INSERT' | 'UPDATE' | 'DELETE' | '*';
const CLOSED_RETRY_MS = 1000;
const MAX_CLOSED_RETRY_MS = 30_000;
const MAX_CLOSED_RETRIES = 8;
const STABLE_SUBSCRIPTION_MS = 30_000;
let seq = 0;

interface SubscriptionConfig {
  table: string;
  event?: RealtimeEvent | readonly RealtimeEvent[];
  filter?: string;
  disabled?: boolean;
  onInsert?: (payload: Extract<RealtimePayload, { eventType: 'INSERT' }>) => void;
  onUpdate?: (payload: Extract<RealtimePayload, { eventType: 'UPDATE' }>) => void;
  onDelete?: (payload: Extract<RealtimePayload, { eventType: 'DELETE' }>) => void;
  onChange?: SubscriptionCallback;
  /** Called on a successful subscription after a join failure or lost connection. */
  onReconnect?: () => void;
}

export function useRealtimeSubscription(config: SubscriptionConfig) {
  // Read the latest committed callbacks inside channel listeners so the
  // subscription is not torn down and re-created every time a parent passes a new inline callback.
  const onChangeRef = useLatestRef(config.onChange);
  const onInsertRef = useLatestRef(config.onInsert);
  const onUpdateRef = useLatestRef(config.onUpdate);
  const onDeleteRef = useLatestRef(config.onDelete);
  const onReconnectRef = useLatestRef(config.onReconnect);
  // Compare event lists by value so an inline array does not resubscribe every render.
  const eventKey = typeof config.event === 'object' ? config.event.join(',') : config.event ?? '*';

  useEffect(() => {
    if (config.disabled) return;

    const events = eventKey.split(',') as RealtimeEvent[];
    const receive = (payload: RealtimePayload) => {
      onChangeRef.current?.(payload);

      if (payload.eventType === 'INSERT') {
        onInsertRef.current?.(payload);
      } else if (payload.eventType === 'UPDATE') {
        onUpdateRef.current?.(payload);
      } else if (payload.eventType === 'DELETE') {
        onDeleteRef.current?.(payload);
      }
    };

    let active = true;
    let currentChannel: RealtimeChannel | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let closedRetries = 0;

    function openChannel(recovering: boolean) {
      // The bell and inbox can subscribe to the same table in the same render.
      const channel = supabase.channel(`${config.table}-changes-${++seq}`);
      currentChannel = channel;
      for (const event of events) {
        channel.on('postgres_changes', {
          event,
          schema: 'public',
          table: config.table,
          filter: config.filter,
        }, receive);
      }
      let needsCatchUp = recovering;
      let subscribedAt: number | undefined;
      channel.subscribe((status) => {
        if (!active || currentChannel !== channel) return;
        if (status === 'SUBSCRIBED') {
          subscribedAt ??= Date.now();
          const reconnected = needsCatchUp;
          needsCatchUp = false;
          if (reconnected) onReconnectRef.current?.();
          return;
        }
        // A channel that joins and immediately closes is still part of the same failure streak.
        if (subscribedAt !== undefined && Date.now() - subscribedAt >= STABLE_SUBSCRIPTION_MS) {
          closedRetries = 0;
        }
        subscribedAt = undefined;
        needsCatchUp = true;
        if (status !== 'CLOSED' || !onReconnectRef.current) return;

        // Realtime removes a closed channel. Pace replacements if the server keeps closing them.
        currentChannel = undefined;
        if (closedRetries >= MAX_CLOSED_RETRIES) {
          Sentry.captureException(new Error('Realtime channel closed after all retries'), {
            tags: { action: 'realtime_reconnect', table: config.table },
          });
          return;
        }
        const delay = Math.min(CLOSED_RETRY_MS * 2 ** closedRetries, MAX_CLOSED_RETRY_MS);
        closedRetries += 1;
        retryTimer = setTimeout(() => openChannel(true), delay);
      });
    }

    openChannel(false);

    return () => {
      active = false;
      clearTimeout(retryTimer);
      if (currentChannel) supabase.removeChannel(currentChannel);
    };
  }, [config.table, eventKey, config.filter, config.disabled, onChangeRef, onInsertRef, onUpdateRef, onDeleteRef, onReconnectRef]);
}

export function useRealtimeNotes(onNotesChange: () => void) {
  useRealtimeSubscription({
    table: 'team_notes',
    onChange: onNotesChange,
    onReconnect: onNotesChange,
  });
}

export function useRealtimeComments(noteId: string | null, onCommentsChange: () => void) {
  useRealtimeSubscription({
    table: 'team_note_comments',
    filter: noteId ? `note_id=eq.${noteId}` : undefined,
    disabled: !noteId,
    onChange: onCommentsChange,
    onReconnect: onCommentsChange,
  });
}

export function useRealtimeNotifications(userId: string, onNotificationChange: () => void) {
  useRealtimeSubscription({
    table: 'notifications',
    filter: `user_id=eq.${userId}`,
    onChange: onNotificationChange,
    onReconnect: onNotificationChange,
  });
}

export function useRealtimeActivity(noteId: string | null, onActivityChange: () => void) {
  useRealtimeSubscription({
    table: 'note_activity_log',
    filter: noteId ? `note_id=eq.${noteId}` : undefined,
    disabled: !noteId,
    onChange: onActivityChange,
    onReconnect: onActivityChange,
  });
}
