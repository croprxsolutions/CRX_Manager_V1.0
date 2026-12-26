import { exactDecimalSum } from './chemCalculator';

const groupedSmallQuantity = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 4, useGrouping: true });
const ungroupedSmallQuantity = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 4, useGrouping: false });
const groupedQuantity = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4, useGrouping: true });
const ungroupedQuantity = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4, useGrouping: false });

/**
 * A stock quantity for display, to 4 decimals. A smaller balance keeps its leading digits instead:
 * only an actual zero ever shows as 0.
 */
export function formatQuantity(value: number, useGrouping = true): string {
  if (value !== 0 && Math.abs(value) < 0.0001) {
    return (useGrouping ? groupedSmallQuantity : ungroupedSmallQuantity).format(value);
  }
  return (useGrouping ? groupedQuantity : ungroupedQuantity).format(value);
}

export interface UnitTotal {
  unit: string;
  total: number;
}

/**
 * Totals per stock unit, never added across units (3 gal short is not covered by 10 lb extra).
 * A unit with no quantity on any row is left out, so an empty result means there is nothing to add up.
 */
export function totalsByUnit(
  rows: ReadonlyArray<{ unit: string | null | undefined; quantity: number }>,
): UnitTotal[] {
  const groups = new Map<string, { unit: string; quantities: number[] }>();
  for (const row of rows) {
    if (row.quantity === 0) continue;
    const unit = row.unit?.trim() || '(no unit)';
    const group = groups.get(unit.toLowerCase()) ?? { unit, quantities: [] };
    group.quantities.push(row.quantity);
    groups.set(unit.toLowerCase(), group);
  }
  return [...groups.values()]
    .map(({ unit, quantities }) => {
      const sum = exactDecimalSum(quantities);
      return { unit, total: sum ? Number(`${sum.coefficient}e-${sum.scale}`) : NaN };
    })
    .sort((a, b) => a.unit.localeCompare(b.unit));
}

/**
 * One line per unit for a summary card: ["-3 Gal", "10 Lb"], or ["0"] when there is nothing to add up.
 * Spaces inside a unit do not break, so "Dry oz" stays together when a narrow card wraps.
 */
export function unitTotalLines(totals: UnitTotal[]): string[] {
  return totals.length ? totals.map(({ unit, total }) => `${formatQuantity(total)} ${unit.replace(/ /g, '\u00a0')}`) : ['0'];
}
