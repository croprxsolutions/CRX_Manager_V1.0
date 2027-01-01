import { describe, expect, it } from 'vitest';
import { addByUnit, addUnitTotals, formatUnitTotals, unitTotalsCSV, unitTotalsSortKey, unitsByGroup } from './salesUnits';
import { formatUnitUSD } from './money';
import type { SalesDetailRow, SalesSummaryRow } from '../types';

const line = (over: Partial<SalesDetailRow>) => ({
  order_date: '2027-03-01', order_number: 'ORD-1', customer_name: 'North Farm', customer_id: 'c1', product_name: 'Product A',
  product_id: 'p1', sku: 'A', category: 'Herbicide', quantity: 1, unit: 'gal', unit_price: 1, total_price: 1, cost: null,
  profit: null, margin_pct: null, sales_rep_name: 'Rep One', invoice_number: null, season: 2027, ...over,
}) as SalesDetailRow;
const group = (group_key: string, group_id: string | null, total_quantity: number, total_revenue: number) => ({
  group_key, group_id, total_quantity, total_revenue, total_cost: null, total_profit: null, margin_pct: null, order_count: 1, line_count: 1,
}) as SalesSummaryRow;

describe('quantities per unit', () => {
  it('never adds gallons to pounds', () => {
    expect(formatUnitTotals(addByUnit([{ unit: 'lb', quantity: 50 }, { unit: 'gal', quantity: 60 }, { unit: 'gal', quantity: 28 }]))).toBe('88 gal · 50 lb');
  });

  it('keeps a missing unit apart, and joins units that differ only in case or spaces, in any row order', () => {
    const rows = [{ unit: null, quantity: 3 }, { unit: ' ', quantity: 1 }, { unit: 'gal ', quantity: 2 }, { unit: 'GAL', quantity: 5 }];
    expect(formatUnitTotals(addByUnit(rows))).toBe('4 (no unit) · 7 GAL');
    expect(addByUnit([...rows].reverse())).toEqual(addByUnit(rows));
  });

  it('adds decimals exactly, and shows nothing ordered as 0', () => {
    expect(formatUnitTotals(addByUnit([{ unit: 'gal', quantity: 0.1 }, { unit: 'gal', quantity: 0.2 }]))).toBe('0.3 gal');
    expect(formatUnitTotals(addByUnit([]))).toBe('0');
  });

  it('keeps every digit in a CSV', () => {
    expect(unitTotalsCSV([{ unit: 'gal', quantity: 1234.56789 }, { unit: 'lb', quantity: 50 }])).toBe('1234.56789 gal; 50 lb');
    expect(unitTotalsCSV(null)).toBe('Unavailable');
  });

  it('sorts by unit, then quantity, so 88 gal and 50 lb never ranks as 138', () => {
    const rows = [[{ unit: 'lb', quantity: 100 }], [{ unit: 'gal', quantity: 88 }, { unit: 'lb', quantity: 50 }], [{ unit: 'gal', quantity: 9 }], [{ unit: 'GAL', quantity: 100 }]];
    const sorted = [...rows].sort((a, b) => unitTotalsSortKey(a)!.localeCompare(unitTotalsSortKey(b)!));
    expect(sorted.map((r) => formatUnitTotals(r))).toEqual(['9 gal', '88 gal · 50 lb', '100 GAL', '100 lb']);
    expect(unitTotalsSortKey(null)).toBeNull();
  });

  it('works out the units of customer, product, month and rep groups', () => {
    const lines = [
      line({ quantity: 88, total_price: 720.72 }),
      line({ product_name: 'Product B', product_id: 'p2', quantity: 50, unit: 'lb', total_price: 100 }),
    ];
    const text = (key: string, id: string | null, by: string) => formatUnitTotals(unitsByGroup([group(key, id, 138, 820.72)], lines, by)[0]);
    expect(text('North Farm', 'c1', 'customer')).toBe('88 gal · 50 lb');
    expect(text('2027-03', null, 'month')).toBe('88 gal · 50 lb');
    expect(text('Rep One', 'r1', 'sales_rep')).toBe('88 gal · 50 lb');
    expect(unitsByGroup([group('Product A', 'p1', 88, 720.72), group('Product B', 'p2', 50, 100)], lines, 'product').map((u) => formatUnitTotals(u)))
      .toEqual(['88 gal', '50 lb']);
  });

  it('says Unavailable, never a wrong figure, when the lines do not add up to the group', () => {
    const lines = [line({ quantity: 88, total_price: 720.72 })];
    const units = (g: SalesSummaryRow, l: SalesDetailRow[] | null = lines) => unitsByGroup([g], l, 'customer')[0];
    expect(units(group('North Farm', 'c1', 90, 720.72))).toBeNull();
    expect(units(group('North Farm', 'c1', 88, 720.73))).toBeNull();
    // Another customer with the same name has another id.
    expect(units(group('North Farm', 'c2', 88, 720.72))).toBeNull();
    expect(units(group('North Farm', 'c1', 88, 720.72), null)).toBeNull();
    // Two reps with one name: the lines hold both, so neither group agrees.
    expect(unitsByGroup([group('Rep One', 'r1', 40, 300), group('Rep One', 'r2', 48, 420.72)], lines, 'sales_rep')).toEqual([null, null]);
    expect(formatUnitTotals(addUnitTotals([[{ unit: 'gal', quantity: 1 }], null]))).toBe('Unavailable');
  });
});

describe('formatUnitUSD', () => {
  it.each([[7.2, '$7.20'], [7, '$7.00'], [7.125, '$7.125'], [0.0375, '$0.0375'], [1234.5, '$1,234.50'], [0, '$0.00']])('%s is %s', (value, text) => {
    expect(formatUnitUSD(value)).toBe(text);
  });
  it('leaves out the commas for a CSV', () => expect(formatUnitUSD(1234.5, false)).toBe('$1234.50'));
});
