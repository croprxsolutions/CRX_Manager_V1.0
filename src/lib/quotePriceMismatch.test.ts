import { describe, expect, it } from 'vitest';
import { compareToQuote, quotePriceNote, type QuotePriceForLine } from './quotePriceMismatch';

const quote = (over: Partial<QuotePriceForLine> = {}): QuotePriceForLine => ({
  quote_id: 'q1', quote_number: 'Q-1001', quote_item_id: 'qi1', price_cents: 850, unit_size: 'gal', comparable: true, ...over,
});

describe('compareToQuote', () => {
  it('a line at the quoted price is not a mismatch', () => {
    const c = compareToQuote(850, quote());
    expect(c).toEqual({ mismatch: false, comparable: true, quotedCents: 850, chargedCents: 850, diffCents: 0, quoteNumber: 'Q-1001' });
    expect(quotePriceNote(c)).toBeNull();
  });

  it('$7.25 against a $8.50 quote is -125 cents and names the quote', () => {
    const c = compareToQuote(725, quote());
    expect(c).toMatchObject({ mismatch: true, quotedCents: 850, chargedCents: 725, diffCents: -125, quoteNumber: 'Q-1001' });
    expect(quotePriceNote(c)).toBe('Quoted $8.50 on Q-1001; this line $7.25');
  });

  it('a price above the quote is a positive difference', () => {
    expect(compareToQuote(850, quote({ price_cents: 840, quote_number: 'Q-1002' }))).toMatchObject({ mismatch: true, diffCents: 10, quoteNumber: 'Q-1002' });
  });

  it('no presented quote, or another unit, is never a mismatch', () => {
    expect(compareToQuote(725, null)).toEqual({ mismatch: false, comparable: false, quotedCents: null, chargedCents: 725, diffCents: 0, quoteNumber: null });
    const otherUnit = compareToQuote(725, quote({ comparable: false, unit_size: '2.5 gal' }));
    expect(otherUnit).toMatchObject({ mismatch: false, comparable: false, quotedCents: 850, diffCents: 0 });
    expect(quotePriceNote(otherUnit)).toBeNull();
    expect(compareToQuote(725, quote({ comparable: false, price_cents: null }))).toMatchObject({ mismatch: false, quotedCents: null });
  });

  it('a $0 line against a quote is a mismatch of the whole quoted price', () => {
    expect(compareToQuote(0, quote())).toMatchObject({ mismatch: true, diffCents: -850 });
  });

  it('refuses a difference that is not a safe integer, like any unsafe input', () => {
    expect(() => compareToQuote(Number.MAX_SAFE_INTEGER, quote({ price_cents: -2 }))).toThrow(/whole cents/);
  });

  it('prints the largest safe integer of cents exactly', () => {
    const c = compareToQuote(Number.MAX_SAFE_INTEGER, quote());
    expect(quotePriceNote(c)).toBe('Quoted $8.50 on Q-1001; this line $90,071,992,547,409.91');
  });

  it('refuses anything but whole cents', () => {
    expect(() => compareToQuote(7.25, quote())).toThrow(/whole cents/);
    expect(() => compareToQuote(Number.NaN, quote())).toThrow(/whole cents/);
    expect(() => compareToQuote(725, quote({ price_cents: 8.5 }))).toThrow(/whole cents/);
  });
});
