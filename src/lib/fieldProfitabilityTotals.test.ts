import { describe, expect, it } from 'vitest';
import { marginPerAcreCents, totalAcreMillionths } from './fieldProfitabilityTotals';

/** What the browser holds after JSON.parse of a PostgreSQL numeric with 16 decimals. */
function jsonAcres(numerator: bigint, denominator: bigint): number {
  const scale = 10n ** 16n;
  const units = (numerator * scale * 2n + denominator) / (denominator * 2n);
  return JSON.parse(`${units / scale}.${(units % scale).toString().padStart(16, '0')}`) as number;
}

function perAcre(marginCents: number, acres: number[]): number {
  return marginPerAcreCents(marginCents, totalAcreMillionths(acres));
}

describe('field profitability footer margin per acre', () => {
  // Expected cents are worked out by hand, not with this module's arithmetic.
  it.each([
    { name: 'issue #3406', margin: 90300, acres: [40.1, 50.2], cents: 1000 },
    { name: 'issue #3406 as a loss', margin: -90300, acres: [40.1, 50.2], cents: -1000 },
    { name: 'exact division of one row', margin: 3000, acres: [0.3], cents: 10000 },
    { name: '0.1 + 0.2 acres', margin: 300, acres: [0.1, 0.2], cents: 1000 },
    { name: 'three rows of 1.10 acres', margin: 3300, acres: [1.1, 1.1, 1.1], cents: 1000 },
    { name: 'a fraction of a cent is dropped', margin: 2727, acres: [21], cents: 129 },
    { name: 'a loss is cut toward zero', margin: -1396, acres: [8], cents: -174 },
    { name: 'a loss under one cent per acre', margin: -1, acres: [2], cents: 0 },
    { name: 'zero margin', margin: 0, acres: [12.34], cents: 0 },
    { name: 'zero acres', margin: 5000, acres: [0, 0], cents: 0 },
    { name: 'no rows', margin: 0, acres: [], cents: 0 },
    { name: 'a zero-acre row beside a real one', margin: 1000, acres: [0, 0.01], cents: 100000 },
    { name: '1,000 rows of 0.10 acres', margin: 100000, acres: Array<number>(1000).fill(0.1), cents: 1000 },
  ])('$name', ({ margin, acres, cents }) => {
    // toBe tells -0 from 0, which would print as -$0.00.
    expect(perAcre(margin, acres)).toBe(cents);
  });

  it('matches whole-hundredths arithmetic across generated acreage and margin sets', () => {
    let seed = 3406;
    const next = (limit: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % limit;
    };
    for (let set = 0; set < 3000; set += 1) {
      const hundredths = Array.from({ length: 1 + next(60) }, () => next(100000));
      const total = hundredths.reduce((sum, value) => sum + value, 0);
      if (total === 0) continue;
      const cents = next(4000) - 2000;
      // Margins on, and one cent either side of, a whole number of cents per acre.
      const margin = Math.trunc((cents * total) / 100) + next(3) - 1;
      const remainder = (margin * 100) % total;
      const expected = (margin * 100 - remainder) / total + 0;
      expect(perAcre(margin, hundredths.map((value) => Number(`${Math.floor(value / 100)}.${String(value % 100).padStart(2, '0')}`))))
        .toBe(expected);
    }
  });

  it('drops the leftover digits of acres the report splits across fields', () => {
    for (let fields = 1; fields <= 60; fields += 1) {
      for (const acres of [100, 80, 7]) {
        const equal = Array.from({ length: fields }, () => jsonAcres(BigInt(acres), BigInt(fields)));
        expect(totalAcreMillionths(equal)).toBe(BigInt(acres) * 1_000_000n);
        expect(perAcre(acres * 1000, equal)).toBe(1000);
        expect(perAcre(acres * -1000, equal)).toBe(-1000);
      }
      const uneven = [jsonAcres(BigInt(100 * fields), BigInt(fields + 1)), jsonAcres(100n, BigInt(fields + 1))];
      expect(perAcre(100000, uneven)).toBe(1000);
    }
  });
});
