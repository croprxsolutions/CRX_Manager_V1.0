/** M14: the customer's opening balances for Customer › Financials (get_customer_opening_balances: names for admins only). */
import { useCallback, useEffect, useState } from 'react';
import { Sentry } from '../../lib/sentry';
import { toSentryError } from '../../lib/sentryError';
import { loadOpeningBalances, type OpeningBalance } from '../../lib/openingBalances';

export function useOpeningBalances(customerId: string | undefined, active: boolean) {
  // Kept with the customer it belongs to, so another customer's lines never show while the next read is out.
  const [loaded, setLoaded] = useState<{ customerId: string; items: OpeningBalance[] } | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!customerId || !active) return;
    let live = true;
    if (tick > 0) setLoaded(null);
    // A failed read (or a rep not on the customer's split) only leaves the lines out; the balance comes from aging.
    loadOpeningBalances(customerId).then((items) => { if (live) setLoaded({ customerId, items }); })
      .catch((err) => Sentry.captureException(toSentryError(err), { extra: { context: 'm14_opening_balances' } }));
    return () => { live = false; };
  }, [customerId, active, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  const ready = !!loaded && loaded.customerId === customerId;
  // ready: this customer's list has been read (the dialog waits for it, so its "already recorded" checks are complete).
  return { items: ready ? loaded.items : [], ready, reload };
}
