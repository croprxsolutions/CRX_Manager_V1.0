import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildInMemoryQuery } from '../test-utils/inMemoryQuery';

const H = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('./db', () => ({ supabase: { from: H.from } }));

import { deletedShareWarning } from './deletedShares';

const row = (n: number, over: Record<string, unknown> = {}) => ({
  id: `inv-${n}`, invoice_number: `INV-${n}`, invoice_group_id: 'g1', customer_id: `c${n}`, total_amount_cents: 60000,
  status: 'draft', deleted_at: null, customer: { farm_name: `Farm ${n}` }, ...over,
});
const gone = { deleted_at: '2027-01-02T12:00:00Z' };
const given = (rows: Record<string, unknown>[]) => H.from.mockImplementation(() => buildInMemoryQuery(rows));

describe('deletedShareWarning', () => {
  beforeEach(() => vi.clearAllMocks());

  it('names the payer, the amount and the invoice that was deleted', async () => {
    given([row(1), row(2, gone)]);
    expect(await deletedShareWarning(['g1'])).toBe('An invoice in this split was deleted, so this payer will not be billed: Farm 2 $600.00 (INV-2).');
  });

  it('names every one across several splits, and only from those splits', async () => {
    given([row(1), row(2, gone), row(3, { ...gone, invoice_group_id: 'g2', total_amount_cents: 1250 }), row(4, { ...gone, invoice_group_id: 'g3' })]);
    expect(await deletedShareWarning(['g1', 'g2', 'g1'])).toBe(
      'Invoices in the split were deleted, so these will not be billed: Farm 2 $600.00 (INV-2); Farm 3 $12.50 (INV-3).');
  });

  it('says nothing when the split is whole, the payer is still billed in it, or the database refuses the split (a cancelled one)', async () => {
    given([row(1), row(2)]);
    expect(await deletedShareWarning(['g1'])).toBeNull();
    given([row(1), row(2, gone), row(5, { customer_id: 'c2' })]);
    expect(await deletedShareWarning(['g1'])).toBeNull();
    given([row(1), row(2, { ...gone, status: 'cancelled' })]);
    expect(await deletedShareWarning(['g1'])).toBeNull();
  });

  it('a payer billed in another split, or whose other invoice was voided, is still named', async () => {
    given([row(1), row(2, gone), row(5, { customer_id: 'c2', invoice_group_id: 'g2' }), row(6, { customer_id: 'c2', status: 'voided' })]);
    expect(await deletedShareWarning(['g1', 'g2'])).toContain('Farm 2 $600.00 (INV-2)');
  });

  it('still warns when the payer name cannot be read', async () => {
    given([row(1), row(2, { ...gone, customer: null })]);
    expect(await deletedShareWarning(['g1'])).toContain('a payer not shown $600.00 (INV-2)');
  });

  it('reads nothing when no invoice is in a split', async () => {
    expect(await deletedShareWarning([null, undefined])).toBeNull();
    expect(H.from).not.toHaveBeenCalled();
  });

  it('a failed, missing or cut-off answer is never "nobody was left out"', async () => {
    const answer = (data: unknown, error: unknown) => {
      const chain: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data, error }).then(ok) };
      for (const m of ['select', 'in', 'order']) chain[m] = () => chain;
      H.from.mockReturnValue(chain);
    };
    answer(null, { message: 'connection reset' });
    await expect(deletedShareWarning(['g1'])).rejects.toBeTruthy();
    answer(null, null);
    await expect(deletedShareWarning(['g1'])).rejects.toThrow('read in full');
    answer(Array.from({ length: 1000 }, (_, n) => row(n)), null);
    await expect(deletedShareWarning(['g1'])).rejects.toThrow('read in full');
  });
});
