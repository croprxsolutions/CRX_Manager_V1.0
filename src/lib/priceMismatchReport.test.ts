import { describe, expect, it } from 'vitest';
import { MISMATCH_CSV_COLUMNS, mismatchPresetDates, mismatchRangeLabel, mismatchTotals, mismatchCsvRows } from './priceMismatchReport';
import { PRICE_MISMATCH_SAMPLE as SAMPLE } from '../test-utils/priceMismatchSample';

describe('priceMismatchReport', () => {
  it('totals the sample: under $172.50, over $64.50, net −$108.00, 2 of 7 with no reason', () => {
    expect(mismatchTotals(SAMPLE)).toEqual({ lines: 7, underCents: -17250, overCents: 6450, netCents: -10800, noReason: 2 });
    expect(mismatchTotals([])).toEqual({ lines: 0, underCents: 0, overCents: 0, netCents: 0, noReason: 0 });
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

  it('CSV: the named columns in order, money as exact dollars, blank reason empty', () => {
    expect(MISMATCH_CSV_COLUMNS.map((c) => c.header)).toEqual(['Date', 'Customer', 'Product', 'Document', 'Qty', 'Unit', 'Quote price',
      'Quote #', 'Charged', 'Difference per unit', 'Difference on the line', 'Who', 'Reason']);
    const [first, second] = mismatchCsvRows(SAMPLE.slice(0, 2));
    expect(first).toEqual({ date: '2026-12-22', customer: 'ZZ Test Farms (fake)', product: 'Clethodim 2EC', document: 'Invoice INV-2210', qty: 50,
      unit: 'gal', quote_price: '8.50', quote_number: 'Q-1042', charged: '7.25', diff_unit: '-1.25', diff_line: '-62.50', who: 'Casey (test)',
      reason: 'Matched co-op price for this grower' });
    expect(second.reason).toBe('');
    expect(second.diff_line).toBe('15.00');
  });
});
