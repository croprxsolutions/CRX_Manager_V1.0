import { describe, expect, it } from 'vitest';
import { billedOwnerAcres, invoiceRoundingDefect, ownersCannotSplit } from './stockUnitDefect';

const line = (quantity: string, price_per_unit_cents: string, unit = 'Gal') => ({ quantity, price_per_unit_cents, unit });

describe('ownersCannotSplit', () => {
  it('MONEY: a line worth one cent bills one owner but cannot be split between two', () => {
    expect(invoiceRoundingDefect(line('0.005', '100'), 'Gal', 'liquid')).toBeNull();
    expect(ownersCannotSplit(line('0.005', '100'), 'Gal', 'liquid', [40])).toBe(false);
    expect(ownersCannotSplit(line('0.005', '100'), 'Gal', 'liquid', [20, 20])).toBe(true);
    expect(ownersCannotSplit(line('0.015', '100'), 'Gal', 'liquid', [20, 20])).toBe(false);
    expect(ownersCannotSplit(line('0.015', '100'), 'Gal', 'liquid', [20, 20, 20])).toBe(true);
  });

  it('STOCK: an owner whose share is under 0.0001 of the stock unit gets no amount', () => {
    // 0.0002 at 90% and 10% goes 0.0002 and 0 by largest remainder; at half each it is 0.0001 and 0.0001.
    expect(ownersCannotSplit(line('0.0002', '500000'), 'Gal', 'liquid', [36, 4])).toBe(true);
    expect(ownersCannotSplit(line('0.0002', '500000'), 'Gal', 'liquid', [20, 20])).toBe(false);
  });

  it('counts the amount and cents in the stock unit, as the invoice does', () => {
    // 0.64 fl oz at 2 cents is 0.005 Gal at $2.56: one cent.
    expect(ownersCannotSplit(line('0.64', '2', 'fl oz'), 'Gal', 'liquid', [20, 20])).toBe(true);
    expect(ownersCannotSplit(line('64', '2', 'fl oz'), 'Gal', 'liquid', [20, 20])).toBe(false);
  });

  it('STOCK: a $0 line is refused too when an owner would get no amount', () => {
    expect(ownersCannotSplit(line('0.0001', '0'), 'Gal', 'liquid', [20, 20])).toBe(true);
  });

  it('gives a tied last step to the earlier owner, as the invoice does', () => {
    // 1.5 and 0.5 steps: the one step left goes to the first by customer id.
    expect(ownersCannotSplit(line('0.0002', '500000'), 'Gal', 'liquid', [30, 10])).toBe(true);
    expect(ownersCannotSplit(line('0.0002', '500000'), 'Gal', 'liquid', [10, 30])).toBe(false);
  });

  it('says nothing about a customer-supplied, $0 or blank line that can be split', () => {
    expect(ownersCannotSplit({ ...line('0.005', '100'), customer_supplied: true }, 'Gal', 'liquid', [20, 20])).toBe(false);
    expect(ownersCannotSplit(line('0.005', '0'), 'Gal', 'liquid', [20, 20])).toBe(false);
    expect(ownersCannotSplit(line('', '100'), 'Gal', 'liquid', [20, 20])).toBe(false);
  });
});

describe('billedOwnerAcres', () => {
  it('adds each customer up across fields, and leaves out a customer with no share or no acres', () => {
    const fields = [{ field_id: 'f1', acres_to_treat: '40' }, { field_id: 'f2', acres_to_treat: '10' }, { field_id: 'f3', acres_to_treat: '' }];
    const share = (field_id: string, customer_id: string, split_pct: string) => ({ field_id, customer_id, split_pct });
    expect(billedOwnerAcres(fields, [share('f1', 'a', '50'), share('f1', 'b', '50'), share('f2', 'a', '100'), share('f2', 'c', '0'), share('f3', 'd', '100')]))
      .toEqual([30, 20]);
    expect(billedOwnerAcres(fields, [share('f1', 'b', '75'), share('f1', 'a', '25')])).toEqual([10, 30]);
  });
});
