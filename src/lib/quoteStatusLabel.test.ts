import { describe, it, expect } from 'vitest';
import { quoteDisplayStatus, quoteStatusLabel, quoteBadgeVariant } from './quoteStatusLabel';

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
