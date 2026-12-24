import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ rows: [] as object[], rpc: vi.fn() }));
vi.mock('../../lib/db', () => {
  const query = { select: () => query, eq: () => query, order: () => query, then: (done: (v: object) => void) => done({ data: db.rows, error: null }) };
  return { supabase: {}, supabaseUntyped: { from: () => query, rpc: db.rpc }, assertRpcResult: <T,>(data: T) => data };
});

import { loadClosedRecipe } from './mixerTabletApi';

const row = (patch: object) => ({
  id: 'l1', job_id: 'j1', product_id: 'p1', rate_per_acre: 1, rate_unit: 'gal/ac', unit: 'gal', warehouse: null, customer_supplied: false,
  saved_at: null, source_vendor_id: null, product: { product_name: 'Herbicide' }, source: null, ...patch,
});

describe('loadClosedRecipe', () => {
  beforeEach(() => { db.rpc.mockReset(); });

  it('names an archived supplier this login cannot read in the vendor list (Sol r1 MED 11)', async () => {
    db.rows = [row({}), row({ id: 'l2', source_vendor_id: 'v1' }), row({ id: 'l3', source_vendor_id: 'v2', source: { name: 'Seen', is_customer_source: false } })];
    db.rpc.mockResolvedValue({ data: [{ id: 'v1', name: 'Old Supplier', archived: true }], error: null });
    expect((await loadClosedRecipe('j1')).map((l) => l.source_label)).toEqual([null, 'Old Supplier', 'Seen']);
    expect(db.rpc).toHaveBeenCalledWith('get_field_vendor_names', { p_vendor_ids: ['v1'] });
  });

  it('a login that may not read the lines gets none back: that is no plan, not an empty one (Sol r2 MED 12)', async () => {
    db.rows = [];
    await expect(loadClosedRecipe('j1')).rejects.toThrow(/No plan could be read/);
  });

  it('never calls a supplied line plain CRX stock when the name cannot be read', async () => {
    db.rows = [row({ source_vendor_id: 'v1' })];
    db.rpc.mockResolvedValue({ data: null, error: { message: 'INSUFFICIENT_ROLE' } });
    expect((await loadClosedRecipe('j1'))[0].source_label).toBe('Supplier name not available');
  });
});
