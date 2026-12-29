// T1.6: the words of New Order's "Change product". Fake data only.
import { describe, expect, it } from 'vitest';
import { alsoOnText, changedText, ownUnit, replacingText, rushRefusedText, rushUnitText, unitChangedText } from './changeProductText';

const line = { product_name: 'Atrazine 4L', quantity: 60, unit_size: 'gal', price_per_unit: 5.25, price_override: 5.25 as number | null };
const plain = { ...line, price_override: null, price_per_unit: 5.45 };
const admin = { isAdmin: true, isFieldStaff: false, priceLater: false };
const rep = { ...admin, isAdmin: false };

describe('changeProductText', () => {
  it('the picker strip names only what the viewer sees change and what the line really keeps', () => {
    expect(replacingText(line, admin)).toBe('Keeps quantity (60). Your typed price $5.25, unit size and cost will change.');
    expect(replacingText(plain, admin)).toBe('Keeps quantity (60). Price, unit size and cost will change.');
    expect(replacingText(line, rep)).toBe('Keeps quantity (60). Your typed price $5.25 and unit size will change.');
    expect(replacingText({ ...plain, quantity: 0 }, rep)).toBe('Price and unit size will change.');
    expect(replacingText({ ...line, quantity: 0 }, rep)).toBe('Your typed price $5.25 and unit size will change.');
  });

  it('an emptied price box is not called a typed price', () => {
    const emptied = { ...line, price_per_unit: 0, price_override: 0 };
    expect(replacingText(emptied, rep)).toBe('Keeps quantity (60). Price and unit size will change.');
    expect(changedText(emptied, 4.25, rep)).toBe('Was Atrazine 4L. Quantity kept. Now at the tier price $4.25.');
  });

  it('the message after a change', () => {
    expect(changedText(plain, 4.25, admin)).toBe('Was Atrazine 4L. Quantity kept. Now at the tier price $4.25.');
    expect(changedText({ ...line, quantity: 0 }, 0, rep)).toBe('Was Atrazine 4L. Your typed price $5.25 is now the tier price $0.00.');
    expect(changedText({ ...plain, quantity: 0 }, null, rep)).toBe('Was Atrazine 4L.');
  });

  it('a changed unit size is asked about, never one that differs only in spaces or capitals', () => {
    expect(unitChangedText('gal', ' Gal ')).toBeNull();
    expect(unitChangedText('2.5 gal', '2.5 GAL')).toBeNull();
    // Spaces inside make another unit in the database too (_unit_matches_stock_unit trims the ends only).
    expect(unitChangedText('Dry  oz', 'Dry oz')).not.toBeNull();
    expect(unitChangedText(null, '')).toBeNull();
    expect(unitChangedText(null, 'gal')).toBe('Check the quantity: the unit size was blank, now gal.');
  });

  it('Ea and Unit, oz and fl oz are one unit; a dry ounce, a pound and a gallon are not', () => {
    expect(unitChangedText('Unit', 'ea')).toBeNull();
    expect(unitChangedText('Fl Oz', 'oz')).toBeNull();
    expect(rushUnitText('EA', 'Unit')).toBeNull();
    for (const other of ['Dry oz', 'Lb', 'Gal', 'g']) expect(unitChangedText('oz', other)).not.toBeNull();
  });

  it('the unit a line is saved in with no unit of its own: the stock unit, else the unit size', () => {
    expect(ownUnit({ unit_size: '2.5 gal', inventory_unit: ' Gal ' })).toBe('Gal');
    expect(ownUnit({ unit_size: '2.5 gal', inventory_unit: '' })).toBe('2.5 gal');
    expect(ownUnit({ unit_size: '', inventory_unit: null })).toBeNull();
    expect(ownUnit(undefined)).toBeNull();
  });

  it('a rush order is refused only when the unit size is another unit than the stock unit', () => {
    const p = (unit_size: string | null, inventory_unit: string | null) => ({ product_name: 'ZZ Jug (fake)', unit_size, inventory_unit });
    expect(rushRefusedText(p('2.5 gal', 'Gal'))).toBe("ZZ Jug (fake) can't be on a rush order: its unit size is 2.5 gal, but it is stocked in Gal. Make it a normal order, with the quantity and unit size in Gal.");
    for (const ok of [p('gal', 'Gal'), p('', 'Gal'), p('2.5 gal', null), p('Unit', 'Ea'), undefined]) expect(rushRefusedText(ok)).toBeNull();
  });

  it('the same product on other lines: a sum only in one unit size, in plain decimals', () => {
    const gal = (n: number, quantity: number) => ({ n, quantity, unit_size: 'gal' });
    expect(alsoOnText({ quantity: 0.1, unit_size: 'gal' }, [gal(1, 0.2)])).toBe('Also on line 1: 0.3 gal together on this order.');
    expect(alsoOnText({ quantity: 60, unit_size: 'gal' }, [gal(1, 100), gal(4, 1000)])).toBe('Also on lines 1 and 4: 1,160 gal together on this order.');
    expect(alsoOnText({ quantity: 60, unit_size: null }, [gal(1, 100)])).toBe('Also on line 1 of this order.');
    expect(alsoOnText({ quantity: 60, unit_size: 'gal' }, [])).toBeNull();
    expect(alsoOnText({ quantity: 60, unit_size: 'gal' }, [{ n: 1, quantity: 100, unit_size: 'Gal' }])).toBe('Also on line 1: 160 gal together on this order.');
    // The request leaves out a line with no quantity above 0, so a mistyped minus never lowers the sum (Sol r1 MED 11).
    expect(alsoOnText({ quantity: 60, unit_size: 'gal' }, [gal(1, -40), gal(2, 5)])).toBe('Also on lines 1 and 2: 65 gal together on this order.');
    // A unit size that is itself a number would run into the sum.
    expect(alsoOnText({ quantity: 60, unit_size: '2.5 gal' }, [{ n: 1, quantity: 100, unit_size: '2.5 gal' }])).toBe('Also on line 1: 160 × 2.5 gal together on this order.');
  });
});
