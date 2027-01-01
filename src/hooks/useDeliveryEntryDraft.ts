import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import {
  clearDeliveryEntry, keepDeliveryEntry, restoreDeliveryEntry, type DeliveryEntry, type RestoredDeliveryEntry,
} from '../lib/deliveryEntryDraft';
import { keptQuantity } from '../lib/deliveryEvidence';
import { useLatestRef } from './useLatestRef';

interface DeliveryEntryDraftInput {
  deliveryId: string | undefined;
  userId: string | undefined;
  /** The delivery on screen can still be completed. */
  open: boolean;
  items: ReadonlyArray<{ id: string; quantity: number }>;
  entry: DeliveryEntry;
  /** An earlier copy was found: show its issue report and its notice. */
  onRestored: (kept: RestoredDeliveryEntry, notice: NonNullable<RestoredDeliveryEntry['notice']>) => void;
}

/**
 * Keeps what was typed on an open delivery through a page reload (deliveryEntryDraft). Used by both delivery
 * completion screens: `loadAmounts` turns each load's lines into the amounts to show, and `clear` runs once the
 * delivery is completed. Nothing is kept until a load has read the earlier copy, so a page still loading never wipes it.
 */
export function useDeliveryEntryDraft({ deliveryId, userId, open, items, entry, onRestored }: DeliveryEntryDraftInput) {
  const restoredIdRef = useRef<string | null>(null);
  const userIdRef = useLatestRef(userId);
  const onRestoredRef = useLatestRef(onRestored);

  // Both pages are reused across deliveries: the next one reads its own copy first.
  useLayoutEffect(() => () => { restoredIdRef.current = null; }, [deliveryId]);

  const { quantities, issueType, issueNotes } = entry;
  useEffect(() => {
    if (!open || !deliveryId || restoredIdRef.current !== deliveryId || items.length === 0) return;
    keepDeliveryEntry(userId, deliveryId, items, { quantities, issueType, issueNotes });
  }, [open, deliveryId, userId, items, quantities, issueType, issueNotes]);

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
    const firstLoad = restoredIdRef.current !== id;
    if (userIdRef.current) restoredIdRef.current = id;
    // A refresh in the same visit restores silently, unless the plan changed underneath.
    if (kept.notice && (firstLoad || kept.notice.type === 'warning')) onRestoredRef.current(kept, kept.notice);
    return kept.quantities;
  }, [clear, userIdRef, onRestoredRef]);

  return { loadAmounts, clear };
}
