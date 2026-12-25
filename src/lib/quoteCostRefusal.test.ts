// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { quoteCostRefusalMessage } from './quoteCostRefusal';

const id = '38fe6c9c-4974-40a3-96e4-d43a9e418407';
const products = [{ id, product_name: 'Water' }];

describe('quoteCostRefusalMessage', () => {
  it('names the product instead of showing the raw code and id', () => {
    expect(quoteCostRefusalMessage({ message: `PRICE_FIXED_AT_ZERO:${id}` }, products))
      .toBe('Nothing was saved. Water is always given at $0. Set its price to $0.00, then save again.');
    expect(quoteCostRefusalMessage({ message: `COST_BASIS_REQUIRED:${id}` }, products))
      .toBe('Nothing was saved. Water has no cost it can be quoted with. Ask an admin to check its cost on the product page, then save again.');
  });

  it('stays readable when the product is not loaded', () => {
    for (const code of ['PRICE_FIXED_AT_ZERO', 'COST_BASIS_REQUIRED']) {
      const text = quoteCostRefusalMessage({ message: `${code}:${id}` }, []);
      expect(text).toMatch(/^Nothing was saved\. A product on this /);
      expect(text).not.toContain(id);
    }
  });

  it('leaves every other error alone', () => {
    expect(quoteCostRefusalMessage({ message: 'QUOTE_STALE_WRITE: x' }, products)).toBeNull();
    expect(quoteCostRefusalMessage({ message: `COST_BASIS_CENTS_REQUIRED:${id}` }, products)).toBeNull();
  });
});
