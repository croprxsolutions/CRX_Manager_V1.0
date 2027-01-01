import { describe, it, expect } from 'vitest';
import {
  DEFAULT_PRE_NOTIFICATION_TEMPLATE,
  parsePreNotificationTemplate,
  interpolatePreNotification,
  renderPreNotification,
  buildPreNotificationEmailPayload,
  countSentPreNotifications,
  describePreNotificationSend,
  preNoticeChangedWords,
  preNoticeNobodyWords,
  preNoticeWords,
  type PreNoticeList,
  type PreNoticeWindow,
  type PreNotificationTokens,
  type PreNotificationEmailInput,
  sendAgainWords,
  sendCounts,
} from './preNotification';

const tokens: PreNotificationTokens = {
  customer: 'Green Acres Farm',
  jobNumber: 'JOB-2026-0042',
  jobDate: '2026-06-30',
};

describe('parsePreNotificationTemplate', () => {
  it('falls back to the default on null/blank input', () => {
    expect(parsePreNotificationTemplate(null)).toEqual(DEFAULT_PRE_NOTIFICATION_TEMPLATE);
    expect(parsePreNotificationTemplate(undefined)).toEqual(DEFAULT_PRE_NOTIFICATION_TEMPLATE);
    expect(parsePreNotificationTemplate('   ')).toEqual(DEFAULT_PRE_NOTIFICATION_TEMPLATE);
  });

  it('falls back to the default on unparseable JSON (never throws)', () => {
    expect(parsePreNotificationTemplate('{not json')).toEqual(DEFAULT_PRE_NOTIFICATION_TEMPLATE);
  });

  it('uses the owner-edited subject + body when present', () => {
    const raw = JSON.stringify({ subject: 'Heads up', body: 'Hi {{customer}}' });
    expect(parsePreNotificationTemplate(raw)).toEqual({ subject: 'Heads up', body: 'Hi {{customer}}' });
  });

  it('fills only the missing field from the default (partial override)', () => {
    const raw = JSON.stringify({ subject: 'Custom subject only' });
    const t = parsePreNotificationTemplate(raw);
    expect(t.subject).toBe('Custom subject only');
    expect(t.body).toBe(DEFAULT_PRE_NOTIFICATION_TEMPLATE.body);
  });
});

describe('interpolatePreNotification', () => {
  it('replaces all supported placeholders (every occurrence)', () => {
    const out = interpolatePreNotification(
      '{{customer}} / {{job_number}} / {{job_date}} / {{customer}}',
      tokens,
    );
    expect(out).toBe('Green Acres Farm / JOB-2026-0042 / 2026-06-30 / Green Acres Farm');
  });

  it.each(['Smith $& Sons', "Cash$'n Carry", 'Big$$ Farm', '$1 Acres'])('puts a farm name with a $ in it as it is: %s', (customer) => {
    expect(interpolatePreNotification('Hello {{customer}}, job {{job_number}}', { ...tokens, customer })).toBe(`Hello ${customer}, job JOB-2026-0042`);
  });

  it('tolerates inner whitespace in the token braces', () => {
    expect(interpolatePreNotification('Hi {{ customer }}', tokens)).toBe('Hi Green Acres Farm');
  });

  it('leaves unknown placeholders untouched (visible typo, not silent blank)', () => {
    expect(interpolatePreNotification('Hi {{grower}}', tokens)).toBe('Hi {{grower}}');
  });
});

describe('renderPreNotification', () => {
  it('renders subject + body together', () => {
    const r = renderPreNotification(
      { subject: 'Notice for {{customer}}', body: 'Job {{job_number}} on {{job_date}}' },
      tokens,
    );
    expect(r.subject).toBe('Notice for Green Acres Farm');
    expect(r.body).toBe('Job JOB-2026-0042 on 2026-06-30');
  });

  it('the seeded default renders with the real customer/job tokens', () => {
    const r = renderPreNotification(DEFAULT_PRE_NOTIFICATION_TEMPLATE, tokens);
    expect(r.body).toContain('Hello Green Acres Farm,');
    expect(r.body).toContain('Job JOB-2026-0042');
    expect(r.body).toContain('2026-06-30');
    // no leftover placeholder markers
    expect(r.body).not.toContain('{{');
  });
});

describe('buildPreNotificationEmailPayload', () => {
  const base: PreNotificationEmailInput = {
    customerEmail: 'farmer@example.com',
    customerId: 'cust-123',
    jobId: 'job-456',
    subject: 'Upcoming application',
    body: 'Hello Green Acres Farm,\n\nWe are coming out soon.',
    nowMs: 1_700_000_000_000,
  };

  it('addresses the email to the resolved customer email + correct type', () => {
    const p = buildPreNotificationEmailPayload(base);
    expect(p.to).toBe('farmer@example.com');
    expect(p.customer_id).toBe('cust-123');
    expect(p.email_type).toBe('pre_application_notice');
    expect(p.subject).toBe('Upcoming application');
  });

  it('throws an honest error (no send) when the customer has no email on file', () => {
    expect(() => buildPreNotificationEmailPayload({ ...base, customerEmail: null }))
      .toThrow('Customer does not have an email address on file');
    expect(() => buildPreNotificationEmailPayload({ ...base, customerEmail: '' }))
      .toThrow('Customer does not have an email address on file');
    expect(() => buildPreNotificationEmailPayload({ ...base, customerEmail: '   ' }))
      .toThrow('Customer does not have an email address on file');
  });

  it('trims surrounding whitespace from the recipient', () => {
    const p = buildPreNotificationEmailPayload({ ...base, customerEmail: '  farmer@example.com  ' });
    expect(p.to).toBe('farmer@example.com');
  });

  it('builds a deterministic, per-job+customer idempotency key', () => {
    const p = buildPreNotificationEmailPayload(base);
    expect(p.idempotency_key).toBe('pre-notice-job-456-cust-123-1700000000000');
  });

  it('renders the plain-text body into branded HTML and escapes HTML metachars', () => {
    const p = buildPreNotificationEmailPayload({ ...base, body: 'A & B <tag>' });
    expect(p.html).toContain('A &amp; B &lt;tag&gt;');
    // branded wrapper present
    expect(p.html).toContain('Crop RX Solutions');
  });

  it('has no attachments (pre-notice is body-only)', () => {
    const p = buildPreNotificationEmailPayload(base);
    expect(p.attachments).toBeUndefined();
  });
});

// ── #40 MED: re-send safety (warn before re-notifying already-sent customers) ──

describe('countSentPreNotifications', () => {
  it('counts only pre rows with status sent', () => {
    const rows = [
      { notification_type: 'pre', status: 'sent' },
      { notification_type: 'pre', status: 'sent' },
      { notification_type: 'pre', status: 'failed' }, // not yet emailed — NOT counted
      { notification_type: 'post', status: 'sent' },   // post notice — NOT a pre-notification
    ];
    expect(countSentPreNotifications(rows)).toBe(2);
  });

  it('returns 0 when nothing has been sent (empty or all-failed)', () => {
    expect(countSentPreNotifications([])).toBe(0);
    expect(countSentPreNotifications([
      { notification_type: 'pre', status: 'failed' },
      { notification_type: 'pre', status: 'failed' },
    ])).toBe(0);
  });
});

describe('describePreNotificationSend', () => {
  it('first send (0 already sent): default Send label, no re-send warning', () => {
    const c = describePreNotificationSend(0);
    expect(c.isResend).toBe(false);
    expect(c.buttonLabel).toBe('Send Pre-Notification');
    expect(c.confirmTitle).toBe('Send Pre-Notification');
    expect(c.confirmLabel).toBe('Send Pre-Notification');
  });

  it('re-send (>=1 already sent): relabels the button, the title and the confirm button', () => {
    const c = describePreNotificationSend(3);
    expect(c.isResend).toBe(true);
    expect(c.buttonLabel).toBe('Re-send Pre-Notification');
    expect(c.confirmTitle).toBe('Re-send Pre-Notification');
    expect(c.confirmLabel).toBe('Re-send Anyway');
  });
});

// ── The window: who is told, and what to check first ──

const jones = { customerId: 'c-jones', name: 'Jones Farm', account: null, hasEmail: true };
const west = { customerId: 'c-west', name: 'West Farm', account: null, hasEmail: true };
const list = (over: Partial<PreNoticeList> = {}): PreNoticeList => ({
  jobDate: '2026-12-30', markedDone: false, noFields: false, doubleEntryFields: [], unlinkedAcres: 0, farms: [jones, west], splitOnly: [], ...over,
});
const row = (customerId: string | null, name: string, over: Partial<PreNoticeWindow['rows'][number]> = {}): PreNoticeWindow['rows'][number] => ({
  id: `n-${customerId}-${over.status}`, notification_type: 'pre', customer_id: customerId, recipient_email: 'x@example.test', status: 'sent', sent_at: '2026-12-29T15:01:00Z', created_at: '2026-12-29T15:00:00Z',
  customer: { farm_name: name }, idempotency_key: 'old:x', ...over,
});
const words = (over: Partial<PreNoticeWindow> = {}) =>
  preNoticeWords({ jobNumber: 'J-7', list: list(), rows: [], today: '2026-12-30', openKey: null, silentKeys: [], ...over });

describe('preNoticeWords', () => {
  it('names the farms and the day, and says nothing else when there is nothing to check', () => {
    expect(words()).toBe('This emails 2 farms with acres still to spray on job J-7: Jones Farm, West Farm. Job date: Dec 30, 2026.');
    expect(words({ list: list({ farms: [jones] }) })).toBe('This emails 1 farm with acres still to spray on job J-7: Jones Farm. Job date: Dec 30, 2026.');
  });

  it.each<[string, Partial<PreNoticeList>, string]>([
    ['a day that has passed', { jobDate: '2026-12-20' }, 'Dec 20, 2026 has passed. Check the day before sending.'],
    ['a job the crew marked done', { markedDone: true }, 'The crew marked this job done.'],
    ['one possible double entry, as given', { doubleEntryFields: ['North (Jones Farm)'] }, 'North (Jones Farm) has two entries that may be the same pass, so its acres left are not certain. Check Field work review.'],
    ['two possible double entries', { doubleEntryFields: ['East', 'North'] }, 'East, North each have two entries that may be the same pass, so their acres left are not certain. Check Field work review.'],
    ['acres left on spots with no field', { unlinkedAcres: 25 }, 'The crew reported 25 acres left, added over all entries on spots with no field linked. Link the fields in Field work review to tell their farms.'],
    ["a farm only on the job's own split", { splitOnly: [{ customerId: 'c-smith', name: 'Smith Farm', account: null }] }, "Smith Farm is on this job's saved split but is not on this list. Check who should pay for the remaining fields before sending."],
  ])('warns about %s', (_what, over, says) => {
    expect(words({ list: list(over) })).toContain(says);
    expect(words()).not.toContain(says);
  });

  it('a job with no fields goes to its customer and says so, not "acres still to spray"', () => {
    const said = words({ list: list({ noFields: true, farms: [jones] }) });
    expect(said).toBe('This emails 1 farm on job J-7: Jones Farm. Job date: Dec 30, 2026. This job has no fields, so the notice goes to its customer, Jones Farm.');
  });

  it('counts only farms with an email, in the first line and in "told again now"', () => {
    const east = { customerId: 'c-east', name: 'East Farm', account: null, hasEmail: false };
    const rows = [row('c-jones', 'Jones Farm'), row('c-east', 'East Farm'), row('c-smith', 'Smith Farm'), row('c-west', 'West Farm', { notification_type: 'post' })];
    expect(words({ list: list({ farms: [jones, east] }), rows })).toBe('This emails 1 farm with acres still to spray on job J-7: Jones Farm. Job date: Dec 30, 2026. '
      + 'Told before, and told again now: Jones Farm. Told before, not on this list: Smith Farm. No email on file, so only recorded: East Farm.');
    expect(words({ list: list({ farms: [east] }) })).toBe('Job date: Dec 30, 2026. No email on file, so only recorded: East Farm.');
  });

  it('two farms with one name are told apart: by account on the lists, as "another" in the log', () => {
    const first = { ...jones, account: '101' };
    const said = words({ list: list({ farms: [first], splitOnly: [{ customerId: 'c-j2', name: 'Jones Farm', account: '202' }] }), rows: [row('c-j3', 'jones  farm'), row('c-j2', 'Jones Farm')] });
    expect(said).toContain('1 farm with acres still to spray on job J-7: Jones Farm (account 101).');
    expect(said).toContain("Jones Farm (account 202) is on this job's saved split");
    expect(said).toContain('Told before, not on this list: another jones  farm, Jones Farm (account 202).');
  });

  it('a line marked Failed may have gone out, unless this page knows nothing left or there was no address', () => {
    const says = 'An earlier try to Jones Farm is marked Failed, but its email may have gone out. Check with them first.';
    const failed = row('c-jones', 'Jones Farm', { status: 'failed', idempotency_key: 'k1:c-jones' });
    expect(words({ rows: [failed] })).toContain(says);
    expect(words({ rows: [failed], silentKeys: ['k1'] })).not.toContain('marked Failed');
    expect(words({ rows: [{ ...failed, recipient_email: null }] })).not.toContain('marked Failed');
  });

  it('that warning is given beside an older successful notice and for a farm no longer on the list, not once a later notice went out', () => {
    const says = 'An earlier try to Jones Farm is marked Failed, but its email may have gone out.';
    const failed = row('c-jones', 'Jones Farm', { status: 'failed', idempotency_key: 'k1:c-jones', sent_at: null, created_at: '2026-12-29T16:00:00Z' });
    const told = row('c-jones', 'Jones Farm'); // an hour earlier
    for (const rows of [[failed, told], [told, failed]]) {
      expect(words({ rows })).toContain('Told before, and told again now: Jones Farm.');
      expect(words({ rows })).toContain(says);
    }
    // Its line is older, but it was sent after the failed try.
    expect(words({ rows: [failed, { ...told, sent_at: '2026-12-29T17:00:00.123456+00:00' }] })).not.toContain('marked Failed');
    // The open try of this page told the farm since.
    const mine = row('c-jones', 'Jones Farm', { idempotency_key: 'k2:c-jones', created_at: '2026-12-29T18:00:00Z', sent_at: '2026-12-29T18:00:05Z' });
    expect(words({ rows: [mine, failed], openKey: 'k2' })).not.toContain('marked Failed');
    expect(words({ rows: [{ ...mine, status: 'failed', sent_at: null }, failed], openKey: 'k2' })).toContain(says);
    expect(words({ rows: [row('c-west', 'West Farm'), failed] })).toContain(says);
    expect(words({ rows: [failed], list: list({ farms: [west] }) })).toContain(says);
  });

  it("this page's own unfinished try is finished, not warned about", () => {
    const rows = [row('c-jones', 'Jones Farm', { idempotency_key: 'k1:c-jones' }), row('c-west', 'West Farm', { status: 'failed', idempotency_key: 'k1:c-west' })];
    const said = words({ rows, openKey: 'k1' });
    expect(said).toMatch(/^The last try from this page did not finish\. This finishes it for Jones Farm, West Farm; anyone that try already emailed is not emailed again\./);
    expect(said).not.toMatch(/Told before|marked Failed/);
  });
});

describe('a notice with nobody to go to, and one that changed', () => {
  it('gives the reason', () => {
    expect(preNoticeNobodyWords(list({ farms: [] }), false)).toBe('No field on this job has acres left to spray. Nothing was sent.');
    expect(preNoticeNobodyWords(list({ farms: [] }), true)).toBe('No field on this job has acres left to spray. Nothing more was sent.');
    expect(preNoticeNobodyWords(list({ farms: [], unlinkedAcres: 25 }), false)).toBe(
      'The crew reported 25 acres left, added over all entries on spots with no field linked. Link the fields in Field work review to tell their farms. Nothing was sent.');
  });

  it('never says "Nothing was sent" after an email of the same try went out', () => {
    expect(preNoticeChangedWords('farms', false)).toBe("Nothing was sent yet: the farms or the job's date changed. Check the new list. ");
    expect(preNoticeChangedWords('farms', true)).toBe("Nothing more was sent: the farms or the job's date changed. Check the new list. ");
  });
});

describe('sendCounts', () => {
  it('keeps an email that went out apart from one that failed', () => {
    expect(sendCounts(1, 1, 0)).toBe('1 sent; 1 email(s) failed.');
    expect(sendCounts(1, 0, 1)).toBe('1 sent; 1 went out but could not be recorded as sent.');
    expect(sendCounts(2, 0, 0)).toBe('2 sent.');
    expect(sendAgainWords(0)).toContain('Nobody is emailed twice');
    expect(sendAgainWords(1)).toBe('Fix and click Send again to retry.');
    // Without a clear answer the next press emails again, under the same key; it does not only record.
    expect(sendAgainWords(0, 1)).toBe('Click Send again on this page to try those emails again. Nobody is emailed twice.');
  });
});
