import { describe, expect, it } from 'vitest';
import type { Product } from '../types';
import {
  centsTextFromDollars, dollarsTextFromCents, jobMoneyEdit, jobTotalUnknown, offCatalogPrice, unreadableMoneyDefect,
  type JobLineMoney,
} from './jobPriceEntry';
import { buildJobChemicalsPayload } from './jobChemicalPayload';
import { chemRowToRecipeItem } from './recipeHelpers';
import { repriceForCustomer } from './customerReprice';

const GALLONS = {
  id: 'p1', product_name: 'Herbicide', product_form: 'liquid', inventory_unit: 'Gal', unit_size: 'Gal',
  tier1_price: 27, tier2_price: 25, tier3_price: null,
} as unknown as Product;

const LINE: JobLineMoney = { product_id: 'p1', cost_per_unit_cents: '2000', price_per_unit_cents: '2700', customer_supplied: false };

describe('dollars typed into a job line', () => {
  it.each([
    ['27', '2700'], ['27.', '2700'], ['27.5', '2750'], ['27.50', '2750'], ['.5', '50'], ['0.05', '5'], ['0', '0'],
    ['$27', '2700'], ['$ 27.00', '2700'], [' 27 ', '2700'], ['1,234.50', '123450'], ['1,234,567.89', '123456789'],
    ['90071992547409.91', '9007199254740991'],
  ])('reads %s as %s cents', (typed, cents) => {
    expect(centsTextFromDollars(typed)).toBe(cents);
  });

  it.each(['', '   '])('reads "%s" as missing, never as $0', (typed) => {
    expect(centsTextFromDollars(typed)).toBe('');
    expect(jobMoneyEdit('price_per_unit_cents', typed)).toEqual({ price_per_unit_cents: '', price_unreadable: undefined });
  });

  it.each([
    '27.005', '1,234.505', '-1', '-27', '$-27', '27-', '(27)', '\u221227', '12e', '1e3', '-', '.', '$', 'abc', '27 gal', '1.2.3',
    '1,23', '12,34.00', '90071992547409.93', '99999999999999999999',
  ])('refuses %s: no cents, and the text is kept', (typed) => {
    expect(centsTextFromDollars(typed)).toBeNull();
    expect(jobMoneyEdit('price_per_unit_cents', typed)).toEqual({ price_per_unit_cents: '', price_unreadable: typed });
    expect(jobMoneyEdit('cost_per_unit_cents', typed)).toEqual({ cost_per_unit_cents: '', cost_unreadable: typed });
  });

  it.each([['2700', '27.00'], ['5', '0.05'], ['50', '0.50'], ['0', '0.00'], ['007', '0.07'], ['-150', '-1.50'],
    ['9007199254740991', '90071992547409.91'], ['', ''], ['abc', ''], ['27.5', '']])('shows %s cents as "%s"', (cents, dollars) => {
    expect(dollarsTextFromCents(cents)).toBe(dollars);
  });

  it('reads back every amount it shows', () => {
    for (let cents = 0; cents <= 20000; cents += 1) expect(centsTextFromDollars(dollarsTextFromCents(String(cents)))).toBe(String(cents));
  });
});

describe('an amount that cannot be read', () => {
  const unreadable = { ...LINE, ...jobMoneyEdit('price_per_unit_cents', '27.005') };

  it('stops the save with the money message and names the box', () => {
    expect(unreadableMoneyDefect(LINE)).toBeNull();
    expect(unreadableMoneyDefect(unreadable)).toBe('its price cannot be read as dollars and cents. Enter an amount with no more than two decimal places');
    expect(unreadableMoneyDefect({ ...LINE, ...jobMoneyEdit('cost_per_unit_cents', '-') })).toMatch(/^its cost /);
  });

  it('makes the job total unknown, also on a customer-supplied line', () => {
    expect(jobTotalUnknown([LINE, unreadable], 'price_per_unit_cents')).toBe(true);
    expect(jobTotalUnknown([{ ...unreadable, customer_supplied: true, price_per_unit_cents: '0' }], 'price_per_unit_cents')).toBe(true);
    expect(jobTotalUnknown([LINE, unreadable], 'cost_per_unit_cents')).toBe(false);
  });

  it('is never sent to the job or a recipe', () => {
    const row = {
      ...unreadable, product_name: 'Herbicide', quantity: '20', unit: 'Gal', rate_per_acre: '32', rate_unit: 'fl oz/ac',
      diluent_rate: '', rei_hours: '', phi_days: '', warehouse: '', vendor: '',
    };
    expect(JSON.stringify([buildJobChemicalsPayload([row]), chemRowToRecipeItem(row)])).not.toMatch(/27\.005|unreadable/);
  });

  it('stays when the customer changes, and the line is named to be checked', () => {
    const row = { ...unreadable, product_name: 'Herbicide', unit: 'Gal' };
    const result = repriceForCustomer([row], () => GALLONS, 1);
    expect(result.rows[0]).toBe(row);
    expect(result.kept).toEqual(['Herbicide']);
  });
});

describe('a missing amount', () => {
  it('makes the total unknown on a line that bills, and not on one that does not', () => {
    const blank = { ...LINE, price_per_unit_cents: '' };
    expect(jobTotalUnknown([blank], 'price_per_unit_cents')).toBe(true);
    expect(jobTotalUnknown([{ ...blank, customer_supplied: true }], 'price_per_unit_cents')).toBe(false);
    expect(jobTotalUnknown([{ ...blank, product_id: '' }], 'price_per_unit_cents')).toBe(false);
    expect(jobTotalUnknown([{ ...LINE, price_per_unit_cents: '0' }], 'price_per_unit_cents')).toBe(false);
  });
});

describe('a price far from the catalog', () => {
  const at = (cents: string, unit = 'Gal', tier: 1 | 2 | 3 = 1, product: Product | undefined = GALLONS) =>
    offCatalogPrice({ unit, price_per_unit_cents: cents, customer_supplied: false }, product, 'liquid', tier)?.side ?? null;

  it('is noticed from exactly 10 times above or below, and not before', () => {
    expect([at('27000'), at('26999'), at('2700'), at('271'), at('270'), at('27'), at('0')])
      .toEqual(['above', null, null, null, 'below', 'below', 'below']);
  });

  it('is compared per stock unit, so an ounce line is judged by its gallon price', () => {
    // 27.00 a gallon is 21.09 cents an ounce.
    expect([at('21', 'fl oz'), at('210', 'fl oz'), at('211', 'fl oz'), at('2', 'fl oz')]).toEqual([null, null, 'above', 'below']);
  });

  it("uses the customer's tier, and tier 1 when that tier has no price", () => {
    expect(offCatalogPrice({ unit: 'Gal', price_per_unit_cents: '25000', customer_supplied: false }, GALLONS, 'liquid', 2))
      .toEqual({ side: 'above', catalogCents: 2500, stockUnit: 'Gal' });
    expect(at('25000', 'Gal', 3)).toBeNull();
  });

  it('says nothing when there is nothing to compare', () => {
    expect(at('', 'Gal')).toBeNull();
    expect(at('270000', 'Lb')).toBeNull();
    expect(offCatalogPrice({ unit: 'Gal', price_per_unit_cents: '270000', customer_supplied: false }, undefined, 'liquid', 1)).toBeNull();
    expect(at('270000', 'Gal', 1, { ...GALLONS, tier1_price: 0 } as Product)).toBeNull();
    expect(at('270000', 'Gal', 1, { ...GALLONS, tier1_price: null } as unknown as Product)).toBeNull();
    expect(offCatalogPrice({ unit: 'Gal', price_per_unit_cents: '270000', customer_supplied: true }, GALLONS, 'liquid', 1)).toBeNull();
  });
});
