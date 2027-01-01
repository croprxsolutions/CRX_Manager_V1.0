import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import {
  clearDeliveryEntry, keepDeliveryEntry, restoreDeliveryEntry, type DeliveryEntry, type RestoredDeliveryEntry,
} from '../lib/deliveryEntryDraft';
import { useLatestRef } from './useLatestRef';

interface DeliveryEntryDraftInput {
  deliveryId: string | undefined;
  userId: string | undefined;
  /** The delivery on screen can still be completed. */
  open: boolean;
  items: ReadonlyArray<{ id: string; quantity: number }>;
  entry: DeliveryEntry;
}

/**
 * Keeps what was typed on an open delivery through a page reload (deliveryEntryDraft). Used by both delivery
 * completion screens: call `restore` with each load's lines, and `clear` once the delivery is completed.
 * Nothing is kept until `restore` has read the earlier copy, so a page still loading never wipes it.
 */
export function useDeliveryEntryDraft({ deliveryId, userId, open, items, entry }: DeliveryEntryDraftInput) {
  const restoredIdRef = useRef<string | null>(null);
  const userIdRef = useLatestRef(userId);

  // Both pages are reused across deliveries: the next one reads its own copy first.
  useLayoutEffect(() => () => { restoredIdRef.current = null; }, [deliveryId]);

  const { quantities, issueType, issueNotes } = entry;
  useEffect(() => {
    if (!open || !deliveryId || restoredIdRef.current !== deliveryId || items.length === 0) return;
    keepDeliveryEntry(userId, deliveryId, items, { quantities, issueType, issueNotes });
  }, [open, deliveryId, userId, items, quantities, issueType, issueNotes]);

  const restore = useCallback((id: string, lines: ReadonlyArray<{ id: string; quantity: number }>): RestoredDeliveryEntry => {
    const kept = restoreDeliveryEntry(userIdRef.current, id, lines);
    const firstLoad = restoredIdRef.current !== id;
    if (userIdRef.current) restoredIdRef.current = id;
    // A refresh in the same visit restores silently, unless the plan changed underneath.
    return firstLoad || kept.notice?.type === 'warning' ? kept : { ...kept, notice: null };
  }, [userIdRef]);

  const clear = useCallback((id: string) => {
    clearDeliveryEntry(userIdRef.current, id);
    if (restoredIdRef.current === id) restoredIdRef.current = null;
  }, [userIdRef]);

  return { restore, clear };
}
