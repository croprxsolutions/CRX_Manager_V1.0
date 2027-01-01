import { describe, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => ({ rows: [] as unknown[] }));
vi.mock('../../lib/db', () => {
  const q: Record<string, unknown> = { maybeSingle: async () => ({ data: { product_data: [], application_record_fields: H.rows }, error: null }) };
  for (const name of ['select', 'eq', 'is', 'not', 'order', 'limit']) q[name] = () => q;
  return { supabase: { from: () => q } };
});
import { readSprayedOnJob, sprayedAmount, sprayedDifferences, typedAmount, typedNumber, type SprayedOnJob, type TypedAmounts } from './sprayedForSplit';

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
    const field = (applied_acres: string) => sprayedDifferences(job, typed({ fields: [{ field_id: 'f1', name: 'Home', applied_acres }] }));
    expect(field('66.66666666666666666666670')).toEqual([]);
    expect(field('66.6666666666666666666666')).toHaveLength(1);
    expect(field('66.67')).toEqual(['Home: 66.67 acres typed, 66.6666666666666666666667 sprayed.']);
    expect(field('')).toEqual([]);
  });
  it('is read as the save reads it: 3e1 is 30', () => {
    const thirty: SprayedOnJob = { fields: new Map([['f1', '30']]), total: '30', products: [] };
    const say = (acres: string) => sprayedDifferences(thirty, typed({ fields: [{ field_id: 'f1', name: 'Home', applied_acres: acres }], services: [{ name: 'Ground', acres }] }));
    expect(say('3e1')).toEqual([]);
    expect(say('4e1')).toEqual(['Home: 40 acres typed, 30 sprayed.', 'Ground: 40 acres typed, 30 sprayed.']);
    // What the save sends for a box is what it was: the number in it.
    for (const text of ['40', '3e1', '1e0001', '0.1', '66.6666666666666666666667', '.5', '5.', '-3', '1e-7', ' 12.50 ']) expect(typedNumber(text)).toBe(parseFloat(text));
    for (const text of ['', ' ', 'abc', '1e9999', '1e-99999999']) expect(typedAmount(text)).toBeNull();
  });
  it('is compared with every digit of the acres in all, and not when the list of fields may be cut off', async () => {
    H.rows = [{ field_id: 'f1', acres: '66.6666666666666666666667' }, { field_id: 'f2', acres: '0.0' }];
    const all = await readSprayedOnJob('j');
    expect(all?.total).toBe('66.6666666666666666666667');
    expect(sprayedDifferences(all, typed({ services: [{ name: 'Ground', acres: '66.6666666666666666666667' }] }))).toEqual([]);
    H.rows = Array.from({ length: 1000 }, (_, i) => ({ field_id: `f${i}`, acres: '1' }));
    const cut = await readSprayedOnJob('j');
    expect(cut?.total).toBeNull();
    // 1,000 rows: a field that did not come back is not passed over in silence, and the ones that did are still compared.
    const TOO_LONG = "The job's spray record has 1,000 or more fields, so the sprayed acres of some of them may not be compared here.";
    expect(sprayedDifferences(cut, typed({ fields: [{ field_id: 'f1001', name: 'Late', applied_acres: '40' }, { field_id: 'f1', name: 'Home', applied_acres: '2' }], services: [{ name: 'Ground', acres: '1001' }] })))
      .toEqual([TOO_LONG, 'Home: 2 acres typed, 1 sprayed.']);
  });
  it('is said for a field at 0 acres whatever is typed, not for one the record does not hold', () => {
    const say = (applied_acres: string) => sprayedDifferences(job, typed({ fields: [{ field_id: 'f2', name: 'Creek', applied_acres }, { field_id: 'f3', name: 'New', applied_acres: '5' }] }));
    expect(say('1')).toEqual(['Creek: 1 acre typed, 0 sprayed. Remove this field; it is not billed.']);
    for (const text of ['0', '']) expect(say(text)).toEqual(['Creek: 0 sprayed. Remove this field; it is not billed.']);
  });
  it('is never said without a record', () => {
    expect(sprayedDifferences(null, typed({ services: [{ name: 'Ground', acres: '5' }] }))).toEqual([]);
  });
});
