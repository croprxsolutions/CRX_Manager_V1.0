import { describe, it, expect } from 'vitest';
import { effectiveLineLevel, quoteDisplayStatus, quoteStatusLabel, quoteBadgeVariant } from './quoteStatusLabel';

describe('quoteStatusLabel', () => {
  it('uses the strongest saved section for a sent quote only', () => {
    const levels = [{ confidence: null }, { confidence: 'maybe' }, { confidence: 'firm' }];
    expect(quoteDisplayStatus('sent', levels)).toBe('booked');
    expect(quoteDisplayStatus('sent', levels.slice(0, 2))).toBe('maybe');
    expect(quoteDisplayStatus('sent', levels.slice(0, 1))).toBe('presented');
    expect(quoteDisplayStatus('sent', [])).toBe('presented');
    expect(quoteDisplayStatus('cancelled', levels)).toBe('cancelled');
  });
  it.each([
    // section, line, effective
    ['firm', null, 'firm'], ['firm', 'firm', 'firm'], ['firm', 'maybe', 'maybe'], ['firm', 'none', null],
    ['maybe', null, 'maybe'], ['maybe', 'firm', 'firm'], ['maybe', 'maybe', 'maybe'], ['maybe', 'none', null],
    [null, null, null], [null, 'firm', 'firm'], [null, 'maybe', 'maybe'], [null, 'none', null],
  ])('a line in a %s section set to %s is %s', (section, line, level) => {
    expect(effectiveLineLevel({ confidence: line }, { confidence: section })).toBe(level);
  });
  it('labels a sent quote from its lines\' own levels when they are read', () => {
    // 4 of 8 lines Firm in a Maybe section: Booked, with no re-send.
    const maybeWithFirmLines = { confidence: 'maybe', quote_items: [{ confidence: 'firm' }, { confidence: null }] };
    expect(quoteDisplayStatus('sent', [maybeWithFirmLines])).toBe('booked');
    // Every line of a Firm section set to Just quoting holds nothing: not Booked.
    expect(quoteDisplayStatus('sent', [{ confidence: 'firm', quote_items: [{ confidence: 'none' }] }])).toBe('presented');
    expect(quoteDisplayStatus('sent', [{ confidence: 'firm', quote_items: [{ confidence: 'maybe' }] }])).toBe('maybe');
    // A section with no lines read keeps its own level.
    expect(quoteDisplayStatus('sent', [{ confidence: 'firm', quote_items: [] }])).toBe('booked');
  });
  it.each([
    ['draft', 'Draft'],
    ['sent', 'Sent'],
    ['booked', 'Booked'],
    ['maybe', 'Maybe'],
    ['presented', 'Presented'],
    ['revised', 'Revised'],
    ['accepted', 'Accepted'],
    ['declined', 'Declined'],
    ['expired', 'Expired'],
    ['cancelled', 'Cancelled'],
    ['closed_by_application', 'Fulfilled'],
    ['closed_short', 'Closed short'],
  ])('%s -> %s', (status, label) => {
    expect(quoteStatusLabel(status)).toBe(label);
  });

  it('turns every underscore into a space and capitalizes the first letter', () => {
    expect(quoteStatusLabel('pending_review_now')).toBe('Pending review now');
  });
});

describe('quoteBadgeVariant', () => {
  it.each([
    ['draft', 'slate'],
    ['sent', 'sky'],
    ['revised', 'violet'],
    ['accepted', 'accepted'],
    ['declined', 'rose'],
    ['expired', 'warning'],
    ['cancelled', 'default'],
    ['closed_by_application', 'teal'],
    ['closed_short', 'orange'],
  ])('%s -> %s (the quote boards palette)', (status, variant) => {
    expect(quoteBadgeVariant(status)).toBe(variant);
  });

  it('falls back to default for an unknown status', () => {
    expect(quoteBadgeVariant('something_new')).toBe('default');
  });
});
