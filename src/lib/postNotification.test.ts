import { describe, it, expect } from 'vitest';
import {
  DEFAULT_POST_NOTIFICATION_TEMPLATE,
  parsePostNotificationTemplate,
  interpolatePostNotification,
  renderPostNotification,
  buildPostNotificationEmailPayload,
  countSentPostNotifications,
  customersTold,
  describeInvoiceNoticeSend,
  describeJobNoticeSend,
  type NoticeFarm,
  type OpenNotice,
  describePostNotificationSend,
  ZERO_ACRES_LEFT_OUT,
  type PostNotificationTokens,
  type PostNotificationEmailInput,
} from './postNotification';

const tokens: PostNotificationTokens = {
  customer: 'Green Acres Farm',
  jobNumber: 'JOB-2026-0042',
  jobDate: '2026-06-30',
};

describe('parsePostNotificationTemplate', () => {
  it('falls back to the default on null/blank input', () => {
    expect(parsePostNotificationTemplate(null)).toEqual(DEFAULT_POST_NOTIFICATION_TEMPLATE);
    expect(parsePostNotificationTemplate(undefined)).toEqual(DEFAULT_POST_NOTIFICATION_TEMPLATE);
    expect(parsePostNotificationTemplate('   ')).toEqual(DEFAULT_POST_NOTIFICATION_TEMPLATE);
  });

  it('falls back to the default on unparseable JSON (never throws)', () => {
    expect(parsePostNotificationTemplate('{not json')).toEqual(DEFAULT_POST_NOTIFICATION_TEMPLATE);
  });

  it('uses the owner-edited subject + body when present', () => {
    const raw = JSON.stringify({ subject: 'All done', body: 'Hi {{customer}}' });
    expect(parsePostNotificationTemplate(raw)).toEqual({ subject: 'All done', body: 'Hi {{customer}}' });
  });

  it('fills only the missing field from the default (partial override)', () => {
    const raw = JSON.stringify({ subject: 'Custom subject only' });
    const t = parsePostNotificationTemplate(raw);
    expect(t.subject).toBe('Custom subject only');
    expect(t.body).toBe(DEFAULT_POST_NOTIFICATION_TEMPLATE.body);
  });
});

describe('interpolatePostNotification', () => {
  it('replaces all supported placeholders (every occurrence)', () => {
    const out = interpolatePostNotification(
      '{{customer}} / {{job_number}} / {{job_date}} / {{customer}}',
      tokens,
    );
    expect(out).toBe('Green Acres Farm / JOB-2026-0042 / 2026-06-30 / Green Acres Farm');
  });

  it('tolerates inner whitespace in the token braces', () => {
    expect(interpolatePostNotification('Hi {{ customer }}', tokens)).toBe('Hi Green Acres Farm');
  });

  it('leaves unknown placeholders untouched (visible typo, not silent blank)', () => {
    expect(interpolatePostNotification('Hi {{grower}}', tokens)).toBe('Hi {{grower}}');
  });
});

describe('renderPostNotification', () => {
  it('renders subject + body together', () => {
    const r = renderPostNotification(
      { subject: 'Complete for {{customer}}', body: 'Job {{job_number}} on {{job_date}}' },
      tokens,
    );
    expect(r.subject).toBe('Complete for Green Acres Farm');
    expect(r.body).toBe('Job JOB-2026-0042 on 2026-06-30');
  });

  it('the seeded default renders with the real customer/job tokens', () => {
    const r = renderPostNotification(DEFAULT_POST_NOTIFICATION_TEMPLATE, tokens);
    expect(r.body).toContain('Hello Green Acres Farm,');
    expect(r.body).toContain('Job JOB-2026-0042');
    expect(r.body).toContain('2026-06-30');
    // no leftover placeholder markers
    expect(r.body).not.toContain('{{');
  });
});

describe('buildPostNotificationEmailPayload', () => {
  const base: PostNotificationEmailInput = {
    customerEmail: 'farmer@example.com',
    customerId: 'cust-123',
    jobId: 'job-456',
    subject: 'Application complete',
    body: 'Hello Green Acres Farm,\n\nThe application is done.',
    nowMs: 1_700_000_000_000,
  };

  it('addresses the email to the resolved customer email + correct type', () => {
    const p = buildPostNotificationEmailPayload(base);
    expect(p.to).toBe('farmer@example.com');
    expect(p.customer_id).toBe('cust-123');
    expect(p.email_type).toBe('post_application_notice');
    expect(p.subject).toBe('Application complete');
  });

  it('throws an honest error (no send) when the customer has no email on file', () => {
    expect(() => buildPostNotificationEmailPayload({ ...base, customerEmail: null }))
      .toThrow('Customer does not have an email address on file');
    expect(() => buildPostNotificationEmailPayload({ ...base, customerEmail: '' }))
      .toThrow('Customer does not have an email address on file');
    expect(() => buildPostNotificationEmailPayload({ ...base, customerEmail: '   ' }))
      .toThrow('Customer does not have an email address on file');
  });

  it('trims surrounding whitespace from the recipient', () => {
    const p = buildPostNotificationEmailPayload({ ...base, customerEmail: '  farmer@example.com  ' });
    expect(p.to).toBe('farmer@example.com');
  });

  it('builds a deterministic, per-job+customer idempotency key', () => {
    const p = buildPostNotificationEmailPayload(base);
    expect(p.idempotency_key).toBe('post-notice-job-456-cust-123-1700000000000');
  });

  it('renders the plain-text body into branded HTML and escapes HTML metachars', () => {
    const p = buildPostNotificationEmailPayload({ ...base, body: 'A & B <tag>' });
    expect(p.html).toContain('A &amp; B &lt;tag&gt;');
    // branded wrapper present
    expect(p.html).toContain('Crop RX Solutions');
  });

  it('has no attachments (post-notice is body-only)', () => {
    const p = buildPostNotificationEmailPayload(base);
    expect(p.attachments).toBeUndefined();
  });
});

// ── #41: re-send safety (warn before re-notifying already-sent customers) ──────

describe('countSentPostNotifications', () => {
  it('counts only post rows with status sent', () => {
    const rows = [
      { notification_type: 'post', status: 'sent' },
      { notification_type: 'post', status: 'sent' },
      { notification_type: 'post', status: 'failed' }, // not yet emailed — NOT counted
      { notification_type: 'pre', status: 'sent' },     // pre notice — NOT a post-notification
    ];
    expect(countSentPostNotifications(rows)).toBe(2);
  });

  it('returns 0 when nothing has been sent (empty or all-failed)', () => {
    expect(countSentPostNotifications([])).toBe(0);
    expect(countSentPostNotifications([
      { notification_type: 'post', status: 'failed' },
      { notification_type: 'post', status: 'failed' },
    ])).toBe(0);
  });
});

describe('describePostNotificationSend', () => {
  it('first send (0 already sent): default Send label, no re-send warning', () => {
    const c = describePostNotificationSend(0);
    expect(c.isResend).toBe(false);
    expect(c.buttonLabel).toBe('Send Post-Notification');
    expect(c.confirmTitle).toBe('Send Post-Notification');
    expect(c.confirmLabel).toBe('Send Post-Notification');
    expect(c.confirmMessage).not.toMatch(/second time/i);
  });

  it('re-send (>=1 already sent): relabels + warns about a SECOND notification', () => {
    const c = describePostNotificationSend(3);
    expect(c.isResend).toBe(true);
    expect(c.buttonLabel).toBe('Re-send Post-Notification');
    expect(c.confirmTitle).toBe('Re-send Post-Notification');
    expect(c.confirmLabel).toBe('Re-send Anyway');
    // the warning must state how many, who gets it now, and that an earlier one can get it again
    expect(c.confirmMessage).toContain('3 customers');
    expect(c.confirmMessage).toMatch(/goes to the customers this job bills now, and one who already got the notice gets it a second time/);
    expect(c.confirmMessage).toContain(ZERO_ACRES_LEFT_OUT);
  });

  it('singularizes the customer count in the warning', () => {
    const c = describePostNotificationSend(1);
    expect(c.confirmMessage).toContain('1 customer.');
    expect(c.confirmMessage).not.toContain('1 customers');
  });
});

describe('who was told (the invoice card and window)', () => {
  const row = (customer: string, status: 'sent' | 'failed', at: string, over: Partial<Parameters<typeof customersTold>[0][number]> = {}) => ({
    notification_type: 'post' as const, customer_id: customer, customer: { farm_name: `Farm ${customer}` }, recipient_email: 'a@example.test',
    status, sent_at: status === 'sent' ? at : null, created_at: at, idempotency_key: null, ...over,
  });
  const told = (n: string, day: string, over: Partial<NoticeFarm> = {}): NoticeFarm => ({ customerId: n, name: `Farm ${n}`, day, account: null, dayOnRecord: true, hasEmail: true, fieldIds: null, ...over });
  const LIST = [told('A', '2026-12-28'), told('B', '2026-12-26')];
  const words = (rows: Parameters<typeof customersTold>[0], open: OpenNotice | null = null, farms = LIST) => describeInvoiceNoticeSend({ jobNumber: 'J-7', farms, rows, open });
  const jobWords = (rows: Parameters<typeof customersTold>[0], open: OpenNotice | null = null, farms = LIST) => describeJobNoticeSend({ jobNumber: 'J-7', farms, rows, open });

  it('three sends to one customer are one customer', () => {
    const rows = ['28', '27', '26'].map((d) => row('A', 'sent', `2026-12-${d}T18:00:00Z`));
    expect(countSentPostNotifications(rows)).toBe(1);
    expect(countSentPostNotifications([...rows, row('B', 'sent', '2026-12-20T18:00:00Z')])).toBe(2);
    expect(describePostNotificationSend(countSentPostNotifications(rows)).confirmMessage).toContain('sent to 1 customer.');
  });

  it('a later failed try does not hide an earlier send, and an older one says nothing', () => {
    expect(customersTold([
      row('A', 'failed', '2026-12-28T18:00:00Z'), row('A', 'sent', '2026-12-27T18:00:00Z'), row('A', 'failed', '2026-12-26T18:00:00Z'),
      row('B', 'failed', '2026-12-26T18:00:00Z', { recipient_email: null }), row('C', 'sent', '2026-12-26T18:00:00Z', { notification_type: 'pre' }),
    ])).toEqual([
      { customerId: 'A', name: 'Farm A', sentAt: '2026-12-27T18:00:00Z', laterTry: 'failed', mayHaveGone: true }, { customerId: 'B', name: 'Farm B', sentAt: null, laterTry: 'no email', mayHaveGone: false },
    ]);
  });

  it('an older email that may have gone out is still warned about after a try without an address, and after a send', () => {
    for (const later of [row('A', 'failed', '2026-12-28T18:00:00Z', { recipient_email: null }), row('A', 'sent', '2026-12-28T18:00:00Z')]) {
      const { confirmMessage } = words([later, row('A', 'failed', '2026-12-27T18:00:00Z')]);
      expect(confirmMessage).toContain('An earlier try to Farm A is marked Failed, but its email may have gone out. Check with them first.');
    }
    expect(words([row('A', 'failed', '2026-12-28T18:00:00Z', { recipient_email: null })]).confirmMessage).not.toContain('may have gone out');
  });

  it('each farm is listed with its own day, whatever the time zone or the time of year', () => {
    const farms = [told('A', '2027-01-01'), told('B', '2026-03-08'), told('C', '2026-11-01'), told('D', '2026-12-31')];
    for (const { confirmMessage } of [words([], null, farms), jobWords([], null, farms)]) {
      expect(confirmMessage).toContain('This emails 4 farms sprayed on job J-7, the whole job: Farm A (sprayed Jan 1), Farm B (sprayed Mar 8), Farm C (sprayed Nov 1), Farm D (sprayed Dec 31).');
    }
  });

  it('one farm; two with the same name; one without an email; a day that is not on record', () => {
    expect(words([], null, [LIST[0]]).confirmMessage).toBe('This emails 1 farm sprayed on job J-7, the whole job: Farm A (sprayed Dec 28). This does not email the invoice.');
    expect(words([], null, [told('A', '2026-12-28', { name: 'Smith Farm', account: '1042' }), told('B', '2026-12-26', { name: 'Smith Farm', account: '1077' })]).confirmMessage)
      .toContain('Smith Farm (account 1042, sprayed Dec 28), Smith Farm (account 1077, sprayed Dec 26).');
    expect(words([], null, [LIST[0], told('E', '2026-12-26', { name: 'East Farm', hasEmail: false, dayOnRecord: false })]).confirmMessage)
      .toBe('This emails 1 farm sprayed on job J-7, the whole job: Farm A (sprayed Dec 28). No email on file, so only recorded: East Farm (sprayed Dec 26). '
        + 'No spray day is on record for East Farm; Dec 26 is used. This does not email the invoice.');
    expect(jobWords([], null, [told('E', '2026-12-26', { name: 'Smith Farm', account: '1042', hasEmail: false })]).confirmMessage).toBe('No email on file, so only recorded: Smith Farm (account 1042, sprayed Dec 26).');
  });

  it('two farms with one name keep their account numbers in every warning', () => {
    const farms = [told('A', '2026-12-28', { name: 'Smith Farm', account: '1042' }), told('B', '2026-12-26', { name: 'Smith Farm', account: '1077' })];
    const smith = { customer: { farm_name: 'Smith Farm' } };
    const rows = [row('A', 'sent', '2026-12-27T18:00:00Z', smith), row('B', 'failed', '2026-12-27T18:00:00Z', { ...smith, idempotency_key: 'mine:B' })];
    expect(words(rows, null, farms).confirmMessage).toContain('Already told: Smith Farm (account 1042, Dec 27). They get it a second time. An earlier try to Smith Farm (account 1077) is marked Failed');
    expect(jobWords(rows, { key: 'mine', onlyMark: false }, farms).confirmMessage).toContain('This finishes it for Smith Farm (account 1077);');
  });

  it('on an invoice, a billed farm that is not on the list is said, and nothing else changes', () => {
    const billed = (customerId: string, name: string) => describeInvoiceNoticeSend({ jobNumber: 'J-7', farms: LIST, rows: [], open: null, billed: { customerId, name, account: '1042' } });
    expect(billed('A', 'Farm A')).toEqual(words([]));
    const says = (name: string) => `Farm B (sprayed Dec 26). The farm billed on this invoice, ${name}, is not on this list. Check who should be told before you send. This does not email the invoice.`;
    expect(billed('J', 'Jones Farm').confirmMessage).toContain(says('Jones Farm'));
    expect(billed('J', 'Farm A').confirmMessage).toContain(says('Farm A (account 1042)')); // the list has another farm with that name
    expect(billed('J', 'Jones Farm')).toMatchObject({ buttonLabel: 'Send spraying notice', confirmLabel: 'Send spraying notice' });
  });

  it('a farm whose email is out but not recorded is not counted as emailed again, nor warned about', () => {
    const rows = [row('A', 'failed', '2026-12-28T18:00:00Z', { id: 'old-A', idempotency_key: 'before:A' })];
    const open = (outdated: boolean): OpenNotice => ({ key: 'new', onlyMark: false, unmarked: [{ notificationId: 'old-A', customerId: 'A', outdated }] });
    for (const { confirmMessage } of [words(rows, open(true)), jobWords(rows, open(true))]) {
      // Its day or the wording changed since: an ordinary new email, with the ordinary warning.
      expect(confirmMessage).toContain('This emails 2 farms sprayed on job J-7, the whole job: Farm A (sprayed Dec 28), Farm B (sprayed Dec 26).');
      expect(confirmMessage).toContain('Already told: Farm A (Dec 28). They get it a second time.');
      expect(confirmMessage).not.toMatch(/may have gone out|only recorded/);
    }
    for (const { confirmMessage } of [words(rows, open(false)), jobWords(rows, open(false))]) {
      expect(confirmMessage).toContain('This emails 1 farm sprayed on job J-7, the whole job: Farm B (sprayed Dec 26). Already emailed by the last try, so only recorded unless its address was changed: Farm A (sprayed Dec 28).');
      expect(confirmMessage).not.toMatch(/may have gone out|second time/);
    }
  });

  it('the first window names the farms and is not the invoice', () => {
    expect(words([])).toEqual({
      isResend: false, buttonLabel: 'Send spraying notice', confirmTitle: 'Send spraying notice?', confirmLabel: 'Send spraying notice',
      confirmMessage: 'This emails 2 farms sprayed on job J-7, the whole job: Farm A (sprayed Dec 28), Farm B (sprayed Dec 26). This does not email the invoice.',
    });
  });

  it('a second window names who was told, and who may have been', () => {
    const again = words([row('B', 'failed', '2026-12-28T18:00:00Z'), row('A', 'sent', '2026-12-27T18:00:00Z')]);
    expect(again.buttonLabel).toBe('Send spraying notice again');
    expect(again.confirmMessage).toContain('Already told: Farm A (Dec 27). They get it a second time.');
    expect(again.confirmMessage).toContain('An earlier try to Farm B is marked Failed, but its email may have gone out. Check with them first.');
  });

  it('a farm told before that is not on the list now is named, and not promised a second email', () => {
    for (const ask of [words, jobWords]) {
      const { confirmMessage } = ask([row('C', 'sent', '2026-12-27T18:00:00Z'), row('A', 'sent', '2026-12-27T18:00:00Z')]);
      expect(confirmMessage).toContain('Already told: Farm A (Dec 27). They get it a second time. Told before, not on this list now and not emailed again: Farm C (Dec 27).');
      expect(ask([row('C', 'sent', '2026-12-27T18:00:00Z')]).confirmMessage).not.toMatch(/second time/);
    }
  });

  it('a page with an open try promises only for that try\'s own rows, and warns about every other send', () => {
    const open = { key: 'mine', onlyMark: false };
    const mine = [row('B', 'failed', '2026-12-28T18:00:00Z', { idempotency_key: 'mine:B' }), row('A', 'sent', '2026-12-28T18:00:00Z', { idempotency_key: 'mine:A' })];
    const finish = 'The last try from this page did not finish. This finishes it for Farm B, Farm A; anyone that try already emailed is not emailed again. If you changed an email address, reload the page first.';
    for (const { confirmMessage } of [words(mine, open), jobWords(mine, open)]) {
      expect(confirmMessage).toContain(`${finish} The farms: Farm A (sprayed Dec 28), Farm B (sprayed Dec 26).`);
      expect(confirmMessage).not.toMatch(/second time|may have gone out|This emails/);
    }
    // Somebody else sent it in between, and one of theirs is marked Failed.
    const theirs = [row('A', 'sent', '2026-12-28T19:00:00Z', { idempotency_key: 'theirs:A' }), row('C', 'failed', '2026-12-28T19:00:00Z', { idempotency_key: 'theirs:C' })];
    for (const { confirmMessage } of [words([...theirs, ...mine], open), jobWords([...theirs, ...mine], open)]) {
      expect(confirmMessage).toContain(finish);
      expect(confirmMessage).toContain('Already told: Farm A (Dec 28). They can get it a second time.');
      expect(confirmMessage).toContain('An earlier try to Farm C is marked Failed, but its email may have gone out. Check with them first.');
    }
    // The first request never reached the server: nothing of it is there to finish.
    expect(words(theirs, open)).toEqual(words(theirs));
    expect(jobWords(theirs, open)).toEqual(jobWords(theirs));
  });

  it('when only the marking is left, it says nobody is emailed', () => {
    const rows = [row('A', 'failed', '2026-12-28T18:00:00Z', { idempotency_key: 'mine:A' })];
    const says = 'The last email went out but was not recorded. This only records it; nobody is emailed again.';
    expect(words(rows, { key: 'mine', onlyMark: true }).confirmMessage).toBe(says);
    expect(jobWords(rows, { key: 'mine', onlyMark: true }).confirmMessage).toBe(says);
    expect(words([], { key: 'new', onlyMark: true }, []).confirmMessage).toBe(says); // nobody is on the list any more
  });

  it('the job page keeps its button names and says the same about who was told', () => {
    const { confirmMessage: _first, ...first } = describePostNotificationSend(0);
    const { confirmMessage: _again, ...again } = describePostNotificationSend(1);
    expect(jobWords([row('B', 'failed', '2026-12-28T18:00:00Z')])).toEqual({ ...first,
      confirmMessage: 'This emails 2 farms sprayed on job J-7, the whole job: Farm A (sprayed Dec 28), Farm B (sprayed Dec 26). An earlier try to Farm B is marked Failed, but its email may have gone out. Check with them first.' });
    expect(jobWords([row('A', 'sent', '2026-12-28T18:00:00Z')])).toEqual({ ...again,
      confirmMessage: 'This emails 2 farms sprayed on job J-7, the whole job: Farm A (sprayed Dec 28), Farm B (sprayed Dec 26). This job already has post-notifications sent to 1 customer. Already told: Farm A (Dec 28). They get it a second time.' });
  });

  it('a name with a $ in it is written as it is', () => {
    expect(renderPostNotification({ subject: '{{customer}}', body: 'a {{customer}} b' }, { customer: "$& $' $1", jobNumber: '', jobDate: '' })).toEqual({ subject: "$& $' $1", body: "a $& $' $1 b" });
  });
});
