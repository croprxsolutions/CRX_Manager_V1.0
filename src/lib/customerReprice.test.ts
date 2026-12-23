import { describe, expect, it } from 'vitest';
import { repriceForCustomer, repriceMessage } from './customerReprice';
import type { Product } from '../types';

const GAL = {
  id: 'gal', product_name: 'Gallon Product', unit_size: 'Gal', inventory_unit: 'Gal', product_form: 'liquid',
  tier1_price: 30, tier2_price: 27, tier3_price: null,
} as unknown as Product;
const line = (over: object = {}) => ({
  product_id: 'gal', product_name: 'Gallon Product', unit: 'Gal', price_per_unit_cents: '3000', customer_supplied: false, ...over,
});
const reprice = (row: ReturnType<typeof line>, from: 1 | 2 | 3 | null, to: 1 | 2 | 3 | null, product: Product = GAL) => {
  const out = repriceForCustomer([row], (id) => (id === product.id ? product : undefined), from, to);
  return { price: out.rows[0].price_per_unit_cents, changed: out.changed, kept: out.kept };
};

describe('repriceForCustomer', () => {
  it("MONEY: the last customer's catalog price becomes the new customer's", () => {
    expect(reprice(line(), 1, 2)).toEqual({ price: '2700', changed: ['Gallon Product'], kept: [] });
  });

  it('MONEY: a typed or quoted price stays and is named', () => {
    expect(reprice(line({ price_per_unit_cents: '2850' }), 1, 2)).toEqual({ price: '2850', changed: [], kept: ['Gallon Product'] });
  });

  it('MONEY: with no customer picked the catalog price is blank, then fills for the next customer', () => {
    expect(reprice(line(), 1, null).price).toBe('');
    expect(reprice(line({ price_per_unit_cents: '' }), null, 2).price).toBe('2700');
  });

  it("does not guess when the last customer's tier is unknown", () => {
    expect(reprice(line(), null, 2)).toEqual({ price: '3000', changed: [], kept: ['Gallon Product'] });
  });

  it('leaves the same price alone without a word', () => {
    expect(reprice(line(), 1, 1)).toEqual({ price: '3000', changed: [], kept: [] });
    expect(reprice(line({ price_per_unit_cents: '2700' }), 1, 2)).toEqual({ price: '2700', changed: [], kept: [] });
  });

  it('leaves a customer-supplied $0 and a line with no product alone', () => {
    expect(reprice(line({ customer_supplied: true, price_per_unit_cents: '0' }), 1, 2).price).toBe('0');
    expect(reprice(line({ product_id: '', price_per_unit_cents: '' }), 1, 2).price).toBe('');
  });

  it('MONEY: a supplied line that still holds the old price is repriced, so turning it back bills right', () => {
    expect(reprice(line({ customer_supplied: true }), 1, 2).price).toBe('2700');
  });

  it('keeps a price in a unit the catalog does not price, and a product it cannot find', () => {
    expect(reprice(line({ unit: 'Qt', price_per_unit_cents: '750' }), 1, 2)).toMatchObject({ price: '750', kept: ['Gallon Product'] });
    expect(reprice(line({ product_id: 'gone' }), 1, 2)).toMatchObject({ price: '3000', kept: ['Gallon Product'] });
  });

  it('says what changed and what to check', () => {
    expect(repriceMessage({ changed: [], kept: [] })).toBeNull();
    expect(repriceMessage({ changed: ['A'], kept: ['B', 'C'] }))
      .toBe("Now at this customer's price: A. Price not changed: B, C. Check it is right for this customer.");
  });
});
