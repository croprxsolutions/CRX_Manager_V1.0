import { describe, expect, it } from 'vitest';
import { lineLevelErrorMessage, lineLevelRequest, lineLevelWarningText } from './quoteLineLevels';

describe('lineLevelRequest', () => {
  const lines = [{ id: 'a' }, { id: 'b' }, {}];
  it('stores null when the pick is the section level, else the line\'s own level', () => {
    expect(lineLevelRequest(lines, 'maybe', 'maybe')).toEqual([{ item_id: 'a', level: null }, { item_id: 'b', level: null }]);
    expect(lineLevelRequest(lines, 'maybe', 'firm')).toEqual([{ item_id: 'a', level: 'firm' }, { item_id: 'b', level: 'firm' }]);
    expect(lineLevelRequest(lines, 'firm', null)).toEqual([{ item_id: 'a', level: 'none' }, { item_id: 'b', level: 'none' }]);
    expect(lineLevelRequest(lines, null, null)).toEqual([{ item_id: 'a', level: null }, { item_id: 'b', level: null }]);
  });
  it('leaves out unsaved lines', () => {
    expect(lineLevelRequest([{}], 'firm', 'maybe')).toEqual([]);
  });
});

describe('lineLevelWarningText', () => {
  it('names the short product and the other growers', () => {
    expect(lineLevelWarningText([{ product_id: 'p', product_name: 'ZZ Product', short_by: 3, other_customers: ['ZZ Test Farms (fake)'] }]))
      .toBe('ZZ Product is short by 3; held for ZZ Test Farms (fake). Saved as Firm anyway.');
    expect(lineLevelWarningText([])).toBeNull();
  });
});

describe('lineLevelErrorMessage', () => {
  it('turns refusals into plain words', () => {
    expect(lineLevelErrorMessage({ message: 'QUOTE_STALE_WRITE: this quote changed' })).toMatch(/Reload it/);
    expect(lineLevelErrorMessage({ message: 'CONFIDENCE_VIA_REVISE: x' })).toMatch(/revising it/);
    expect(lineLevelErrorMessage({ message: 'LINE_ALREADY_DRAWN: ZZ Product has already been ordered from this line; its level stays Firm' }))
      .toBe('ZZ Product has already been ordered from this line; its level stays Firm');
  });
});
