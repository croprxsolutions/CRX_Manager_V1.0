import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import {
  clearDeliveryEntry, deliveryEntryText, ENTRY_NOT_KEPT_MESSAGE, ENTRY_OTHER_TAB_MESSAGE, keepDeliveryEntry, keptDeliveryEntryText,
  restoreDeliveryEntry, type DeliveryEntry, type RestoredDeliveryEntry,
} from '../lib/deliveryEntryDraft';
import { keptQuantity } from '../lib/deliveryEvidence';
import { useLatestRef } from './useLatestRef';

interface DeliveryEntryDraftInput {
  deliveryId: string | undefined;
  userId: string | undefined;
  /** The delivery on screen can still be completed. */
  open: boolean;
  /** A completion is being saved: the amounts on screen stay as they are. */
  busy: boolean;
  items: ReadonlyArray<{ id: string; quantity: number }>;
  entry: DeliveryEntry;
  /** An earlier copy was found, or another tab changed it: show its amounts and issue report. */
  onRestored: (kept: RestoredDeliveryEntry) => void;
  notify: (type: 'info' | 'warning', message: string) => void;
}

/**
 * Keeps what was typed on an open delivery through a page reload (deliveryEntryDraft). Used by both delivery
 * completion screens: `loadAmounts` turns each load's lines into the amounts to show, and `clear` runs once the
 * delivery is completed. Nothing is kept until a load has read the earlier copy, so a page still loading never wipes it.
 * Two tabs on one delivery show the same entry: a change in one reaches the other, so neither completes old amounts.
 */
export function useDeliveryEntryDraft({ deliveryId, userId, open, busy, items, entry, onRestored, notify }: DeliveryEntryDraftInput) {
  const restoredIdRef = useRef<string | null>(null);
  const userIdRef = useLatestRef(userId);
  const onRestoredRef = useLatestRef(onRestored);
  const notifyRef = useLatestRef(notify);
  const itemsRef = useLatestRef(items);
  /** The kept entry as this tab last read or wrote it. */
  const seenTextRef = useRef<string | null>(null);
  const warnedIdRef = useRef<string | null>(null);

  // Both pages are reused across deliveries: the next one reads its own copy first.
  useLayoutEffect(() => () => { restoredIdRef.current = null; }, [deliveryId]);

  const { quantities, issueType, issueNotes } = entry;
  useEffect(() => {
    if (!open || !deliveryId || restoredIdRef.current !== deliveryId || items.length === 0) return;
    const typed = { quantities, issueType, issueNotes };
    // Writing back what was only read could undo a newer change from another tab.
    if (deliveryEntryText(items, typed) === seenTextRef.current) return;
    const kept = keepDeliveryEntry(userId, deliveryId, items, typed);
    seenTextRef.current = keptDeliveryEntryText(userId, deliveryId);
    if (kept || warnedIdRef.current === deliveryId) return;
    warnedIdRef.current = deliveryId;
    notifyRef.current('warning', ENTRY_NOT_KEPT_MESSAGE);
  }, [open, deliveryId, userId, items, quantities, issueType, issueNotes, notifyRef]);

  // A tab put aside can miss the storage event, so it also looks when it is shown again.
  useEffect(() => {
    if (!open || busy || !deliveryId) return;
    const followOtherTab = () => {
      if (restoredIdRef.current !== deliveryId || itemsRef.current.length === 0) return;
      const text = keptDeliveryEntryText(userId, deliveryId);
      if (text === seenTextRef.current) return;
      seenTextRef.current = text;
      onRestoredRef.current(restoreDeliveryEntry(userId, deliveryId, itemsRef.current));
      notifyRef.current('warning', ENTRY_OTHER_TAB_MESSAGE);
    };
    followOtherTab();
    window.addEventListener('storage', followOtherTab);
    window.addEventListener('focus', followOtherTab);
    document.addEventListener('visibilitychange', followOtherTab);
    return () => {
      window.removeEventListener('storage', followOtherTab);
      window.removeEventListener('focus', followOtherTab);
      document.removeEventListener('visibilitychange', followOtherTab);
    };
  }, [open, busy, deliveryId, userId, itemsRef, onRestoredRef, notifyRef]);

  const clear = useCallback((id: string) => {
    clearDeliveryEntry(userIdRef.current, id);
    if (restoredIdRef.current === id) restoredIdRef.current = null;
  }, [userIdRef]);

  /** keepQtys: the amounts on screen, kept as they are after a load-proof refusal. */
  const loadAmounts = useCallback((
    { id, status }: { id: string; status: string }, lines: ReadonlyArray<{ id: string; quantity: number }>, keepQtys?: Record<string, number>,
  ): Record<string, number> => {
    const stillOpen = status === 'scheduled' || status === 'in_progress';
    if (!stillOpen) clear(id);
    // No lines is a failed read, which says nothing about the kept copy.
    if (keepQtys || !stillOpen || lines.length === 0) {
      return Object.fromEntries(lines.map((line) => [line.id, keptQuantity(keepQtys, line.id, line.quantity)]));
    }
    const kept = restoreDeliveryEntry(userIdRef.current, id, lines);
    seenTextRef.current = keptDeliveryEntryText(userIdRef.current, id);
    const firstLoad = restoredIdRef.current !== id;
    if (userIdRef.current) restoredIdRef.current = id;
    // A refresh in the same visit restores silently, unless the plan changed underneath.
    if (kept.notice && (firstLoad || kept.notice.type === 'warning')) {
      onRestoredRef.current(kept);
      notifyRef.current(kept.notice.type, kept.notice.message);
    }
    return kept.quantities;
  }, [clear, userIdRef, onRestoredRef, notifyRef]);

  return { loadAmounts, clear };
}
