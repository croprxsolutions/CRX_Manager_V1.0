import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { loadOrderDepositSummary, type OrderPaymentsLoad } from '../lib/orderDeposits';
import type { OrderDepositSummary } from '../types';
import type { PendingSave, PendingSlot } from './usePendingOrderSave';

export interface OrderPayments {
  load: OrderPaymentsLoad;
  summary: OrderDepositSummary | null;
  /** The last refresh failed: the summary on screen may be out of date until a read succeeds. */
  stale: boolean;
  /** The summary on screen is the latest answer: read, not stale, and no read is running. Only then may a new save be sent. */
  fresh: boolean;
  reload: () => void;
  /** Show a summary a save just returned, without waiting for the next read. */
  setSummary: (summary: OrderDepositSummary) => void;
  /**
   * The one rule for every answer that comes back later (a read, a save, the refresh after a save): take a ticket when
   * the request is sent, and act on its answer only if the ticket still holds. It holds while the same visit to the
   * same order is on screen; another order, a return to this one, or leaving the page voids it.
   */
  ticket: () => () => boolean;
  /**
   * A take, move or release of this order that got no answer, held for the visit (with the page, not the payments
   * panel, so it survives the panel being taken off screen while the order reloads). Another order, a return to this
   * one or leaving the page drops it.
   */
  slot: PendingSlot;
}

type Loaded = { orderId: string; summary: OrderDepositSummary | null; load: Exclude<OrderPaymentsLoad, 'loading'>; stale: boolean; reading: boolean };

/**
 * An order's payments (get_order_deposit_summary). Read again whenever `refreshKey` changes, so posting an invoice or
 * cancelling the order on the page refreshes it. A later read that fails keeps the last good summary and marks it stale.
 * Everything is tied to the visit on screen (see `ticket`): the page is reused across /orders/:id, so a reply, a
 * refusal or a retry that belongs to the order just left can neither show here nor cancel this order's own read.
 */
export function useOrderDepositSummary(orderId: string | undefined, enabled: boolean, refreshKey: unknown): OrderPayments {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  // Only the newest read (or save) of the visit on screen may install its result.
  const seq = useRef(0);
  // One object per visit: this mount, this order id. Its identity is the token; null once the page is left.
  const visit = useRef<{ orderId: string | undefined } | null>(null);
  // A layout effect: it runs as the next order is put on screen, so no late answer of the last one can come between.
  useLayoutEffect(() => {
    const mine = { orderId };
    visit.current = mine;
    return () => { if (visit.current === mine) visit.current = null; };
  }, [orderId]);

  const ticket = useCallback(() => {
    const mine = visit.current;
    return () => mine !== null && visit.current === mine;
  }, []);

  const reload = useCallback(() => {
    if (!orderId || !enabled || visit.current?.orderId !== orderId) return;
    const here = ticket();
    const n = ++seq.current;
    const newest = () => here() && seq.current === n;
    setLoaded((prev) => (prev?.orderId === orderId && prev.summary ? { ...prev, reading: true } : null));
    loadOrderDepositSummary(orderId).then(
      (summary) => { if (newest()) setLoaded({ orderId, summary, load: 'ready', stale: false, reading: false }); },
      (err: unknown) => {
        if (!newest()) return;
        // Read from the message itself: a sales rep who is not on the customer may not see its payments.
        const denied = /^NOT_AUTHORIZED\b/.test(String((err as { message?: unknown } | null)?.message ?? ''));
        setLoaded((prev) => (!denied && prev?.orderId === orderId && prev.summary
          ? { ...prev, stale: true, reading: false }
          : { orderId, summary: null, load: denied ? 'denied' : 'failed', stale: false, reading: false }));
      },
    );
  }, [orderId, enabled, ticket]);

  useEffect(() => { reload(); }, [reload, refreshKey]);

  const [held, setHeld] = useState<{ orderId: string | undefined; here: () => boolean; save: PendingSave } | null>(null);
  const slot: PendingSlot = {
    pending: held && held.orderId === orderId && held.here() ? held.save : null,
    hold: (save) => setHeld({ orderId: visit.current?.orderId, here: ticket(), save }),
    clear: () => setHeld(null),
  };

  const setSummary = useCallback((summary: OrderDepositSummary) => {
    if (summary.order_id !== visit.current?.orderId) return;
    seq.current += 1;
    setLoaded({ orderId: summary.order_id, summary, load: 'ready', stale: false, reading: false });
  }, []);

  const current = enabled && loaded?.orderId === orderId ? loaded : null;
  return {
    load: current?.load ?? 'loading', summary: current?.summary ?? null, stale: current?.stale ?? false,
    fresh: !!current?.summary && !current.stale && !current.reading, reload, setSummary, ticket, slot,
  };
}
