import { describe, expect, it } from 'vitest';
import { formatMsrp, parseMsrpCents } from './productMsrp';

describe('MSRP input and display', () => {
  it.each([
    ['', null], ['  ', null], ['0', 0], ['.09', 9], ['12.3', 1230],
    [' 1234.56 ', 123456], ['1000000.00', 100000000],
  ])('parses %j to %j whole cents', (input, cents) => {
    expect(parseMsrpCents(input)).toBe(cents);
  });

  it.each(['-1', '-0', '1.001', '1.000', 'abc', '$12', '1e2', 'NaN', '1,000', '1000000.01', '99999999999999999999'])(
    'refuses %j',
    (input) => expect(parseMsrpCents(input)).toBeUndefined(),
  );

  it('formats zero and large exact amounts in dollars', () => {
    expect(formatMsrp(0)).toBe('$0.00');
    expect(formatMsrp(123456)).toBe('$1,234.56');
    expect(formatMsrp(100000000)).toBe('$1,000,000.00');
  });
});
