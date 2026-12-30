import { quantityTimesDollarsCents } from './money';
import { drawQuantity } from './quoteBuilderView';

/** A product's level in the Create order picker: its highest line level with something left. */
export type DrawLevel = 'firm' | 'maybe' | null;

/**
 * A quantity or dollar figure exactly as the database sent it: decimal text, or the JSON number it arrived as.
 * Never rounded here: a delivery can leave a line with 0.875 to order, and 0.88 is more than is left (Sol r3 MED 3).
 */
export type Exact = string | number;

/** One booked quote line as the database reads it for a draw (get_booking_draw_lines). */
export interface DrawLine {
  level: DrawLevel;
  price: number;
  /** Units a draw can still bill on this line. */
  unitsLeft: Exact;
  /** Units and dollars already billed at this price: the database rounds the line's running total. */
  priorUnits: Exact;
  priorMoney: Exact;
  /** After the expiry date the line keeps its quoted price: a Firm pass, or a pass with a scheduled job (Mason, 2026-12-25). */
  keepsPrice: boolean;
}

export interface DrawRow {
  product_id: string;
  product_name: string;
  unit: string | null;
  booked: number;
  drawn: number;
  remaining: number;
  qty: string;
  /** Ticked lines go on the order. */
  checked: boolean;
  level: DrawLevel;
  /** What is left at each level, for a product booked at two levels. */
  firmLeft: number;
  maybeLeft: number;
  /** What is left on Just quoting lines of a product that also has Firm or Maybe left (Luna r1 LOW 8). */
  quotingLeft: number;
  /** Booked lines in the order the database bills them: Firm, Maybe, Just quoting, then page order. */
  lines: DrawLine[];
  // A quantity over `remaining` is its own order at the price the rep picks (20261029110000).
  // The booked price is that of the last line, in draw order, with units left: the line the draw finishes on,
  // as the server uses (round 3b). Null when no line has any left (then nothing can be ordered either).
  bookedPrice: number | null;
  todayPrice: number | null;
  extraPrice: 'today' | 'booked';
}

// An exact decimal, n / 10^s. Quantities are added, compared and split as whole numbers, never as binary floats;
// the row's number fields below are these values read back (Number of the exact text), only shown and compared.
interface Dec { n: bigint; s: number }
const ZERO: Dec = { n: 0n, s: 0 };
/** Reads decimal text or a JSON number (whose shortest text is the decimal the database sent). Not a number: 0. */
function dec(v: Exact | null | undefined): Dec {
  const m = /^(-?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(String(v ?? '').trim());
  if (!m || (m[2] === '' && !m[3])) return ZERO;
  const frac = m[3] ?? '';
  let n = BigInt((m[2] || '0') + frac) * (m[1] ? -1n : 1n);
  let s = frac.length - Number(m[4] ?? 0);
  if (s < 0) { n *= 10n ** BigInt(-s); s = 0; }
  return { n, s };
}
const lift = (a: Dec, s: number) => a.n * 10n ** BigInt(s - a.s);
const both = (a: Dec, b: Dec, f: (x: bigint, y: bigint) => bigint): Dec => {
  const s = Math.max(a.s, b.s);
  return { n: f(lift(a, s), lift(b, s)), s };
};
const plus = (a: Dec, b: Dec) => both(a, b, (x, y) => x + y);
const minus = (a: Dec, b: Dec) => both(a, b, (x, y) => x - y);
const least = (a: Dec, b: Dec) => both(a, b, (x, y) => (x < y ? x : y));
const notBelowZero = (a: Dec) => (a.n < 0n ? ZERO : a);
/** Plain decimal text with trailing zeros dropped. */
function text(a: Dec): string {
  const digits = (a.n < 0n ? -a.n : a.n).toString().padStart(a.s + 1, '0');
  const plain = a.s ? `${digits.slice(0, -a.s)}.${digits.slice(-a.s)}`.replace(/\.?0+$/, '') : digits;
  return (a.n < 0n ? '-' : '') + plain;
}
const num = (a: Dec) => Number(text(a));
/** The largest quantity a draw accepts (two decimals, 20261106110000) that is not more than `a`. */
const downToHundredths = (a: Dec): Dec => (a.s <= 2 ? a : { n: a.n / 10n ** BigInt(a.s - 2), s: 2 });
/** The quantity as typed (two decimals at most); blank, zero, mistyped or unticked orders nothing. */
const typedQty = (row: DrawRow): Dec => (row.checked && drawQuantity(row.qty) ? dec(row.qty) : ZERO);
const levelRank = (l: DrawLevel) => (l === 'firm' ? 0 : l === 'maybe' ? 1 : 2);

/**
 * One picker row per product, from the database's own per-line figures. Firm rows start ticked with their Firm
 * amount left, down to the two decimals a draw accepts; the rest start unticked. With no catalog price today,
 * extra quantity is at the booked price.
 */
export function buildDrawRow(base: Pick<DrawRow, 'product_id' | 'product_name' | 'unit' | 'booked' | 'lines' | 'todayPrice'>): DrawRow {
  const left = { firm: ZERO, maybe: ZERO, none: ZERO };
  let bookedPrice: number | null = null;
  for (const line of base.lines) {
    const units = dec(line.unitsLeft);
    left[line.level ?? 'none'] = plus(left[line.level ?? 'none'], units);
    if (units.n > 0n) bookedPrice = line.price;
  }
  const remaining = plus(plus(left.firm, left.maybe), left.none);
  const level: DrawLevel = left.firm.n > 0n ? 'firm' : left.maybe.n > 0n ? 'maybe' : left.none.n > 0n ? null
    : base.lines.reduce<DrawLevel>((best, l) => (levelRank(l.level) < levelRank(best) ? l.level : best), null);
  const firmFill = downToHundredths(left.firm);
  return {
    ...base, bookedPrice, remaining: num(remaining), level,
    firmLeft: num(left.firm), maybeLeft: num(left.maybe), quotingLeft: num(left.none),
    drawn: num(notBelowZero(minus(dec(base.booked), remaining))),
    checked: firmFill.n > 0n, qty: firmFill.n > 0n ? text(firmFill) : '',
    extraPrice: base.todayPrice == null ? 'booked' : 'today',
  };
}

export interface RowAmounts {
  /** Ticked quantity within what is left, and its cents on this order. */
  units: number;
  cents: number;
  /** Over what is left: a separate order. */
  overUnits: number;
  overCents: number;
  /** The quantity within what is left by the price each part is billed at, in draw order (Sol r3 LOW 16). */
  parts: { units: number; price: number }[];
}

/**
 * After the quote expired: this row's quantity (unticked: the one ticking it brings back or fills in) takes a line whose price is not
 * today's stated catalog price and which does not keep its price. The database then refuses the order until the
 * quote is updated and re-sent (_expired_quote_moved_price), asking line by line as here.
 */
export function priceMoved(row: DrawRow): boolean {
  let want = row.checked || Number(row.qty) > 0 ? typedQty({ ...row, checked: true }) : dec(levelLeft(row));
  return row.lines.some((line) => {
    const take = least(dec(line.unitsLeft), notBelowZero(want));
    want = minus(want, take);
    return take.n > 0n && !line.keepsPrice && row.todayPrice != null && line.price !== row.todayPrice;
  });
}

/** Extra over the booking can take the booked price: not after the expiry date once it is no longer today's. */
export const bookedExtraAllowed = (row: DrawRow, expired: boolean) =>
  !expired || row.todayPrice == null || row.bookedPrice === row.todayPrice;

/**
 * What a row adds to the order, as the database will bill it: the quantity is spread over the lines in draw order,
 * each up to what it has left, and a line bills its running total at its price less what it already billed.
 */
export function rowAmounts(row: DrawRow): RowAmounts {
  const typed = typedQty(row);
  const remaining = row.lines.reduce((sum, line) => plus(sum, dec(line.unitsLeft)), ZERO);
  const within = least(typed, remaining);
  const over = remaining.n > 0n ? minus(typed, within) : ZERO;
  let want = within;
  let cents = 0;
  const parts: { units: Dec; price: number }[] = [];
  for (const line of row.lines) {
    const take = least(dec(line.unitsLeft), want);
    if (take.n <= 0n) continue;
    want = minus(want, take);
    // The draw's own rounding: ROUND(price * (prior_units + take), 2) - prior_money, never below zero.
    cents += Math.max(quantityTimesDollarsCents(text(plus(dec(line.priorUnits), take)), line.price)
      - quantityTimesDollarsCents(line.priorMoney, 1), 0);
    const last = parts.at(-1);
    if (last?.price === line.price) last.units = plus(last.units, take);
    else parts.push({ units: take, price: line.price });
  }
  const overPrice = row.extraPrice === 'booked' ? row.bookedPrice : row.todayPrice;
  // The separate order's line: ROUND(price * extra, 2).
  const overCents = over.n > 0n && overPrice != null ? quantityTimesDollarsCents(text(over), overPrice) : 0;
  return { units: num(within), cents, overUnits: num(over), overCents, parts: parts.map((p) => ({ units: num(p.units), price: p.price })) };
}

export interface PickerTotals {
  products: number;
  cents: number;
  separateCents: number;
  maybeProducts: number;
  /** Products with a quantity over what is left: each goes on the separate order, even at $0.00 (Sol r1 LOW 17). */
  separateProducts: number;
}

export function pickerTotals(rows: DrawRow[]): PickerTotals {
  const t: PickerTotals = { products: 0, cents: 0, separateCents: 0, maybeProducts: 0, separateProducts: 0 };
  for (const row of rows) {
    const a = rowAmounts(row);
    t.separateCents += a.overCents;
    if (a.overUnits > 0) t.separateProducts += 1;
    if (a.units <= 0) continue;
    t.products += 1;
    t.cents += a.cents;
    // Firm lines are billed first, so a row ordering past its Firm amount takes Maybe units (Luna r2 LOW 6).
    if (row.maybeLeft > 0 && a.units > row.firmLeft) t.maybeProducts += 1;
  }
  return t;
}

/**
 * What a ticked row fills to: what is left at its own level, never another level's balance (Sol r1 MED 7), down to
 * the two decimals a draw accepts (0.875 left fills 0.87: 0.88 would be over what is left).
 */
export function levelLeft(row: DrawRow): number {
  return num(downToHundredths(dec(row.level === 'firm' ? row.firmLeft : row.level === 'maybe' ? row.maybeLeft : row.quotingLeft)));
}

/**
 * Once the ticked quantities are ordered: every Firm unit on the booking is ordered and Maybe units are still on it
 * (F9). False on a booking with no Firm line.
 */
export function firmDoneMaybeLeft(rows: DrawRow[]): boolean {
  let firmLeftOver = false;
  let maybeLeftOver = false;
  for (const row of rows) {
    const units = dec(rowAmounts(row).units);
    const firmLeft = dec(row.firmLeft);
    if (minus(firmLeft, units).n > 0n) firmLeftOver = true;
    if (minus(dec(row.maybeLeft), notBelowZero(minus(units, firmLeft))).n > 0n) maybeLeftOver = true;
  }
  return !firmLeftOver && maybeLeftOver && rows.some((r) => r.lines.some((l) => l.level === 'firm'));
}
