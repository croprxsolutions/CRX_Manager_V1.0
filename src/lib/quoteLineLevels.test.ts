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
    expect(lineLevelErrorMessage({ message: 'CONFIDENCE_VIA_REVISE: x' })).toMatch(/an admin or its rep/);
    expect(lineLevelErrorMessage({ message: 'LINE_DRAW_WOULD_MOVE: this change would move ZZ Product already ordered or scheduled onto another line. Revise the booking to change it.' }))
      .toMatch(/^this change would move ZZ Product/);
    expect(lineLevelErrorMessage({ message: 'LINE_UNIT_CHECK: ZZ Product is quoted in lb but stocked in another unit. Revise the line into its stock unit, then make it Firm.' }))
      .toMatch(/^ZZ Product is quoted in lb/);
    expect(lineLevelErrorMessage({ message: 'ROLLOVER_LEVELS_AFTER_SEND: this booking was rolled over from last season. Send it first; then set Firm / Maybe / Just quoting per line.' }))
      .toMatch(/^this booking was rolled over from last season\. Send it first/);
    expect(lineLevelErrorMessage({ message: 'ROLLOVER_SOURCE_LEVELS_LOCKED: This booking was rolled over to Q-2028-0007, which is not sent yet, so line levels here are locked. Send Q-2028-0007 first, or delete Q-2028-0007. This booking cannot be rolled over a second time.' }))
      .toBe('This booking was rolled over to Q-2028-0007, which is not sent yet, so line levels here are locked. Send Q-2028-0007 first, or delete Q-2028-0007. This booking cannot be rolled over a second time.');
    expect(lineLevelErrorMessage({ message: 'CUSTOMER_CHANGE_LINE_DRAWN: This booking already has an order or job for a product on a line with its own level, so its customer cannot change. Make a new booking for the other customer.' }))
      .toBe('This booking already has an order or job for a product on a line with its own level, so its customer cannot change. Make a new booking for the other customer.');
    expect(lineLevelErrorMessage({ message: 'LINE_ALREADY_DRAWN: ZZ Product has already been ordered from this line; its level stays Firm' }))
      .toBe('ZZ Product has already been ordered from this line; its level stays Firm');
  });
});
