import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Sentry } from '../lib/sentry';
import { fetchQuotePriceForLine, quoteCheckedOrderItemIds, type QuoteLookupLine } from '../lib/quotePriceScreens';
import type { QuotePriceForLine } from '../lib/quotePriceMismatch';

const lookupKey = (line: QuoteLookupLine) => JSON.stringify([line.productId, line.unitSize ?? '', line.quoteItemId ?? '']);
// A Supabase error is a plain object: log its message and code, never "[object Object]".
const errorOf = (error: unknown) => {
  if (error instanceof Error) return error;
  const e = (typeof error === 'object' && error !== null ? error : {}) as { message?: unknown; code?: unknown };
  return new Error(typeof e.message === 'string' ? `${e.message}${typeof e.code === 'string' ? ` (${e.code})` : ''}` : String(error));
};
const report = (error: unknown, context: string) => Sentry.captureException(errorOf(error), { extra: { context } });
const ask = (customerId: string, line: QuoteLookupLine) =>
  fetchQuotePriceForLine(customerId, { productId: line.productId, unitSize: line.unitSize, quoteItemId: line.quoteItemId ?? null });

/**
 * T1.4: the quote price for each line on screen (get_quote_price_for_line), one call per distinct product, unit and
 * quote line. `enabled` is the caller's gate: an admin or a sales rep (the database refuses Office) on a sale that is
 * not a booking draw. `session` is the page's edit session (Edit Order opened, invoice loaded, draft restored): a new
 * value, or a new customer, throws every answer away and asks again (R74). The answer for a line is undefined while
 * loading or after a failed lookup, so a screen shows no note and asks nothing: a lookup never blocks a sale.
 * `recheck` asks again now, for the Use button: the price a person applies is never a remembered answer.
 */
export function useQuotePrices(customerId: string, lines: QuoteLookupLine[], enabled: boolean, session: number | string = 0) {
  // Every change of customer or session is a new round, so A -> B -> A never shows the first A round's answers.
  const key = JSON.stringify([customerId, session]);
  const [round, setRound] = useState({ key, n: 0 });
  if (round.key !== key) setRound({ key, n: round.n + 1 });
  const scope = JSON.stringify([key, round.key === key ? round.n : round.n + 1]);
  const [answers, setAnswers] = useState<{ scope: string; byKey: ReadonlyMap<string, QuotePriceForLine | null> }>(
    () => ({ scope: '', byKey: new Map() }),
  );
  // The keys asked in this session, so a lookup is not repeated on every render. A failed key is taken out again:
  // it is asked at the next session or the next change of the lines.
  const asked = useRef<{ scope: string; keys: Set<string> }>({ scope: '', keys: new Set() });
  const wanted = enabled && customerId
    ? JSON.stringify([...new Map(lines.filter((l) => l.productId).map((l) => [lookupKey(l), l])).values()])
    : '[]';

  // Two lines with the same product and unit share a key: only the newest request's answer is kept (item 4).
  const newest = useRef(new Map<string, number>());
  const askNewest = useCallback(async (line: QuoteLookupLine) => {
    const key = lookupKey(line);
    const n = (newest.current.get(key) ?? 0) + 1;
    newest.current.set(key, n);
    const answer = await ask(customerId, line);
    return { answer, isNewest: newest.current.get(key) === n };
  }, [customerId]);
  const store = useCallback((key: string, answer: QuotePriceForLine | null) => {
    if (asked.current.scope !== scope) return;
    setAnswers((prev) => ({ scope, byKey: new Map(prev.scope === scope ? prev.byKey : []).set(key, answer) }));
  }, [scope]);

  useEffect(() => {
    const todo = (JSON.parse(wanted) as QuoteLookupLine[]);
    if (todo.length === 0) return;
    // A short pause, so a unit typed letter by letter is looked up once.
    const timer = setTimeout(() => {
      if (asked.current.scope !== scope) asked.current = { scope, keys: new Set() };
      const round = asked.current;
      for (const line of todo) {
        const key = lookupKey(line);
        if (round.keys.has(key)) continue;
        round.keys.add(key);
        askNewest(line).then(({ answer, isNewest }) => { if (isNewest) store(key, answer); }, (error: unknown) => {
          round.keys.delete(key);
          report(error, 'get_quote_price_for_line');
        });
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [customerId, scope, wanted, store, askNewest]);

  const quoteFor = useCallback(
    (line: QuoteLookupLine): QuotePriceForLine | null | undefined => (
      enabled && answers.scope === scope ? answers.byKey.get(lookupKey(line)) : undefined
    ),
    [enabled, answers, scope],
  );
  const recheck = useCallback(async (line: QuoteLookupLine): Promise<QuotePriceForLine | null> => {
    try {
      const { answer, isNewest } = await askNewest(line);
      if (isNewest) store(lookupKey(line), answer);
      return answer;
    } catch (error) {
      report(error, 'get_quote_price_for_line (Use)');
      throw error;
    }
  }, [askNewest, store]);
  return { quoteFor, recheck };
}

/** An invoice line as the check sees it: its order line, whose quote line (if any) it is compared with. */
interface InvoiceLookupLine extends QuoteLookupLine {
  orderItemId: string;
}

/**
 * The invoice's version: the lines' order lines are read first, and only a line of the invoice customer's own order
 * that is not a booking draw is looked up and answered (`quoteCheckedOrderItemIds`): a split-bill payer's invoice gets
 * no note. Until that read answers, or if it fails, nothing is looked up. `session` as in `useQuotePrices`.
 */
export function useInvoiceQuotePrices(customerId: string, lines: InvoiceLookupLine[], enabled: boolean, session: number | string = 0) {
  const [checked, setChecked] = useState<{ key: string; ids: ReadonlySet<string> } | null>(null);
  const orderItemKey = enabled && customerId ? JSON.stringify([customerId, String(session), ...new Set(lines.map((l) => l.orderItemId))]) : '';
  // A new set of lines forgets the last result, so returning to a set checked before waits for its new check (item 6).
  const [checking, setChecking] = useState(orderItemKey);
  if (checking !== orderItemKey) { setChecking(orderItemKey); setChecked(null); }
  useEffect(() => {
    if (!orderItemKey) return;
    const [forCustomer, , ...ids] = JSON.parse(orderItemKey) as string[];
    let live = true;
    quoteCheckedOrderItemIds(ids, forCustomer).then((ok) => { if (live) setChecked({ key: orderItemKey, ids: ok }); },
      (error: unknown) => report(error, 'invoice_quote_checked_lines'));
    return () => { live = false; };
  }, [orderItemKey]);
  const known = checked?.key === orderItemKey ? checked.ids : null;
  const { quoteFor, recheck } = useQuotePrices(customerId, known ? lines.filter((l) => known.has(l.orderItemId)) : [], enabled && known !== null, session);
  // The result for the lines as they are when a Use answer lands (F1): pending or failed for the current set, or the
  // line left out, and the answer is dropped (undefined) so no price is written.
  const knownNow = useRef(known);
  useLayoutEffect(() => { knownNow.current = known; });
  return {
    quoteFor: useCallback((line: InvoiceLookupLine) => (known?.has(line.orderItemId) ? quoteFor(line) : undefined), [known, quoteFor]),
    recheck: useCallback(async (line: InvoiceLookupLine) => {
      if (!known?.has(line.orderItemId)) return null;
      const answer = await recheck(line);
      return knownNow.current?.has(line.orderItemId) ? answer : undefined;
    }, [known, recheck]),
  };
}
