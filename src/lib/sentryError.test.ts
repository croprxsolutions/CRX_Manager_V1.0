import { describe, expect, it } from 'vitest';
import { toSentryError } from './sentryError';

describe('toSentryError', () => {
  it('keeps a real Error with no figures as the same object', () => {
    const err = new Error('boom');
    expect(toSentryError(err)).toBe(err);
  });

  it('blanks figures in a real Error and keeps its name and stack location', () => {
    const err = new TypeError('Payment of $1,250.75 failed for invoice INV-2026-0042');
    const result = toSentryError(err);
    expect(result.message).toBe('Payment of $# failed for invoice INV-#-#');
    expect(result.name).toBe('TypeError');
    expect(result.stack).not.toContain('1,250.75');
    expect(result.stack).toContain('sentryError.test');
  });

  it('keeps figures out of the stack even when the message holds a $& sequence, and drops the unscrubbed cause', () => {
    const err = Object.assign(new Error('Charge $& 125.75 failed'), { cause: new Error('refresh_token=secret123') });
    const result = toSentryError(err);
    expect(result.message).toBe('Charge $& # failed');
    expect(result.stack).not.toContain('125.75');
    expect((result as { cause?: unknown }).cause).toBeUndefined();
  });

  it('changes only the first stack line, so frame line numbers survive a short message', () => {
    const err = new Error('1');
    err.stack = 'Error: 1\n    at pay (src/foo.ts:101:10)';
    expect(toSentryError(err).stack).toBe('Error: #\n    at pay (src/foo.ts:101:10)');
    const firefox = new Error('Invoice 42 failed');
    firefox.stack = 'pay@src/foo.ts:7:3';
    expect(toSentryError(firefox).stack).toBe('pay@src/foo.ts:7:3');
  });

  it('titles a Supabase error object with its own message, not [object Object]', () => {
    const err = { code: 'P0001', details: null, hint: null, message: 'PRODUCT_PARENT_GROUP_CHANGED: a size changed, build a new proposal' };
    expect(toSentryError(err).message).toBe('PRODUCT_PARENT_GROUP_CHANGED: a size changed, build a new proposal');
  });

  it('blanks amounts and invoice numbers in a database message', () => {
    const err = { code: 'P0001', details: null, hint: null, message: 'Allocation of 1,250.75 exceeds balance 980.10 on invoice INV-2026-0042' };
    expect(toSentryError(err).message).toBe('Allocation of # exceeds balance # on invoice INV-#-#');
  });

  it.each([
    ['a whole JWT', 'expired eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2ln42 at 10', 'expired [REDACTED] at #'],
    ['a Bearer header', 'sent Bearer abc123def456 twice', 'sent [REDACTED] twice'],
    ['link tokens', '/reset#access_token=ab12&refresh_token=r3fr35h&type=recovery ?token_hash=pk9&code=x1', '/reset#[REDACTED]&[REDACTED]&[REDACTED] ?[REDACTED]&[REDACTED]'],
    ['a PKCE verifier', 'callback code_verifier=pkceSecret42 failed', 'callback [REDACTED] failed'],
    ['an email address', 'Resend: "Grow.Er+1@farm-7.example" is not allowed (to <b@x.test>)', 'Resend: "[REDACTED]" is not allowed (to <[REDACTED]>)'],
    ['an address that ends in an apostrophe', "refused sales'@farm.example", 'refused [REDACTED]'],
    ['an apostrophe inside an address', "refused alex.o'neil@farm.example here", 'refused [REDACTED] here'],
    ['a name in double quotes before the @', 'refused "Farm (West), A"@farm.example', 'refused [REDACTED]'],
    ['other marks an address may have', "refused a!#$%&*+/=?^_`{|}~-b@farm.example", 'refused [REDACTED]'],
    ['an address in single quotes', "the farm's 'west@farm.example' isn't valid", "the farm's '[REDACTED]' isn't valid"],
    ['an address with an = in it', 'refused jane+ref=west@farm.example', 'refused [REDACTED]'],
    ['a long encoded address, whole', `refused west${'%2B'.repeat(60)}%40farm.example`, 'refused [REDACTED]'],
    ['a long token after an address', `/x?email=west@farm.example&token=${'s'.repeat(400)}&z=1`, '[REDACTED]&[REDACTED]&[REDACTED]'],
    ['a long token after an encoded address', `email=west%40farm.example#token=${'s'.repeat(400)} failed`, '[REDACTED]#[REDACTED] failed'],
    ['a long run after an @', `west@${'s'.repeat(400)} failed`, '[REDACTED] failed'],
    ['a long token beside an address', `#refresh_token=${'s'.repeat(400)}&to=west@farm.example`, '#[REDACTED]'],
    ['an encoded email address', 'GET /customers?to grower%40farm.example failed', 'GET /customers?to [REDACTED] failed'],
    ['a secret with an address-like piece in it', 'retry /x?code=ab@cd.example:restOfSecret(more)&state=q1 failed', 'retry [REDACTED]&[REDACTED] failed'],
    ['fullwidth digits', 'Invoice ２０２６-００４２', 'Invoice #-#'],
  ])('removes %s before blanking figures, leaving no piece of it', (_label, message, expected) => {
    expect(toSentryError({ message }).message).toBe(expected);
    expect(toSentryError(new Error(message)).message).toBe(expected);
  });

  it.each([
    ['a string', 'plain text', 'plain text'],
    ['an object without a message', { code: 'X' }, '[object Object]'],
    ['null', null, 'null'],
  ])('wraps %s', (_label, value, expected) => {
    expect(toSentryError(value)).toBeInstanceOf(Error);
    expect(toSentryError(value).message).toBe(expected);
  });
});
