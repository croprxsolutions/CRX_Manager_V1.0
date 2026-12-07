/** M14: the customer's opening balances for Customer › Financials (get_customer_opening_balances: names for admins only). */
import { useCallback, useEffect, useState } from 'react';
import { Sentry } from '../../lib/sentry';
import { toSentryError } from '../../lib/sentryError';
import { loadOpeningBalances, type OpeningBalance } from '../../lib/openingBalances';

const EXPECTED_REFUSAL = /^(CUSTOMER_SCOPE_DENIED|PAGE_ACCESS_DENIED)\b/;

export function useOpeningBalances(customerId: string | undefined, active: boolean) {
  // Kept with the customer it belongs to, so another customer's lines never show while the next read is out.
  const [loaded, setLoaded] = useState<{ customerId: string; items: OpeningBalance[]; failed?: boolean } | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!customerId || !active) return;
    let live = true;
    if (tick > 0) setLoaded(null);
    // A failed read (or a rep not on the customer's split) only leaves the lines out; the balance comes from aging.
    loadOpeningBalances(customerId).then((items) => { if (live) setLoaded({ customerId, items }); })
      .catch((err) => {
        // A rep not on the split, or a role with Customers hidden, is refused as expected: no lines, no report.
        const expected = EXPECTED_REFUSAL.test(String((err as { message?: unknown } | null)?.message ?? ''));
        if (!expected) Sentry.captureException(toSentryError(err), { extra: { context: 'm14_opening_balances' } });
        if (live) setLoaded({ customerId, items: [], failed: !expected });
      });
    return () => { live = false; };
  }, [customerId, active, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  const ready = !!loaded && loaded.customerId === customerId;
  // ready: this customer's list has been read or has failed (the dialog's Record waits for it; a failure is said there).
  return { items: ready ? loaded.items : [], ready, failed: ready && !!loaded.failed, reload };
}
