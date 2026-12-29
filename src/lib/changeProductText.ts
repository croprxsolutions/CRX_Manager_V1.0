// T1.6: the words New Order shows when a line's product is changed in place (boards NoChg, NoAfter and NoSame).
import { formatUSD } from './money';

export interface ChangingLine {
  product_name: string;
  quantity: number;
  unit_size: string | null;
  price_per_unit: number;
  price_override: number | null;
}
export interface ChangeViewer { isAdmin: boolean; isFieldStaff: boolean; priceLater: boolean }

const list = (parts: string[]) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);
const sentence = (text: string) => `${text[0].toUpperCase()}${text.slice(1)}.`;
/** An emptied price box is an override of 0: nothing was typed. */
const typedPrice = (line: ChangingLine) => (line.price_override != null && line.price_per_unit > 0 ? formatUSD(line.price_per_unit) : null);
/** In the picker, after "Replacing X. ": what the line keeps and what changes with the product. Nothing of the line's note: no order stores it. */
export function replacingText(line: ChangingLine, v: ChangeViewer): string {
  const showsPrice = !v.isFieldStaff && !v.priceLater;
  const typed = typedPrice(line);
  const changes = list([
    ...(showsPrice ? [typed ? `your typed price ${typed}` : 'price'] : []),
    'unit size', ...(v.isAdmin ? ['cost'] : []),
  ]);
  return [...(line.quantity > 0 ? [`Keeps quantity (${line.quantity.toLocaleString()}).`] : []), sentence(`${changes} will change`), ...(v.priceLater && !v.isFieldStaff ? ['Priced later.'] : [])].join(' ');
}

/** Under the changed line: what it was, what stayed and its price now. `tierPrice` null: the new product has none, or the line is no longer at it. */
export function changedText(line: ChangingLine, tierPrice: number | null, v: ChangeViewer): string {
  const parts = [`Was ${line.product_name}.`, ...(line.quantity > 0 ? ['Quantity kept.'] : [])];
  if (v.isFieldStaff) return parts.join(' ');
  if (v.priceLater) return [...parts, 'Priced later.'].join(' ');
  if (tierPrice === null) return parts.join(' ');
  const now = formatUSD(tierPrice);
  const typed = typedPrice(line);
  return [...parts, typed ? `Your typed price ${typed} is now the tier price ${now}.` : `Now at the tier price ${now}.`].join(' ');
}

const unit = (size: string | null | undefined) => size?.trim() || 'blank';
// The two pairs of names unit_conversions gives one size (_unit_matches_stock_unit); a pair added there and not here only asks once too often.
const ONE_UNIT: Record<string, string> = { unit: 'ea', 'fl oz': 'oz' };
/** Spaces, capitals and a second name (Ea and Unit, oz and fl oz) make no other unit, as the database compares them. */
export const sameUnit = (a: string | null | undefined, b: string | null | undefined): boolean => {
  const [x, y] = [a, b].map((s) => unit(s).replace(/\s+/g, ' ').toLowerCase()).map((s) => ONE_UNIT[s] ?? s);
  return x === y;
};
/** The same quantity can mean another amount in another unit size, so it is asked about. Null: the unit size is the same. */
export const unitChangedText = (was: string | null | undefined, now: string | null | undefined): string | null =>
  (sameUnit(was, now) ? null : `Check the quantity: the unit size was ${unit(was)}, now ${unit(now)}.`);

interface ProductUnits { unit_size: string | null; inventory_unit?: string | null }
/** The unit the database saves for a line sent without one: the stock unit, else the unit size (_enforce_line_stock_unit). */
export const ownUnit = (product: ProductUnits | undefined): string | null =>
  product?.inventory_unit?.trim() || product?.unit_size?.trim() || null;

/** A rush line is saved with the product's unit size, and the database refuses one that is not the stock unit. Early warning only. */
export function rushRefusedText(product: (ProductUnits & { product_name: string }) | undefined): string | null {
  const own = ownUnit(product);
  if (!product?.unit_size?.trim() || sameUnit(product.unit_size, own)) return null;
  return `${product.product_name} can't be on a rush order: its unit size is ${product.unit_size.trim()}, but it is stocked in ${own}. Make it a normal order, with the quantity and unit size in ${own}.`;
}

/** On a rush order, when the line's unit size is not the product's own (`own` null: unknown or blank): the number is saved as it is, in the product's unit. */
export function rushUnitText(typed: string | null | undefined, own: string | null): string | null {
  if (!typed?.trim() || sameUnit(typed, own)) return null;
  return `Check the quantity: a rush order uses the product's own unit, ${own?.trim() ? `${own.trim()}, not` : 'which may not be'} ${typed.trim()}.`;
}

/** The other lines with the changed line's product; the sum only when every one has the same unit size. A quantity below 0 is not ordered, so it is not counted. */
export function alsoOnText(line: { quantity: number; unit_size: string | null }, others: { n: number; quantity: number; unit_size: string | null }[]): string | null {
  if (others.length === 0) return null;
  const where = `Also on ${others.length === 1 ? 'line' : 'lines'} ${list(others.map((o) => String(o.n)))}`;
  const size = line.unit_size?.trim();
  if (!size || others.some((o) => !sameUnit(o.unit_size, size))) return `${where} of this order.`;
  const sum = [line, ...others].reduce((s, o) => s + Math.max(0, o.quantity), 0);
  return `${where}: ${sum.toLocaleString(undefined, { maximumFractionDigits: 4 })} ${/^\d/.test(size) ? '× ' : ''}${size} together on this order.`;
}
