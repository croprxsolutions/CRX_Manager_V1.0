import { describe, expect, it } from 'vitest';
import { filedProductText } from './filedProductText';

describe('filedProductText', () => {
  it('names the product, its amount and the EPA number filed with it', () => {
    expect(filedProductText({ product_name: 'Invented Herbicide', epa_registration: ' 987-654 ' }, '2.5 Gal')).toBe('Invented Herbicide (2.5 Gal) [EPA 987-654]');
    expect(filedProductText({ product_name: 'Invented Herbicide', epa_registration: '987-654' })).toBe('Invented Herbicide [EPA 987-654]');
  });

  it('leaves the number out when the record has none', () => {
    for (const epa_registration of [undefined, null, '', '  ']) {
      expect(filedProductText({ product_name: 'Invented Adjuvant', epa_registration } as never, '1 Gal')).toBe('Invented Adjuvant (1 Gal)');
    }
  });
});
