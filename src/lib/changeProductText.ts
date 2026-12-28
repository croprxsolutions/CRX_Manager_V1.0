// T1.6: the words New Order shows when a line's product is changed in place (boards NoChg, NoAfter and NoSame).
import { formatUSD } from './money';

export interface ChangingLine {
  product_name: string;
  quantity: number;
  notes: string | null;
  unit_size: string | null;
  price_per_unit: number;
  price_override: number | null;
}
export interface ChangeViewer { isAdmin: boolean; isFieldStaff: boolean; priceLater: boolean }

const list = (parts: string[]) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);
const sentence = (text: string) => `${text[0].toUpperCase()}${text.slice(1)}.`;
/** What the line keeps. A rush order stores no line notes, so it says nothing of the note. */
const keeps = (line: ChangingLine, v: ChangeViewer, quantity: string) =>
  list([...(line.quantity > 0 ? [quantity] : []), ...(line.notes && !v.priceLater ? ['note'] : [])]);

/** In the picker, after "Replacing X. ": what the line keeps and what changes with the product. */
export function replacingText(line: ChangingLine, v: ChangeViewer): string {
  const kept = keeps(line, v, `quantity (${line.quantity.toLocaleString()})`);
  const showsPrice = !v.isFieldStaff && !v.priceLater;
  const typed = line.price_override != null;
  const changes = list([
    ...(showsPrice ? [typed ? `your typed price ${formatUSD(line.price_per_unit)}` : 'price'] : []),
    'unit size', ...(v.isAdmin ? ['cost'] : []),
  ]);
  return [...(kept ? [`Keeps ${kept}.`] : []), sentence(`${changes} will change`), ...(v.priceLater && !v.isFieldStaff ? ['Priced later.'] : [])].join(' ');
}

/** Under the changed line: what it was, what stayed and its price now. `tierPrice` null: the new product has none. */
export function changedText(line: ChangingLine, tierPrice: number | null, v: ChangeViewer): string {
  const kept = keeps(line, v, 'quantity');
  const parts = [`Was ${line.product_name}.`, ...(kept ? [sentence(`${kept} kept`)] : [])];
  if (v.isFieldStaff) return parts.join(' ');
  if (v.priceLater) return [...parts, 'Priced later.'].join(' ');
  if (tierPrice === null) return parts.join(' ');
  const now = formatUSD(tierPrice);
  return [...parts, line.price_override != null ? `Your typed price ${formatUSD(line.price_per_unit)} is now the tier price ${now}.` : `Now at the tier price ${now}.`].join(' ');
}

const unit = (size: string | null | undefined) => size?.trim() || 'blank';
/** The same quantity can mean another amount in another unit size, so it is asked about. Null: the unit size is the same. */
export const unitChangedText = (was: string | null | undefined, now: string | null | undefined): string | null =>
  (unit(was) === unit(now) ? null : `Check the quantity: the unit size was ${unit(was)}, now ${unit(now)}.`);

/** The other lines with the changed line's product; the sum only when every one has the same unit size. */
export function alsoOnText(line: { quantity: number; unit_size: string | null }, others: { n: number; quantity: number; unit_size: string | null }[]): string | null {
  if (others.length === 0) return null;
  const where = `Also on ${others.length === 1 ? 'line' : 'lines'} ${list(others.map((o) => String(o.n)))}`;
  const size = line.unit_size?.trim();
  if (!size || others.some((o) => o.unit_size?.trim() !== size)) return `${where} of this order.`;
  const sum = others.reduce((s, o) => s + o.quantity, line.quantity);
  return `${where}: ${sum.toLocaleString(undefined, { maximumFractionDigits: 4 })} ${size} together on this order.`;
}
