import { quantityTimesDollarsCents } from './money';
import { drawQuantity } from './quoteBuilderView';

/** A product's level in the Create order picker: its highest line level with something left. */
export type DrawLevel = 'firm' | 'maybe' | null;

/** One booked quote line as the database reads it for a draw (get_booking_draw_lines). */
export interface DrawLine {
  level: DrawLevel;
  price: number;
  /** Units a draw can still bill on this line. */
  unitsLeft: number;
  /** Units and dollars already billed at this price: the database rounds the line's running total. */
  priorUnits: number;
  priorMoney: number;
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

const hundredths = (n: number) => Math.round(n * 100);
const fromHundredths = (h: number) => (h / 100).toFixed(2);
const levelRank = (l: DrawLevel) => (l === 'firm' ? 0 : l === 'maybe' ? 1 : 2);

/**
 * One picker row per product, from the database's own per-line figures. Firm rows start ticked with their Firm
 * amount left; the rest start unticked. With no catalog price today, extra quantity is at the booked price.
 */
export function buildDrawRow(base: Pick<DrawRow, 'product_id' | 'product_name' | 'unit' | 'booked' | 'lines' | 'todayPrice'>): DrawRow {
  const left = { firm: 0, maybe: 0, none: 0 };
  let bookedPrice: number | null = null;
  for (const line of base.lines) {
    left[line.level ?? 'none'] += hundredths(line.unitsLeft);
    if (line.unitsLeft > 0) bookedPrice = line.price;
  }
  const remaining = (left.firm + left.maybe + left.none) / 100;
  const level: DrawLevel = left.firm > 0 ? 'firm' : left.maybe > 0 ? 'maybe' : left.none > 0 ? null
    : base.lines.reduce<DrawLevel>((best, l) => (levelRank(l.level) < levelRank(best) ? l.level : best), null);
  const firmLeft = left.firm / 100;
  return {
    ...base, bookedPrice, remaining, level, firmLeft, maybeLeft: left.maybe / 100, quotingLeft: left.none / 100,
    drawn: Math.max(hundredths(base.booked) - hundredths(remaining), 0) / 100,
    checked: firmLeft > 0, qty: firmLeft > 0 ? String(firmLeft) : '',
    extraPrice: base.todayPrice == null ? 'booked' : 'today',
  };
}

export interface RowAmounts {
  /** Ticked quantity within what is left, in hundredths, and its cents on this order. */
  units: number;
  cents: number;
  /** Over what is left: a separate order. */
  overUnits: number;
  overCents: number;
}

/**
 * After the quote expired: a line of this product still to order is priced differently from today's stated catalog
 * price. The database then refuses any order from the quote until it is updated and re-sent
 * (_expired_quote_moved_price). A line billed in full is not checked, as there (Sol r2 MED 5).
 */
export function priceMoved(row: DrawRow): boolean {
  return row.todayPrice != null && row.lines.some((l) => l.unitsLeft > 0 && l.price !== row.todayPrice);
}

/**
 * What a row adds to the order, as the database will bill it: the quantity is spread over the lines in draw order,
 * each up to what it has left, and a line bills its running total at its price less what it already billed.
 */
export function rowAmounts(row: DrawRow): RowAmounts {
  const q = row.checked ? drawQuantity(row.qty) : 0;
  const total = q === null ? 0 : hundredths(q);
  const units = Math.min(total, hundredths(row.remaining));
  const overUnits = row.remaining > 0 ? total - units : 0;
  let want = units;
  let cents = 0;
  for (const line of row.lines) {
    const take = Math.min(hundredths(line.unitsLeft), want);
    if (take <= 0) continue;
    want -= take;
    cents += Math.max(quantityTimesDollarsCents(fromHundredths(hundredths(line.priorUnits) + take), line.price)
      - hundredths(line.priorMoney), 0);
  }
  const overPrice = row.extraPrice === 'booked' ? row.bookedPrice : row.todayPrice;
  const overCents = overUnits > 0 && overPrice != null ? quantityTimesDollarsCents(fromHundredths(overUnits), overPrice) : 0;
  return { units, cents, overUnits, overCents };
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
    if (row.maybeLeft > 0 && a.units > hundredths(row.firmLeft)) t.maybeProducts += 1;
  }
  return t;
}

/** What a ticked row fills to: what is left at its own level, never another level's balance (Sol r1 MED 7). */
export function levelLeft(row: DrawRow): number {
  return row.level === 'firm' ? row.firmLeft : row.level === 'maybe' ? row.maybeLeft : row.quotingLeft;
}

/**
 * Once the ticked quantities are ordered: every Firm unit on the booking is ordered and Maybe units are still on it
 * (F9). False on a booking with no Firm line.
 */
export function firmDoneMaybeLeft(rows: DrawRow[]): boolean {
  let firm = 0;
  let maybe = 0;
  for (const row of rows) {
    const { units } = rowAmounts(row);
    const firmLeft = hundredths(row.firmLeft);
    firm += Math.max(firmLeft - units, 0);
    maybe += Math.max(hundredths(row.maybeLeft) - Math.max(units - firmLeft, 0), 0);
  }
  return firm === 0 && maybe > 0 && rows.some((r) => r.lines.some((l) => l.level === 'firm'));
}
