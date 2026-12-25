import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/db', () => ({ supabase: {} }));
import { sprayedAmount, sprayedDifferences, type SprayedOnJob, type TypedAmounts } from './sprayedForSplit';

const job: SprayedOnJob = {
  fields: new Map([['f1', '66.6666666666666666666667'], ['f2', '0']]),
  total: '66.6667',
  products: [
    { product_id: 'p1', quantity: 7.5, unit: 'Gal', customer_supplied: false },
    { product_id: 'p1', quantity: 64, unit: 'oz', customer_supplied: false },
    { product_id: 'dry', quantity: 0.07, unit: 'Ton', customer_supplied: false },
    { product_id: 'theirs', quantity: 3, unit: 'Gal', customer_supplied: true },
    { product_id: 'seed', quantity: 4, unit: 'Bag', customer_supplied: false }],
};
const typed = (over: Partial<TypedAmounts>): TypedAmounts => ({ fields: [], services: [], products: [], ...over });
const product = (id: string, form: 'liquid' | 'dry' | 'seed', quantity: string, unit: string) => ({ id, name: id, form, quantity, unit });

describe('what was sprayed, beside a line', () => {
  it('adds the job\'s lines of a product in the unit picked on the split', () => {
    expect(sprayedAmount(job, 'p1', 'liquid', 'gal')).toEqual({ amount: '8', unit: 'gal', comparable: true });
    expect(sprayedAmount(job, 'p1', 'liquid', 'Pt')).toEqual({ amount: '64', unit: 'Pt', comparable: true });
    expect(sprayedAmount(job, 'dry', 'dry', 'oz')).toEqual({ amount: '2240', unit: 'oz', comparable: true });
  });
  it('is in the job\'s own unit, and not compared, until a unit it converts to is picked', () => {
    expect(sprayedAmount(job, 'p1', 'liquid', '')).toEqual({ amount: '8', unit: 'Gal', comparable: false });
    expect(sprayedAmount(job, 'seed', 'seed', 'oz')).toEqual({ amount: '4', unit: 'Bag', comparable: false });
    expect(sprayedDifferences(job, typed({ products: [product('seed', 'seed', '9', 'oz'), product('p1', 'liquid', '9', '')] }))).toEqual([]);
  });
  it('has nothing for a product that is not on the job, or that the grower supplied', () => {
    for (const id of ['', 'other', 'theirs']) expect(sprayedAmount(job, id, 'liquid', 'Gal')).toBeNull();
    expect(sprayedDifferences(job, typed({ products: [product('other', 'liquid', '9', 'Gal'), product('theirs', 'liquid', '9', 'Gal')] }))).toEqual([]);
  });
});

describe('a different number', () => {
  it('is compared to the last decimal, however it is written', () => {
    const field = (applied_acres: string) => sprayedDifferences(job, typed({ fields: [{ field_id: 'f1', field_name: 'Home', applied_acres }] }));
    expect(field('66.66666666666666666666670')).toEqual([]);
    expect(field('66.6666666666666666666666')).toHaveLength(1);
    expect(field('66.67')).toEqual(['Home: 66.67 acres typed, 66.6666666666666666666667 sprayed.']);
    expect(field('')).toEqual([]);
  });
  it('is said for a field at 0 acres, not for one the record does not hold', () => {
    expect(sprayedDifferences(job, typed({ fields: [{ field_id: 'f2', field_name: 'Creek', applied_acres: '1' }, { field_id: 'f3', field_name: 'New', applied_acres: '5' }] })))
      .toEqual(['Creek: 1 acre typed, 0 sprayed. Remove this field; it is not billed.']);
  });
  it('is never said without a record', () => {
    expect(sprayedDifferences(null, typed({ services: [{ name: 'Ground', acres: '5' }] }))).toEqual([]);
  });
});
