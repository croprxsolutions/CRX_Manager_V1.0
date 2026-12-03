import { useEffect } from 'react';
import { supabase } from '../lib/db';
import { useLatestRef } from './useLatestRef';
import type { RealtimeChannel, RealtimePostgresChangesPayload } from '@supabase/supabase-js';

type RealtimePayload = RealtimePostgresChangesPayload<Record<string, unknown>>;
type SubscriptionCallback = (payload: RealtimePayload) => void;
type RealtimeEvent = 'INSERT' | 'UPDATE' | 'DELETE' | '*';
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
}

export function useRealtimeSubscription(config: SubscriptionConfig) {
  // Latest committed callbacks, read only inside the channel's postgres_changes listener, so the
  // subscription is not torn down and re-created every time a parent passes a new inline callback.
  const onChangeRef = useLatestRef(config.onChange);
  const onInsertRef = useLatestRef(config.onInsert);
  const onUpdateRef = useLatestRef(config.onUpdate);
  const onDeleteRef = useLatestRef(config.onDelete);
  // Compare event lists by value so an inline array does not resubscribe every render.
  const eventKey = typeof config.event === 'object' ? config.event.join(',') : config.event ?? '*';

  useEffect(() => {
    if (config.disabled) return;

    // The bell and inbox can subscribe to the same table in the same render.
    const channelName = `${config.table}-changes-${++seq}`;
    const channel: RealtimeChannel = supabase.channel(channelName);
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

    for (const event of events) {
      channel.on('postgres_changes', {
        event,
        schema: 'public',
        table: config.table,
        filter: config.filter,
      }, receive);
    }
    channel.subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [config.table, eventKey, config.filter, config.disabled, onChangeRef, onInsertRef, onUpdateRef, onDeleteRef]);
}

export function useRealtimeNotes(onNotesChange: () => void) {
  useRealtimeSubscription({
    table: 'team_notes',
    onChange: onNotesChange,
  });
}

export function useRealtimeComments(noteId: string | null, onCommentsChange: () => void) {
  useRealtimeSubscription({
    table: 'team_note_comments',
    filter: noteId ? `note_id=eq.${noteId}` : undefined,
    disabled: !noteId,
    onChange: onCommentsChange,
  });
}

export function useRealtimeNotifications(userId: string, onNotificationChange: () => void) {
  useRealtimeSubscription({
    table: 'notifications',
    filter: `user_id=eq.${userId}`,
    onChange: onNotificationChange,
  });
}

export function useRealtimeActivity(noteId: string | null, onActivityChange: () => void) {
  useRealtimeSubscription({
    table: 'note_activity_log',
    filter: noteId ? `note_id=eq.${noteId}` : undefined,
    disabled: !noteId,
    onChange: onActivityChange,
  });
}
