import { describe, expect, it } from 'vitest';
import { compareToQuote, parseQuotePriceAnswer, parseQuotePriceForLine, quotePriceNote, type QuotePriceForLine } from './quotePriceMismatch';

const quote = (over: Partial<QuotePriceForLine> = {}): QuotePriceForLine => ({
  quote_id: 'q1', quote_number: 'Q-1001', quote_item_id: 'qi1', price_cents: 850, unit_size: 'gal', comparable: true,
  not_comparable_reason: null, ...over,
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

describe('parseQuotePriceForLine', () => {
  it('accepts every answer shape the lookup returns', () => {
    expect(parseQuotePriceForLine(quote())).toEqual(quote());
    expect(parseQuotePriceForLine(quote({ comparable: false, not_comparable_reason: 'different_unit' }))).toMatchObject({ not_comparable_reason: 'different_unit' });
    expect(parseQuotePriceForLine(quote({ comparable: false, not_comparable_reason: 'conflicting_prices' }))).toMatchObject({ not_comparable_reason: 'conflicting_prices' });
    expect(parseQuotePriceForLine(quote({ price_cents: 999_999_999 }))).toMatchObject({ price_cents: 999_999_999 });
  });

  it('refuses a price that does not survive cents -> dollars -> cents exactly (Sol r1: 7,036,874,417,766,401)', () => {
    expect(() => parseQuotePriceForLine(quote({ price_cents: 7_036_874_417_766_401 }))).toThrow(/malformed/);
  });

  it('refuses negative, fractional, unsafe or missing cents', () => {
    for (const price_cents of [-1, 8.5, Number.MAX_SAFE_INTEGER + 2, Number.NaN, '850', null]) {
      expect(() => parseQuotePriceForLine(quote({ price_cents } as unknown as Partial<QuotePriceForLine>))).toThrow(/malformed/);
    }
  });

  it('refuses a reason outside the two values, or one that contradicts comparable', () => {
    expect(() => parseQuotePriceForLine(quote({ not_comparable_reason: 'other' } as unknown as Partial<QuotePriceForLine>))).toThrow(/malformed/);
    expect(() => parseQuotePriceForLine(quote({ not_comparable_reason: 'different_unit' }))).toThrow(/malformed/);
    expect(() => parseQuotePriceForLine(quote({ comparable: false, not_comparable_reason: null }))).toThrow(/malformed/);
    expect(() => parseQuotePriceForLine({ ...quote(), not_comparable_reason: undefined })).toThrow(/malformed/);
  });

  it('refuses a non-object or a missing key', () => {
    for (const v of [null, 'x', 42, [], { ...quote(), quote_number: 7 }, { ...quote(), unit_size: 1 }, { ...quote(), comparable: 'true' }]) {
      expect(() => parseQuotePriceForLine(v)).toThrow(/malformed/);
    }
  });
});

describe('parseQuotePriceAnswer (the RPC reply as it arrives)', () => {
  it('NULL is the real answer "no presented quote": null, never an error', () => {
    expect(parseQuotePriceAnswer(null)).toBeNull();
  });

  it('any other reply goes through parseQuotePriceForLine', () => {
    expect(parseQuotePriceAnswer(quote())).toEqual(quote());
    expect(() => parseQuotePriceAnswer(undefined)).toThrow(/malformed/);
    expect(() => parseQuotePriceAnswer(quote({ price_cents: 7_036_874_417_766_401 }))).toThrow(/malformed/);
    expect(() => parseQuotePriceAnswer({ ...quote(), price_cents: null })).toThrow(/malformed/);
  });
});
