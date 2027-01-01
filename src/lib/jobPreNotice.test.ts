import { describe, expect, it } from 'vitest';
import { preNoticeTryIsOver, savedAsConfirmed } from './jobPreNotice';
import type { PreNoticeList } from './preNotification';

const list: PreNoticeList = {
  jobDate: '2026-12-30', markedDone: false, noFields: false, doubleEntryFields: [], unlinkedAcres: 0, splitOnly: [],
  farms: [{ customerId: 'c-1', name: 'Jones Farm', account: null, hasEmail: true }, { customerId: 'c-2', name: 'West Farm', account: null, hasEmail: false }],
};
const one = { customer_id: 'c-1', has_email: true };
const two = { customer_id: 'c-2', has_email: false };

describe('savedAsConfirmed', () => {
  it('only the same farms, the same "has an email" and the same date', () => {
    expect(savedAsConfirmed({ job_date: '2026-12-30', recipients: [two, one] }, list)).toBe(true);
    expect(savedAsConfirmed({ job_date: '2026-12-31', recipients: [one, two] }, list)).toBe(false);
    expect(savedAsConfirmed({ job_date: '2026-12-30', recipients: [one] }, list)).toBe(false);
    expect(savedAsConfirmed({ job_date: '2026-12-30', recipients: [one, two, { customer_id: 'c-3', has_email: true }] }, list)).toBe(false);
    expect(savedAsConfirmed({ job_date: '2026-12-30', recipients: [one, { customer_id: 'c-3', has_email: false }] }, list)).toBe(false);
    expect(savedAsConfirmed({ job_date: '2026-12-30', recipients: [one, { ...two, has_email: true }] }, list)).toBe(false);
  });

  it('an older database gives no date, and then it is not', () => {
    expect(savedAsConfirmed({ recipients: [one, two] }, list)).toBe(false);
  });
});

describe('preNoticeTryIsOver', () => {
  it.each([
    ['NO_RECIPIENTS: No field on this job has acres left to spray. Nothing was sent.', 'farms'], ['NO_RECIPIENTS_LEFT: none is left.', 'farms'],
    ['IDEMPOTENCY_INTENT_MISMATCH', 'wording'], ['IDEMPOTENCY_RESULT_INVALID', 'receipt'], ['IDEMPOTENCY_RECEIPT_MISSING', 'receipt'], ['IDEMPOTENCY_ACTOR_MISMATCH', 'receipt'],
    // Uncertain, or no fault of the try: the key stays.
    ['Failed to fetch', null], ['IDEMPOTENCY_CONCURRENT_REPLAY_RETRY: again', null], ['PAGE_ACCESS_DENIED: jobs', null],
  ])('%s', (message, over) => {
    expect(preNoticeTryIsOver({ code: 'P0001', message })).toBe(over);
  });
});
