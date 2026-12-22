import { describe, expect, it } from 'vitest';
import { parseRebateAmount, savedProgramMatches, type RebateProgramFields } from './rebateProgramSave';

const sent: RebateProgramFields = {
  program_name: 'P', manufacturer: 'M', season: 2026, product_id: null, rebate_type: 'per_unit',
  rebate_amount: 1.25, rebate_pct: 1.005, min_volume: 10.004, max_volume: null,
  start_date: '2026-01-01', end_date: '2026-12-31', notes: null,
};

describe('parseRebateAmount', () => {
  it('refuses fractions of a cent, negatives and out-of-range amounts', () => {
    for (const value of ['0.015', '1e2', '-1', '100000000', 'abc']) {
      expect(parseRebateAmount(value).ok).toBe(false);
    }
  });
  it('accepts blank as zero and whole cents exactly', () => {
    expect(parseRebateAmount('')).toEqual({ ok: true, dollars: 0 });
    expect(parseRebateAmount('0.07')).toEqual({ ok: true, dollars: 0.07 });
    expect(parseRebateAmount('99999999.99')).toEqual({ ok: true, dollars: 99999999.99 });
  });
});

describe('savedProgramMatches', () => {
  it('accepts the row the database stores after rounding to two decimals', () => {
    const stored = { ...sent, rebate_pct: 1.01, min_volume: 10 };
    expect(savedProgramMatches(stored, sent)).toBe(true);
  });
  it('rejects a row with different details or no row', () => {
    expect(savedProgramMatches({ ...sent, rebate_amount: 1.3 }, sent)).toBe(false);
    expect(savedProgramMatches({ ...sent, program_name: 'Other' }, sent)).toBe(false);
    expect(savedProgramMatches(null, sent)).toBe(false);
  });
});
