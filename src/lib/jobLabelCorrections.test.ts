import { describe, expect, it } from 'vitest';
import { applyLabelCorrections, findLabelCorrections, type KeptLabel, type LabelCorrectionRow, type ProductLabelValues } from './jobLabelCorrections';

const row: LabelCorrectionRow = {
  product_id: 'product-1', product_name: 'Atrazine 4L', rei_hours: '12', phi_days: '30',
};

function labels(rei_hours: number | null, phi_days: number | null) {
  return new Map<string, ProductLabelValues>([['product-1', { rei_hours, phi_days, epa_registration: '524-475' }]]);
}

const noKeptEpa = new Map<string, KeptLabel>();

describe('findLabelCorrections', () => {
  it('offers nothing when both values match', () => {
    expect(findLabelCorrections([row], labels(12, 30), noKeptEpa)).toEqual([]);
  });

  it('offers one correction for a different REI', () => {
    expect(findLabelCorrections([row], labels(24, 30), noKeptEpa)).toEqual([
      { rowIndex: 0, product_name: 'Atrazine 4L', field: 'rei_hours', jobValue: '12', productValue: 24 },
    ]);
  });

  it('skips a different kept EPA, including a kept blank, and accepts a spelling-only match', () => {
    const current = labels(24, 45);
    for (const kept of ['100-497-37686', null]) {
      expect(findLabelCorrections([row], current, new Map([[row.product_id, { epa_registration: kept, labelChanged: false }]]))).toEqual([]);
    }
    const spelling = new Map([[row.product_id, { epa_registration: '524 - 475', labelChanged: false }]]);
    expect(findLabelCorrections([row], current, spelling)).toMatchObject([
      { field: 'rei_hours', productValue: 24 }, { field: 'phi_days', productValue: 45 },
    ]);
  });

  it('offers nothing after a label change even when the kept and current EPA numbers match', () => {
    const kept = new Map([[row.product_id, { epa_registration: '524-475', labelChanged: true }]]);
    expect(findLabelCorrections([row], labels(48, 45), kept)).toEqual([]);
  });

  it('orders both corrections by row then REI before PHI', () => {
    expect(findLabelCorrections([row, { ...row, rei_hours: '10' }], labels(24, 45), noKeptEpa)).toEqual([
      { rowIndex: 0, product_name: 'Atrazine 4L', field: 'rei_hours', jobValue: '12', productValue: 24 },
      { rowIndex: 0, product_name: 'Atrazine 4L', field: 'phi_days', jobValue: '30', productValue: 45 },
      { rowIndex: 1, product_name: 'Atrazine 4L', field: 'rei_hours', jobValue: '10', productValue: 24 },
      { rowIndex: 1, product_name: 'Atrazine 4L', field: 'phi_days', jobValue: '30', productValue: 45 },
    ]);
  });

  it('skips blank job values and keeps filled-in text as entered after trimming', () => {
    expect(findLabelCorrections([{ ...row, rei_hours: '  ', phi_days: ' invalid ' }], labels(12, 30), noKeptEpa))
      .toMatchObject([{ field: 'phi_days', jobValue: 'invalid' }]);
  });

  it('does not offer a blank product value', () => {
    expect(findLabelCorrections([row], labels(null, 30), noKeptEpa)).toEqual([]);
  });

  it('does not offer a product missing from the map', () => {
    expect(findLabelCorrections([row], new Map(), noKeptEpa)).toEqual([]);
  });

  it('does not offer an empty product id', () => {
    expect(findLabelCorrections([{ ...row, product_id: '' }], labels(24, 45), noKeptEpa)).toEqual([]);
  });

  it.each(['12.0', '1.2e1', '12abc'])('offers %s against the exact integer text 12', (rei_hours) => {
    expect(findLabelCorrections([{ ...row, rei_hours }], labels(12, 30), noKeptEpa))
      .toMatchObject([{ field: 'rei_hours', jobValue: rei_hours, productValue: 12 }]);
  });

  it('does not offer 12 against 12', () => {
    expect(findLabelCorrections([{ ...row, rei_hours: '12' }], labels(12, 30), noKeptEpa)).toEqual([]);
  });

  it('ignores non-finite product values', () => {
    expect(findLabelCorrections([row], labels(Number.NaN, Number.POSITIVE_INFINITY), noKeptEpa)).toEqual([]);
  });
});

describe('applyLabelCorrections', () => {
  it('changes only listed fields and keeps untouched rows by identity', () => {
    const first = { ...row, quantity: '8' };
    const second = { ...row, product_id: 'product-2', quantity: '5' };
    const rows = [first, second];
    const corrections = findLabelCorrections(rows, labels(24, 30), noKeptEpa);
    const next = applyLabelCorrections(rows, corrections);

    expect(next).not.toBe(rows);
    expect(next[0]).toEqual({ ...first, rei_hours: '24' });
    expect(next[0]).not.toBe(first);
    expect(next[1]).toBe(second);
    expect(rows[0]).toBe(first);
    expect(first.rei_hours).toBe('12');
  });
});
