import { useEffect, useState, type ReactNode } from 'react';
import { lineCents } from '../../lib/quotePriceScreens';
import { alsoOnText, changedText, type ChangeViewer, type ChangingLine } from '../../lib/changeProductText';
import type { Product } from '../../types';
import LineNote from './LineNote';
import type { NewOrderLine } from './NewOrderLineParts';

interface Args extends ChangeViewer {
  /** The lines with a product, in line order (line N = index + 1). */
  lines: NewOrderLine[];
  customerId: string;
  /** The line's unit size as entered: on a rush order the line shows the product's own instead. */
  enteredUnitOf: (line: NewOrderLine) => string | null;
  /** That the quantity was typed in another unit than the line's, or null. Read from the line, so no change of product and no reload loses it. */
  unitTextFor: (line: NewOrderLine) => string | null;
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
  const [notes, setNotes] = useState<ReadonlyMap<string, { stamp: string; was: ChangingLine; tierPrice: number | null; customerId: string }>>(new Map());
  const at = a.lines.findIndex((l) => l._key === changingKey);

  // The message goes with the quantity, unit size and product it was written for; a price edit leaves it. Cleared, not
  // hidden: typing the old quantity back never brings it back.
  const stampOf = (key: string, productId: string, quantity: number, enteredUnit: string | null) =>
    JSON.stringify([key, productId, quantity, enteredUnit]);
  const stampNow = (l: NewOrderLine) => stampOf(l._key, l.product_id, l.quantity, a.enteredUnitOf(l));
  const stampsKey = JSON.stringify(a.lines.map((l) => [l._key, stampNow(l)]));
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
      stamp: stampOf(line._key, product.id, line.quantity, product.unit_size?.trim() || null),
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
    const unitText = a.unitTextFor(item);
    const check = unitText && <p className="font-semibold">{unitText}</p>;
    const note = notes.get(item._key);
    // After a reload the line still knows its unit, not the product it was.
    if (!note || note.stamp !== stampNow(item)) return check && <LineNote tone="amber" role="status">{check}</LineNote>;
    // Read from the lines as they are now: the other line can change or go.
    const also = alsoOnText(item, a.lines.flatMap((l, i) => (l._key !== item._key && l.product_id === item.product_id ? [{ n: i + 1, quantity: l.quantity, unit_size: l.unit_size }] : [])));
    // A price typed since is not the tier price, so the message names none.
    const atTier = note.customerId === a.customerId && note.tierPrice !== null && lineCents(item.price_per_unit) === lineCents(note.tierPrice);
    return (
      <LineNote tone={check || also ? 'amber' : 'grey'} role="status">
        {check}
        {also && <p className="font-semibold">{also}</p>}
        <p>{changedText(note.was, atTier ? note.tierPrice : null, a)}</p>
      </LineNote>
    );
  };

  return { at, start: setChangingKey, pick, cancel, noteFor };
}
