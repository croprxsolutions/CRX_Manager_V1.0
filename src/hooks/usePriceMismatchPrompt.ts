import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { compareToQuote, type QuotePriceAnswer } from '../lib/quotePriceMismatch';
import { trySaveOrderLineReasons, type OrderLineReason, type QuoteLookupLine } from '../lib/quotePriceScreens';
import type { MismatchLine } from '../components/pricing/PriceMismatchReasonDialog';

/** A sale line as the T1.4 check sees it. `chargedCents` is null when the typed price cannot be read exactly. */
export interface PricedLine extends QuoteLookupLine {
  key: string;
  productName: string;
  /** Tells a new line from another at the same product and price once the order is saved. */
  quantity: number;
  chargedCents: number | null;
  /** An existing order line's id (order edit); New Order's lines get theirs after the save. */
  lineId?: string;
}

/**
 * T1.4 on New Order and order edit: the save prompt. `quoteFor` is the page's own answer (useQuotePrices), as its note shows it. `beforeSave(save)`
 * opens the prompt when a line differs from its quote, else runs `save` at once, exactly as before; the prompt's Save
 * runs the same `save`. After the save succeeds the page takes the typed reasons with `takeReasons()`.
 * The typed text is kept here until then, so a refused or failed save reopens the prompt with it. It is kept per line,
 * product, unit and price: a line changed since starts blank. `sale` names what is being saved (the customer, or the order
 * and its edit): when it changes, an open prompt closes and the text goes. An open prompt also closes when a line changes under
 * it (a late "Use $X" answer): `save` holds the form as it was pressed, so the next Save asks again about the new one. `form` names the exact form a save was pressed on:
 * New Order can finish an earlier request, its own or another tab's, and only the reasons given on that form go with it.
 */
export function usePriceMismatchPrompt(lines: PricedLine[], quoteFor: (line: QuoteLookupLine) => QuotePriceAnswer | null | undefined, sale: string) {
  const mismatches: (MismatchLine & { line: PricedLine })[] = lines.flatMap((line) => {
    const quote = quoteFor(line);
    // No one quoted price (another unit, or CRX can't tell): there is no difference to give a reason for.
    if (!quote?.comparable || line.chargedCents === null) return [];
    const c = compareToQuote(line.chargedCents, quote);
    return c.mismatch && c.quotedCents !== null ? [{
      key: line.key, productName: line.productName, chargedCents: line.chargedCents, quotedCents: c.quotedCents,
      quoteNumber: quote.quote_number, unit: quote.unit_size, line,
    }] : [];
  });
  const [open, setOpen] = useState(false);
  const pendingSave = useRef<(() => void) | null>(null);
  const reasons = useRef(new Map<string, { line: PricedLine; quotedCents: number; reason: string }[]>());
  const pendingForm = useRef('');
  const [typed, setTyped] = useState<Record<string, string>>({});
  useEffect(() => { setOpen(false); setTyped({}); }, [sale]);
  // Before paint, so the prompt is never seen, or saved, with a price its `save` does not hold.
  const pricedNow = JSON.stringify(lines.map((l) => [l.key, l.productId, l.unitSize, l.quantity, l.chargedCents]));
  useLayoutEffect(() => { setOpen(false); }, [pricedNow]);
  const typedKey = (m: (typeof mismatches)[number]) => JSON.stringify([m.key, m.line.productId, m.line.unitSize, m.chargedCents, m.quotedCents]);
  const typedFor = (m: (typeof mismatches)[number]) => typed[typedKey(m)] ?? '';

  const beforeSave = (save: () => void, form = '') => {
    reasons.current.set(form, []);
    pendingForm.current = form;
    if (mismatches.length === 0) { save(); return; }
    pendingSave.current = save;
    setOpen(true);
  };

  const dialogProps = {
    open,
    lines: mismatches.map(({ line: _line, ...shown }) => shown),
    reasons: Object.fromEntries(mismatches.map((m) => [m.key, typedFor(m)])),
    onReasonChange: (key: string, value: string) => {
      const m = mismatches.find((x) => x.key === key);
      if (m) setTyped((t) => ({ ...t, [typedKey(m)]: value }));
    },
    onBack: () => setOpen(false),
    onSave: () => {
      setOpen(false);
      reasons.current.set(pendingForm.current, mismatches.map((m) => ({ line: m.line, quotedCents: m.quotedCents, reason: typedFor(m) })));
      pendingSave.current?.();
    },
  };

  /** Call only once the save has succeeded: the next prompt starts blank. A form never pressed here has none, and clears nothing. */
  const takeReasons = (form = '') => {
    const taken = reasons.current.get(form);
    if (!taken) return [];
    reasons.current.delete(form);
    setTyped({});
    return taken;
  };

  /**
   * Sends the reasons typed for this save, once its order exists; true when all were kept or nothing was typed. Never throws.
   * `existingLineIds`: the order's lines before this save (order edit), never given a new line's reason.
   * `orderVersion`: the version that save answered (order edit): a reason never goes to a later price.
   */
  const sendReasons = async (orderId: string, userId: string, existingLineIds: string[] = [], form = '', orderVersion?: number | null) => {
    const typed = takeReasons(form).flatMap(({ line, quotedCents, reason }): OrderLineReason[] => (line.chargedCents === null || !reason.trim() ? []
      : [{ lineId: line.lineId, productId: line.productId, unitSize: line.unitSize, quantity: line.quantity, chargedCents: line.chargedCents, quotedCents, reason }]));
    return typed.length === 0 ? true : trySaveOrderLineReasons(orderId, typed, userId, existingLineIds, ...(orderVersion ? [orderVersion] : []));
  };

  return { mismatches, beforeSave, dialogProps, takeReasons, sendReasons };
}
