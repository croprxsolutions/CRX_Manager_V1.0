import { useEffect, useState, type ReactNode } from 'react';
import { lineCents } from '../../lib/quotePriceScreens';
import { alsoOnText, changedText, ownUnit, unitChangedText, type ChangeViewer, type ChangingLine } from '../../lib/changeProductText';
import type { Product } from '../../types';
import LineNote from './LineNote';
import type { NewOrderLine } from './NewOrderLineParts';

interface Args extends ChangeViewer {
  /** The lines with a product, in line order (line N = index + 1). */
  lines: NewOrderLine[];
  customerId: string;
  /** The unit the line's quantity was typed in: on a rush order the line shows the product's own instead. */
  typedUnitOf: (line: NewOrderLine) => string | null;
  /** The new product's tier price, or null when it has none. */
  tierPriceOf: (product: Product) => number | null;
  /** Puts the product on the line at its tier price; the quantity stays. */
  replace: (key: string, product: Product) => void;
  toast: (type: 'warning', message: string) => void;
}

const focusSoon = (id: string) => requestAnimationFrame(() => document.getElementById(id)?.focus());

/**
 * T1.6: "Change product" on a New Order line: which line's picker is open, and the message under a changed line. Screen
 * state only, by line key: never in the line, the draft or the request.
 */
export function useChangeProduct(a: Args) {
  const [changingKey, setChangingKey] = useState<string | null>(null);
  const [notes, setNotes] = useState<ReadonlyMap<string, { stamp: string; unit: string | null; was: ChangingLine; tierPrice: number | null; customerId: string }>>(new Map());
  const at = a.lines.findIndex((l) => l._key === changingKey);

  // The message goes with the quantity, unit size and product it was written for; a price edit leaves it. Cleared, not
  // hidden: typing the old quantity back never brings it back.
  const stampOf = (key: string, productId: string, quantity: number, unitSize: string | null) =>
    JSON.stringify([key, productId, quantity, unitSize || null]);
  const stampsKey = JSON.stringify(a.lines.map((l) => [l._key, stampOf(l._key, l.product_id, l.quantity, l.unit_size)]));
  useEffect(() => {
    const now = new Map(JSON.parse(stampsKey) as [string, string][]);
    setNotes((prev) => {
      const next = new Map([...prev].filter(([key, note]) => now.get(key) === note.stamp));
      return next.size === prev.size ? prev : next;
    });
  }, [stampsKey]);
  // Another customer can be on another tier. Dropped for good: clearing a customer leaves the line at that customer's price.
  useEffect(() => {
    setNotes((prev) => ([...prev.values()].every((note) => note.tierPrice === null || note.customerId === a.customerId) ? prev
      : new Map([...prev].map(([key, note]) => [key, note.customerId === a.customerId ? note : { ...note, tierPrice: null }]))));
  }, [a.customerId]);

  const pick = (product: Product) => {
    const line = a.lines[at];
    if (!line || product.id === line.product_id) return;
    const other = a.lines.findIndex((l, i) => i !== at && l.product_id === product.id) + 1;
    a.replace(line._key, product);
    setNotes((prev) => new Map(prev).set(line._key, {
      stamp: stampOf(line._key, product.id, line.quantity, a.priceLater ? ownUnit(product) : product.unit_size),
      unit: unitChangedText(a.typedUnitOf(line), a.priceLater ? ownUnit(product) : product.unit_size),
      was: line, tierPrice: a.tierPriceOf(product), customerId: a.customerId,
    }));
    if (other) {
      a.toast('warning', `${product.product_name} is already on line ${other}. Line ${at + 1} now has it too. If you didn't mean this, change line ${at + 1} or remove it.`);
    }
    setChangingKey(null);
    focusSoon(`order-line-qty-${line._key}`);
  };

  const cancel = () => {
    setChangingKey(null);
    if (changingKey) focusSoon(`order-line-change-${changingKey}`);
  };

  const noteFor = (item: NewOrderLine): ReactNode => {
    const note = notes.get(item._key);
    if (!note || note.stamp !== stampOf(item._key, item.product_id, item.quantity, item.unit_size)) return null;
    // Read from the lines as they are now: the other line can change or go.
    const also = alsoOnText(item, a.lines.flatMap((l, i) => (l._key !== item._key && l.product_id === item.product_id ? [{ n: i + 1, quantity: l.quantity, unit_size: l.unit_size }] : [])));
    const checks = [note.unit, also].filter((text) => text !== null);
    // A price typed since is not the tier price, so the message names none.
    const atTier = note.customerId === a.customerId && note.tierPrice !== null && lineCents(item.price_per_unit) === lineCents(note.tierPrice);
    return (
      <LineNote tone={checks.length > 0 ? 'amber' : 'grey'} role="status">
        {checks.map((text) => <p key={text} className="font-semibold">{text}</p>)}
        <p>{changedText(note.was, atTier ? note.tierPrice : null, a)}</p>
      </LineNote>
    );
  };

  return { at, start: setChangingKey, pick, cancel, noteFor };
}
