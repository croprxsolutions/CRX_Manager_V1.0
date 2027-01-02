import { beforeEach, describe, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => ({ reply: { data: null as unknown, error: null as unknown }, eq: vi.fn() }));
vi.mock('./db', () => ({ supabase: { from: () => ({ select: () => ({ eq: (...a: unknown[]) => { H.eq(...a); return Promise.resolve(H.reply); } }) }) } }));

import { currentInvoices, settledText } from './invoicePostStatus';

const row = (n: number, status: string, deleted = false) => ({ id: `i${n}`, invoice_number: `INV-${n}`, status, deleted_at: deleted ? '2027-01-02T00:00:00Z' : null });

describe('what became of an invoice that did not post', () => {
  beforeEach(() => { H.eq.mockClear(); H.reply = { data: [], error: null }; });

  it('a split with one deleted invoice and live drafts is not settled: the post itself answers', async () => {
    H.reply.data = [row(1, 'cancelled', true), row(2, 'draft')];
    const rows = await currentInvoices({ invoiceGroupId: 'g1', invoiceId: 'i2' });
    expect(H.eq).toHaveBeenCalledWith('invoice_group_id', 'g1');
    expect(settledText(rows)).toBeNull();
  });

  it('names the deleted invoice of a split beside the one cancelled later', async () => {
    H.reply.data = [row(1, 'draft', true), row(2, 'cancelled')];
    expect(settledText(await currentInvoices({ invoiceGroupId: 'g1' }))).toBe('INV-1 was deleted. It is not posted. INV-2 was cancelled. It is not posted.');
  });

  it('names a wholly deleted split', async () => {
    H.reply.data = [row(1, 'cancelled', true), row(2, 'draft', true)];
    expect(settledText(await currentInvoices({ invoiceGroupId: 'g1' }))).toBe('INV-1 was deleted. It is not posted. INV-2 was deleted. It is not posted.');
  });

  it('says each outcome of a mixed split, and never calls a voided one posted', () => {
    expect(settledText([row(1, 'paid'), row(2, 'overdue'), row(3, 'voided')])).toBe('Already posted: INV-1, INV-2. INV-3 was voided. It is not posted.');
  });

  it('claims nothing for an unknown status or an empty answer', () => {
    expect(settledText([row(1, 'posted'), row(2, 'something_new')])).toBeNull();
    expect(settledText([])).toBeNull();
  });

  it('throws when the read fails or returns no list, so nobody guesses', async () => {
    H.reply = { data: null, error: new Error('connection reset') };
    await expect(currentInvoices({ invoiceId: 'i1' })).rejects.toThrow('connection reset');
    H.reply = { data: null, error: null };
    await expect(currentInvoices({ invoiceId: 'i1' })).rejects.toThrow('no list');
  });
});
