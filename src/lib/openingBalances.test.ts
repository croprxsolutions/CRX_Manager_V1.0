import { describe, expect, it } from 'vitest';
import { daysBetween, dueHelp, earlierInvoiceWarning, openingErrors, openingLineText, openingRetryKey, previewText } from './openingBalances';

const closed = [{ period_start: '2026-11-01', period_end: '2026-11-30' }];
const today = '2026-12-14';

describe('M14 opening balance rules', () => {
  it('refuses $0 and a closed or future as-of date before the server does', () => {
    expect(openingErrors({ amountCents: 0, asOf: '2026-11-30', today, closed })).toEqual({
      amount: 'Enter an amount above $0.00.',
      asOf: 'November is closed. Use Dec 1 to today.',
    });
    expect(openingErrors({ amountCents: null, asOf: '2026-12-15', today, closed })).toEqual({
      amount: 'Enter an amount with no more than two decimal places.',
      asOf: "Can't be after today.",
    });
    expect(openingErrors({ amountCents: 80000, asOf: today, today, closed })).toEqual({});
    expect(openingErrors({ amountCents: 80000, asOf: '0026-12-14', today, closed }).asOf).toBe('Check the year: dates before 01/01/2000 are not accepted.');
  });

  it('says how far past due an old due date is', () => {
    expect(daysBetween('2026-10-01', today)).toBe(74);
    expect(dueHelp('2026-10-01', today, today)).toBe('74 days past due. Past due may draw a finance charge if this customer has them on.');
    expect(dueHelp(null, today, today)).toMatch(/^Leave it as the as-of date/);
  });

  it('previews what the save will do, for each choice', () => {
    expect(previewText('owed', 'Cedar Bend Farms', 80000)).toBe('Cedar Bend Farms will owe $800.00 more. Shows on statements and aging. Not counted as sales.');
    expect(previewText('credit', 'Cedar Bend Farms', 15000)).toBe('Becomes $150.00 of prepay credit, labelled "Opening balance". It pays later invoices like any prepay. Not counted as cash received.');
  });

  it('names who entered it only when given a name (admins)', () => {
    const owed = { kind: 'owed' as const, cents: 80000, day: today, enteredBy: 'Mason Wells', invoiceId: 'i1', invoiceNumber: 'INV-2026-0123', active: true };
    expect(openingLineText(owed, 'Mason Wells')).toBe('Opening balance $800.00 owed · Dec 14 by Mason Wells');
    expect(openingLineText({ ...owed, kind: 'credit', cents: 15000 }, null)).toBe('Opening balance $150.00 in credit · Dec 14');
  });

  it('warns when a CRX invoice is dated on or before the as-of date, and offers the day before when it is open', () => {
    expect(earlierInvoiceWarning('2026-12-10', today, closed, today)).toEqual({
      text: 'This customer has a CRX invoice dated Dec 10. Date this before Dec 10 so payments clear it first.', useDay: '2026-12-09',
    });
    expect(earlierInvoiceWarning('2026-12-01', today, closed, today)?.useDay).toBeNull();
    expect(earlierInvoiceWarning('2026-12-10', '2026-12-09', closed, today)).toBeNull();
    expect(earlierInvoiceWarning(null, today, closed, today)).toBeNull();
  });

  it('keys a retry by the entry itself, so a resend after a lost reply replays it', () => {
    const entry = { actorId: 'a1', customerId: 'c1', kind: 'owed' as const, amountCents: 80000, asOf: today, due: null, note: 'Test ledger', copy: 0, voided: 0 };
    expect(openingRetryKey(entry)).toBe(openingRetryKey({ ...entry }));
    expect(openingRetryKey(entry)).toMatch(/^record_opening_balance:a1:[0-9a-f]{16}$/);
    expect(openingRetryKey({ ...entry, amountCents: 90000 })).not.toBe(openingRetryKey(entry));
    expect(openingRetryKey({ ...entry, actorId: 'a2' })).not.toBe(openingRetryKey(entry));
    // Only a confirmed second identical entry gets its own key.
    expect(openingRetryKey({ ...entry, copy: 1 })).not.toBe(openingRetryKey(entry));
    // Re-entered after the first was voided: its own key, so it is recorded rather than replayed.
    expect(openingRetryKey({ ...entry, voided: 1 })).not.toBe(openingRetryKey(entry));
  });
});
