/**
 * M14: the customer's opening balances on Customer › Financials (AR Summary). Everyone who can see the card sees the
 * lines; only admins see who entered them (design G: rep and Office read only, no "by" name).
 */
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { FileClock } from 'lucide-react';
import { supabase } from '../../lib/db';
import { Sentry } from '../../lib/sentry';
import { toSentryError } from '../../lib/sentryError';
import { loadOpeningBalances, openingLineText, type OpeningBalance } from '../../lib/openingBalances';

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

export default function OpeningBalanceLines({ items, names, isAdmin }: { items: OpeningBalance[]; names: Map<string, string>; isAdmin: boolean }) {
  if (items.length === 0) return null;
  return (
    <ul className="mt-3 flex flex-col gap-1.5 border-t border-gray-100 pt-3">
      {items.map((o) => (
        <li key={`${o.kind}-${o.invoiceId ?? o.day}-${o.cents}`} className="flex items-start gap-2 text-sm text-nav-dark">
          <FileClock className="mt-0.5 h-4 w-4 shrink-0 text-secondary" aria-hidden="true" />
          <span className="min-w-0">
            {openingLineText(o, isAdmin && o.createdBy ? names.get(o.createdBy) || null : null)}
            {' · '}
            {o.invoiceId
              ? <Link to={`/invoices/${o.invoiceId}`} className="inline-block py-1 font-semibold text-crx-green underline-offset-2 hover:underline">{o.invoiceNumber}</Link>
              : <span className="text-secondary">now prepay</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}
