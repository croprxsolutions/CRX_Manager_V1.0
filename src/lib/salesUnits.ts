// Quantities on Sales Reports, kept apart per unit: 88 gal and 50 lb is never "138 units".
import { salesCents } from './salesReportWithTotal';
import type { SalesDetailRow, SalesSummaryRow } from '../types';

/** One quantity per unit, in a fixed order (by unit name). */
export type UnitTotals = { unit: string; quantity: number }[];

const NO_UNIT = '(no unit)';
/** Shown where the units behind a total could not be established; never a sum across units. */
const UNITS_UNAVAILABLE = 'Unavailable';

// Added as whole millionths, so 0.1 + 0.2 never shows as 0.30000000000000004.
const SCALE = 1_000_000;

/** Adds quantities that share a unit. Case and outer spaces do not make a different unit; a blank unit stays its own. */
export function addByUnit(rows: readonly { unit: string | null | undefined; quantity: number | null }[]): UnitTotals {
  const sums = new Map<string, { unit: string; scaled: number }>();
  for (const row of rows) {
    const unit = row.unit?.trim() || NO_UNIT;
    const key = unit.toLowerCase();
    const scaled = Math.round(Number(row.quantity ?? 0) * SCALE);
    const sum = sums.get(key);
    if (!sum) sums.set(key, { unit, scaled });
    else {
      sum.scaled += scaled;
      // One spelling whatever order the rows are sorted in.
      if (unit < sum.unit) sum.unit = unit;
    }
  }
  return [...sums].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, s]) => ({ unit: s.unit, quantity: s.scaled / SCALE }));
}

const fmtUnits = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });

/** "88 gal · 50 lb" */
export function formatUnitTotals(totals: UnitTotals | null): string {
  if (!totals) return UNITS_UNAVAILABLE;
  return totals.length ? totals.map((t) => `${fmtUnits.format(t.quantity)} ${t.unit}`).join(' · ') : '0';
}

/** "88 gal; 50 lb" for a CSV: every digit, no thousands commas, and no middle dot, which Excel can garble. */
export function unitTotalsCSV(totals: UnitTotals | null): string {
  if (!totals) return UNITS_UNAVAILABLE;
  return totals.length ? totals.map((t) => `${t.quantity} ${t.unit}`).join('; ') : '0';
}

/** Sorts by unit, then by quantity within it, so gallons are never ranked against pounds. Unknown units sort last. */
export function unitTotalsSortKey(totals: UnitTotals | null): string | null {
  return totals && totals.map((t) => `${t.unit.toLowerCase()} ${t.quantity.toFixed(6).padStart(20, '0')}`).join(' ');
}

/** The detail line's side of a group: the same key the grouped report uses. Sales reps have only a name on a line. */
function lineGroupKey(line: SalesDetailRow, groupBy: string): string {
  switch (groupBy) {
    case 'product': return `${line.product_name}\u0000${line.product_id}`;
    case 'customer': return `${line.customer_name}\u0000${line.customer_id}`;
    case 'month': return line.order_date.slice(0, 7);
    default: return line.sales_rep_name;
  }
}
const summaryGroupKey = (group: SalesSummaryRow, groupBy: string) =>
  (groupBy === 'product' || groupBy === 'customer' ? `${group.group_key}\u0000${group.group_id ?? ''}` : group.group_key);

/**
 * Units behind each group of the grouped report, which sends one number per group and no units.
 * They come from the Sales Detail lines of the same filters, and count only where those lines add
 * up to the group's own quantity and revenue. Anything else (a sale changed between the two reads,
 * two reps with one name) is null, so the screen says Unavailable rather than show a wrong figure.
 */
export function unitsByGroup(groups: readonly SalesSummaryRow[], lines: readonly SalesDetailRow[] | null, groupBy: string): (UnitTotals | null)[] {
  if (!lines) return groups.map(() => null);
  const byKey = new Map<string, SalesDetailRow[]>();
  for (const line of lines) {
    const key = lineGroupKey(line, groupBy);
    const list = byKey.get(key);
    if (list) list.push(line); else byKey.set(key, [line]);
  }
  return groups.map((group) => {
    const own = byKey.get(summaryGroupKey(group, groupBy)) ?? [];
    const totals = addByUnit(own);
    const quantity = totals.reduce((sum, t) => sum + t.quantity, 0);
    const cents = own.reduce<bigint | null>((sum, line) => {
      const c = salesCents(line.total_price);
      return sum === null || c === null ? null : sum + c;
    }, 0n);
    // Each line is rounded to a millionth before adding, so allow that much per line.
    const agrees = own.length > 0 && Math.abs(quantity - group.total_quantity) <= (own.length + 1) / SCALE
      && cents !== null && cents === salesCents(group.total_revenue);
    return agrees ? totals : null;
  });
}

/** Adds groups together, unit by unit; one unknown group makes the whole total unknown. */
export function addUnitTotals(groups: readonly (UnitTotals | null)[]): UnitTotals | null {
  return groups.some((g) => g === null) ? null : addByUnit(groups.flatMap((g) => g ?? []));
}
