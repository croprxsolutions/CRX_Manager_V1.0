import { describe, expect, it } from 'vitest';
import { formatQuantity, totalsByUnit, unitTotalLines } from './inventoryQuantity';

describe('formatQuantity', () => {
  it.each([
    [0, '0'], [0.04, '0.04'], [-0.04, '-0.04'], [0.00004, '0.00004'], [-0.00004, '-0.00004'],
    [1234.5, '1,234.5'], [10 / 3, '3.3333'], [0.1 + 0.2, '0.3'],
  ])('shows %d as %s', (value, text) => expect(formatQuantity(value)).toBe(text));

  it('can leave out the thousands separator', () => expect(formatQuantity(1234.5, false)).toBe('1234.5'));
  it('keeps small balances visible with or without grouping', () => {
    expect(formatQuantity(0.00004, false)).toBe('0.00004');
    expect(formatQuantity(-0.00004, false)).toBe('-0.00004');
  });
});

describe('totalsByUnit', () => {
  it('keeps units apart, joins the same unit in any case, and adds exactly', () => {
    expect(totalsByUnit([
      { unit: 'Lb', quantity: 10 }, { unit: 'Gal', quantity: 0.1 }, { unit: ' GAL ', quantity: 0.2 },
      { unit: null, quantity: 4 }, { unit: 'g', quantity: 0 },
    ])).toEqual([{ unit: '(no unit)', total: 4 }, { unit: 'Gal', total: 0.3 }, { unit: 'Lb', total: 10 }]);
  });

  it('shows a zero for a unit whose balances cancel out, and nothing when every quantity is zero', () => {
    expect(totalsByUnit([{ unit: 'Gal', quantity: -3 }, { unit: 'Gal', quantity: 3 }])).toEqual([{ unit: 'Gal', total: 0 }]);
    expect(totalsByUnit([{ unit: 'Gal', quantity: 0 }])).toEqual([]);
  });
});

describe('unitTotalLines', () => {
  it('writes one line per unit, keeps a two-word unit together, and reads 0 when empty', () => {
    expect(unitTotalLines([{ unit: 'Dry oz', total: 0.04 }, { unit: 'Gal', total: -3 }])).toEqual(['0.04 Dry\u00a0oz', '-3 Gal']);
    expect(unitTotalLines([])).toEqual(['0']);
  });
});
