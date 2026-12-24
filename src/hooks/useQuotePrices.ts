import { useCallback, useEffect, useRef, useState } from 'react';
import { Sentry } from '../lib/sentry';
import { fetchQuotePriceForLine, quoteCheckedOrderItemIds, type QuoteLookupLine } from '../lib/quotePriceScreens';
import type { QuotePriceForLine } from '../lib/quotePriceMismatch';

const lookupKey = (line: QuoteLookupLine) => JSON.stringify([line.productId, line.unitSize ?? '', line.quoteItemId ?? '']);

/**
 * T1.4: the quote price for each line on screen (get_quote_price_for_line), one call per distinct product, unit and
 * quote line, kept for the page and started again for a new customer. `enabled` is the caller's gate: an admin or a
 * sales rep (the database refuses Office) on a sale that is not a booking draw. The answer for a line is undefined
 * while loading or after a failed lookup, so a screen shows no note and asks nothing: a lookup never blocks a sale.
 */
export function useQuotePrices(customerId: string, lines: QuoteLookupLine[], enabled: boolean) {
  const [answers, setAnswers] = useState<{ customerId: string; byKey: ReadonlyMap<string, QuotePriceForLine | null> }>(
    () => ({ customerId: '', byKey: new Map() }),
  );
  // The keys already asked for this customer, answered or not, so a failure is not retried on every render.
  const asked = useRef<{ customerId: string; keys: Set<string> }>({ customerId: '', keys: new Set() });
  const wanted = enabled && customerId
    ? JSON.stringify([...new Map(lines.filter((l) => l.productId).map((l) => [lookupKey(l), l])).values()])
    : '[]';

  useEffect(() => {
    const todo = (JSON.parse(wanted) as QuoteLookupLine[]);
    if (todo.length === 0) return;
    // A short pause, so a unit typed letter by letter is looked up once.
    const timer = setTimeout(() => {
      if (asked.current.customerId !== customerId) asked.current = { customerId, keys: new Set() };
      const round = asked.current;
      for (const line of todo) {
        const key = lookupKey(line);
        if (round.keys.has(key)) continue;
        round.keys.add(key);
        fetchQuotePriceForLine(customerId, { productId: line.productId, unitSize: line.unitSize, quoteItemId: line.quoteItemId ?? null })
          .then((answer) => {
            if (asked.current !== round) return;
            setAnswers((prev) => ({
              customerId,
              byKey: new Map(prev.customerId === customerId ? prev.byKey : []).set(key, answer),
            }));
          }, (error: unknown) => {
            Sentry.captureException(error instanceof Error ? error : new Error(String(error)), { extra: { context: 'get_quote_price_for_line' } });
          });
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [customerId, wanted]);

  return useCallback(
    (line: QuoteLookupLine): QuotePriceForLine | null | undefined => (
      enabled && answers.customerId === customerId ? answers.byKey.get(lookupKey(line)) : undefined
    ),
    [enabled, answers, customerId],
  );
}

/** An invoice line as the check sees it: its order line, whose quote line (if any) it is compared with. */
interface InvoiceLookupLine extends QuoteLookupLine {
  orderItemId: string;
}

/**
 * The invoice's version: the lines' order lines are read first, and only a line of the invoice customer's own order
 * that is not a booking draw is looked up and answered (`quoteCheckedOrderItemIds`): a split-bill payer's invoice gets
 * no note. Until that read answers, or if it fails, nothing is looked up.
 */
export function useInvoiceQuotePrices(customerId: string, lines: InvoiceLookupLine[], enabled: boolean) {
  const [checked, setChecked] = useState<{ key: string; ids: ReadonlySet<string> } | null>(null);
  const orderItemKey = enabled && customerId ? JSON.stringify([customerId, ...new Set(lines.map((l) => l.orderItemId))]) : '';
  useEffect(() => {
    if (!orderItemKey) return;
    const [forCustomer, ...ids] = JSON.parse(orderItemKey) as string[];
    let live = true;
    quoteCheckedOrderItemIds(ids, forCustomer).then((ok) => { if (live) setChecked({ key: orderItemKey, ids: ok }); }, (error: unknown) => {
      Sentry.captureException(error instanceof Error ? error : new Error(String(error)), { extra: { context: 'invoice_quote_checked_lines' } });
    });
    return () => { live = false; };
  }, [orderItemKey]);
  const known = checked?.key === orderItemKey ? checked.ids : null;
  const quoteFor = useQuotePrices(customerId, known ? lines.filter((l) => known.has(l.orderItemId)) : [], enabled && known !== null);
  return useCallback((line: InvoiceLookupLine) => (known?.has(line.orderItemId) ? quoteFor(line) : undefined), [known, quoteFor]);
}
