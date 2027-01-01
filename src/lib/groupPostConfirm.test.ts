import { describe, expect, it } from 'vitest';
import { groupPostList, postConfirmText } from './groupPostConfirm';

const row = (id: string, number: string, payer: string | null, cents: number) =>
  ({ id, invoice_number: number, total_amount_cents: cents, customer: payer ? { farm_name: payer } : null });
const payer = (id: string, number: string, name: string, cents: number) =>
  ({ invoice_id: id, invoice_number: number, customer_name: name, amount_cents: cents, split_percentage: 50, acres: null });

describe('the confirm before a split sale posts', () => {
  it('names every payer, invoice and total, and that they post together', () => {
    const group = groupPostList([row('b', 'INV-7-2', 'Farm B', 6328), row('a', 'INV-7-1', 'Farm A', 10000)], []);
    const text = postConfirmText(group, []);
    expect(text.title).toBe('Post all 2 invoices in this split?');
    expect(text.message).toContain('its invoices post together: Farm A $100.00 (INV-7-1); Farm B $63.28 (INV-7-2). Total $163.28.');
    expect(text.confirmLabel).toBe('Post all 2 invoices');
  });

  it('keeps every warning beside the payers', () => {
    const text = postConfirmText(groupPostList([row('a', '1', 'Farm A', 1), row('b', '2', 'Farm B', 2)], []), ['License warning.', 'Brand warning.']);
    expect(text.message).toContain('License warning. Brand warning. Post all 2 anyway?');
    expect(text.message).toContain('Farm B $0.02 (2)');
    expect(text.confirmLabel).toBe('Post all 2 anyway');
  });

  it('keeps the one-invoice words for an invoice alone, or the only one left in its split', () => {
    for (const group of [[], groupPostList([row('a', '1', 'Farm A', 1)], [])]) {
      expect(postConfirmText(group, [])).toEqual({
        title: 'Post this invoice?', message: 'Post this invoice? This will lock amounts and start AR aging.', confirmLabel: 'Post Invoice',
      });
      expect(postConfirmText(group, ['Warning.'])).toMatchObject({ confirmLabel: 'Post anyway', title: 'Post this invoice?' });
    }
  });

  it('names a payer the page lists though this person cannot open that invoice, once each', () => {
    const group = groupPostList([row('a', '1', null, 100)], [payer('a', '1', 'Farm A', 100), payer('b', '2', 'Farm B', 200)]);
    expect(group.map((g) => `${g.payer} ${g.totalCents}`)).toEqual(['Farm A 100', 'Farm B 200']);
  });

  it('never leaves a payer out when the name cannot be read', () => {
    expect(groupPostList([row('a', '1', null, 100)], [])[0].payer).toBe('Payer not shown');
  });
});
