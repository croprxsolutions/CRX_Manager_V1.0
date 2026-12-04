/** M14: the customer's opening balances for Customer › Financials, with who entered them (admins only). */
import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../../lib/db';
import { Sentry } from '../../lib/sentry';
import { toSentryError } from '../../lib/sentryError';
import { loadOpeningBalances, type OpeningBalance } from '../../lib/openingBalances';

export function useOpeningBalances(customerId: string | undefined, isAdmin: boolean, active: boolean) {
  const [items, setItems] = useState<OpeningBalance[]>([]);
  const [names, setNames] = useState<Map<string, string>>(new Map());
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!customerId || !active) return;
    let live = true;
    setItems([]); setNames(new Map());
    // A failed read only leaves the lines out; the balance above still comes from aging.
    loadOpeningBalances(customerId).then(async (rows) => {
      if (!live) return;
      setItems(rows);
      const ids = [...new Set(rows.map((r) => r.createdBy).filter((x): x is string => !!x))];
      if (!isAdmin || ids.length === 0) return;
      const { data, error } = await supabase.from('profiles').select('id, full_name').in('id', ids);
      if (error) throw new Error(error.message);
      if (live) setNames(new Map((data ?? []).map((p) => [p.id as string, (p.full_name as string | null) ?? ''])));
    }).catch((err) => Sentry.captureException(toSentryError(err), { extra: { context: 'm14_opening_balances' } }));
    return () => { live = false; };
  }, [customerId, isAdmin, active, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { items, names, reload };
}
