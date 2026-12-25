import { describe, expect, it } from 'vitest';
import { repriceForCustomer, repriceMessage } from './customerReprice';
import type { Product } from '../types';

const GAL = {
  id: 'gal', product_name: 'Gallon Product', unit_size: 'Gal', inventory_unit: 'Gal', product_form: 'liquid',
  tier1_price: 30, tier2_price: 27, tier3_price: null,
} as unknown as Product;
const line = (over: object = {}) => ({
  product_id: 'gal', product_name: 'Gallon Product', unit: 'Gal', price_per_unit_cents: '3000', price_from_catalog: true as const, customer_supplied: false, ...over,
});
const TYPED = { price_from_catalog: undefined };
const reprice = (row: ReturnType<typeof line>, to: 1 | 2 | 3 | null, product: Product = GAL) => {
  const { rows, ...said } = repriceForCustomer([row], (id) => (id === product.id ? product : undefined), to);
  return { price: rows[0].price_per_unit_cents, fromCatalog: rows[0].price_from_catalog === true, ...said };
};
const NOTHING = { changed: [], cleared: [], kept: [] };

describe('repriceForCustomer', () => {
  it("MONEY: a price the catalog filled becomes the new customer's, and still follows the next change", () => {
    expect(reprice(line(), 2)).toEqual({ ...NOTHING, price: '2700', fromCatalog: true, changed: ['Gallon Product'] });
  });

  it('MONEY: an agreed price stays and is named, even when it equals the catalog price', () => {
    expect(reprice(line(TYPED), 2)).toEqual({ ...NOTHING, price: '3000', fromCatalog: false, kept: ['Gallon Product'] });
    expect(reprice(line({ ...TYPED, price_per_unit_cents: '2850' }), 2)).toEqual({ ...NOTHING, price: '2850', fromCatalog: false, kept: ['Gallon Product'] });
  });

  it('MONEY: with no customer picked the catalog price is blank, then fills for the next customer', () => {
    expect(reprice(line(), null)).toEqual({ ...NOTHING, price: '', fromCatalog: false, cleared: ['Gallon Product'] });
    expect(reprice(line({ ...TYPED, price_per_unit_cents: '' }), 2)).toMatchObject({ price: '2700', fromCatalog: true });
  });

  it('leaves the same price alone without a word', () => {
    expect(reprice(line(), 1)).toEqual({ ...NOTHING, price: '3000', fromCatalog: true });
    expect(reprice(line({ ...TYPED, price_per_unit_cents: '2700' }), 2)).toEqual({ ...NOTHING, price: '2700', fromCatalog: false });
  });

  it('leaves a customer-supplied $0 and a line with no product alone', () => {
    expect(reprice(line({ customer_supplied: true, price_per_unit_cents: '0' }), 2).price).toBe('0');
    expect(reprice(line({ product_id: '', price_per_unit_cents: '' }), 2).price).toBe('');
  });

  it('MONEY: a supplied line that still holds the old price is repriced, so turning it back bills right', () => {
    expect(reprice(line({ customer_supplied: true }), 2).price).toBe('2700');
  });

  it('keeps a typed price in a unit the catalog does not price, and on a product it cannot find', () => {
    expect(reprice(line({ ...TYPED, unit: 'Qt', price_per_unit_cents: '750' }), 2)).toMatchObject({ price: '750', kept: ['Gallon Product'] });
    expect(reprice(line({ ...TYPED, product_id: 'gone' }), 2)).toMatchObject({ price: '3000', kept: ['Gallon Product'] });
  });

  it('MONEY: a dry product priced per Dry oz keeps following the customer on a line counted in oz', () => {
    const DRY = { ...GAL, inventory_unit: 'Dry oz', unit_size: 'Dry oz', product_form: 'dry' } as unknown as Product;
    expect(reprice(line({ unit: 'oz' }), 2, DRY)).toMatchObject({ price: '2700', changed: ['Gallon Product'], cleared: [] });
    expect(reprice(line({ unit: 'Lb' }), 2, DRY)).toMatchObject({ price: '', cleared: ['Gallon Product'] });
  });

  it('says what changed and what to check', () => {
    expect(repriceMessage(NOTHING)).toBeNull();
    expect(repriceMessage({ changed: ['A'], cleared: ['D'], kept: ['B', 'C'] }))
      .toBe("Now at this customer's price: A. No catalog price for this customer: D. Enter one. Price not changed: B, C. Check it is right for this customer.");
  });
});
