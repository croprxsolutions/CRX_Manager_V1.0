import { describe, expect, it } from 'vitest';
import { MISMATCH_CSV_COLUMNS, mismatchPresetDates, noReasonGiven, notCountedText, mismatchRangeLabel, mismatchTotals, mismatchCsvRows } from './priceMismatchReport';
import { CANT_TELL_ROWS, NOT_ASKED_ROW, possible, PRICE_MISMATCH_SAMPLE as SAMPLE, uncountedRow } from '../test-utils/priceMismatchSample';

describe('priceMismatchReport', () => {
  it('totals the sample: under $172.50, over $64.50, net −$108.00, 2 of 7 with no reason', () => {
    expect(mismatchTotals(SAMPLE)).toEqual({ lines: 7, underCents: -17250, overCents: 6450, netCents: -10800, noReason: 2, notCounted: 0 });
    expect(mismatchTotals([])).toEqual({ lines: 0, underCents: 0, overCents: 0, netCents: 0, noReason: 0, notCounted: 0 });
  });

  it('presets are whole months and years in the business day', () => {
    expect(mismatchPresetDates('this_month', '2026-12-24')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(mismatchPresetDates('last_month', '2026-12-24')).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(mismatchPresetDates('last_month', '2027-01-05')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(mismatchPresetDates('this_year', '2026-12-24')).toEqual({ from: '2026-01-01', to: '2026-12-31' });
    expect(mismatchPresetDates('last_month', '2028-03-10')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
  });

  it('names the range as the empty state does', () => {
    expect(mismatchRangeLabel('2026-12-01', '2026-12-31')).toBe('Dec 1 – Dec 31, 2026');
    expect(mismatchRangeLabel('2026-12-15', '2027-01-10')).toBe('Dec 15, 2026 – Jan 10, 2027');
  });

  it('CSV: the named columns in order, money as exact dollars, a blank reason in the screen\'s words', () => {
    expect(MISMATCH_CSV_COLUMNS.map((c) => c.header)).toEqual(['Date', 'Customer', 'Product', 'Document', 'Qty', 'Unit', 'Quote price',
      'Quote #', 'Charged', 'Difference per unit', 'Difference on the line', 'Who', 'Reason']);
    const [first, second] = mismatchCsvRows(SAMPLE.slice(0, 2));
    expect(first).toEqual({ date: '2026-12-22', customer: 'ZZ Test Farms (fake)', product: 'Clethodim 2EC', document: 'Invoice INV-2210', qty: 50,
      unit: 'gal', quote_price: '8.50', quote_number: 'Q-1042', charged: '7.25', diff_unit: '-1.25', diff_line: '-62.50', who: 'Casey (test)',
      reason: 'Matched co-op price for this grower' });
    expect(second.reason).toBe('No reason given');
    expect(second.diff_line).toBe('15.00');
  });

  it('can\'t-tell lines are counted apart: not in the sums, the line count or "No reason given"', () => {
    expect(mismatchTotals([...SAMPLE, ...CANT_TELL_ROWS])).toEqual({ lines: 7, underCents: -17250, overCents: 6450, netCents: -10800, noReason: 2, notCounted: 2 });
    expect(CANT_TELL_ROWS.some(noReasonGiven)).toBe(false);
    expect(notCountedText(0)).toBeNull();
    expect(notCountedText(1)).toBe("1 line is not counted: can't tell which price the customer got.");
    expect(notCountedText(2)).toBe("2 lines are not counted: can't tell which price the customer got.");
  });

  it('a line nobody was asked about is counted, but not as "No reason given"; a reason given later shows', () => {
    expect(mismatchTotals([...SAMPLE, NOT_ASKED_ROW])).toMatchObject({ lines: 8, underCents: -23500, noReason: 2 });
    expect(noReasonGiven(NOT_ASKED_ROW)).toBe(false);
    expect(mismatchCsvRows([NOT_ASKED_ROW])[0].reason).toBe('Not asked');
    expect(mismatchCsvRows([{ ...NOT_ASKED_ROW, reason: 'Volume deal' }])[0].reason).toBe('Volume deal');
  });

  it('CSV: a possible price in another unit says its unit', () => {
    const row = uncountedRow({ possible_prices: [possible({ price_cents: 1000 }),
      possible({ price_cents: 250, unit_size: 'qt', same_unit: false, on_date: '2026-12-29', words: 'email_failed' })] });
    expect(mismatchCsvRows([row])[0]).toMatchObject({ quote_number: 'Q-1042: $10.00 Dec 27 sent; $2.50 per qt Dec 29 email failed' });
  });

  it('CSV of can\'t-tell lines: the words in three columns, every price under Quote #, then a blank line and the count', () => {
    const rows = mismatchCsvRows([CANT_TELL_ROWS[0], SAMPLE[0], CANT_TELL_ROWS[1]]);
    expect(rows).toHaveLength(5);
    expect(rows[0]).toMatchObject({ quote_price: "Can't tell", diff_unit: "Can't tell", diff_line: "Can't tell", charged: '1234.56', reason: 'Damaged jugs, 2 cases',
      quote_number: 'Q-1042: $1,225.00 Dec 27 sent; $1,250.00 Dec 28 email failed, then sent; Q-1050: $1,234.56 Dec 29 sent' });
    expect(rows[1]).toMatchObject({ quote_price: '8.50', quote_number: 'Q-1042' });
    expect(rows[2]).toMatchObject({ quote_number: 'Q-1064: $11.85 Dec 14 email failed', reason: 'Not asked' });
    expect(rows[3]).toEqual({});
    expect(rows[4]).toEqual({ date: "2 lines are not counted: can't tell which price the customer got." });
  });
});
