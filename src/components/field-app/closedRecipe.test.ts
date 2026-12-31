import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ rows: [] as object[], noList: false, job: null as object | null, jobError: null as object | null, rpc: vi.fn() }));
vi.mock('../../lib/db', () => {
  // Like the server: at most two rows an answer, with the count of them all.
  let first = 0;
  const query = {
    select: () => query, eq: () => query, order: () => query, range: (from: number) => { first = from; return query; },
    then: (done: (v: object) => void) => done(db.noList ? { data: null, error: null, count: null } : { data: db.rows.slice(first, first + 2), error: null, count: db.rows.length }),
  };
  const job = { select: () => job, eq: () => job, maybeSingle: async () => ({ data: db.job, error: db.jobError }) };
  return { supabase: { from: () => job }, supabaseUntyped: { from: () => query, rpc: db.rpc }, assertRpcResult: <T,>(data: T) => data };
});

import { loadClosedRecipe } from './mixerTabletApi';

const row = (patch: object) => ({
  id: 'l1', job_id: 'j1', product_id: 'p1', rate_per_acre: 1, rate_unit: 'gal/ac', unit: 'gal', warehouse: null, customer_supplied: false,
  saved_at: null, source_vendor_id: null, product: { product_name: 'Herbicide' }, source: null, ...patch,
});

describe('loadClosedRecipe', () => {
  beforeEach(() => { db.rpc.mockReset(); db.noList = false; });

  it('names an archived supplier this login cannot read in the vendor list (Sol r1 MED 11)', async () => {
    db.rows = [row({}), row({ id: 'l2', source_vendor_id: 'v1' }), row({ id: 'l3', source_vendor_id: 'v2', source: { name: 'Seen', is_customer_source: false } })];
    db.rpc.mockResolvedValue({ data: [{ id: 'v1', name: 'Old Supplier', archived: true }], error: null });
    expect((await loadClosedRecipe('j1')).map((l) => l.source_label)).toEqual([null, 'Old Supplier', 'Seen']);
    expect(db.rpc).toHaveBeenCalledWith('get_field_vendor_names', { p_vendor_ids: ['v1'] });
  });

  it('a login that may not read the lines gets none back: that is no plan, not an empty one (Sol r2 MED 12)', async () => {
    db.rows = []; db.job = null; db.jobError = null;
    await expect(loadClosedRecipe('j1')).rejects.toThrow(/No plan could be read/);
  });

  it('a job this login may read that has no lines is a plan with nothing on it (Sol r5 MED 6)', async () => {
    db.rows = []; db.job = { id: 'j1' }; db.jobError = null;
    await expect(loadClosedRecipe('j1')).resolves.toEqual([]);
  });

  it('an answer with no list at all is a failed read, never a plan with nothing on it (Sol MED 10)', async () => {
    db.noList = true; db.job = { id: 'j1' }; db.jobError = null;
    await expect(loadClosedRecipe('j1')).rejects.toMatchObject({ message: 'The read returned no list. Reload to try again.' });
  });

  it('no lines, and the job could not be read either: not an empty plan', async () => {
    db.rows = []; db.job = null; db.jobError = { message: 'timeout' };
    await expect(loadClosedRecipe('j1')).rejects.toMatchObject({ message: 'timeout' });
  });

  it('a supplier that cannot be named makes the plan unreadable: two such lines would look the same', async () => {
    db.rows = [row({ source_vendor_id: 'v1' }), row({ id: 'l2', source_vendor_id: 'v2' })];
    db.rpc.mockResolvedValue({ data: null, error: { message: 'timeout' } });
    await expect(loadClosedRecipe('j1')).rejects.toThrow(/could not be named/);
  });

  it('reads every line when the server cuts an answer short', async () => {
    db.rows = ['l1', 'l2', 'l3', 'l4', 'l5'].map((id) => row({ id }));
    expect((await loadClosedRecipe('j1')).map((l) => l.id)).toEqual(['l1', 'l2', 'l3', 'l4', 'l5']);
  });
});
