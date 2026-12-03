import { beforeEach, describe, expect, it, vi } from 'vitest';

// The read is paged: rpc(...) returns a builder whose order/range chain resolves to the mocked reply.
const { reply, rpc, assertRpcResult } = vi.hoisted(() => {
  const reply = vi.fn();
  const rpc = vi.fn((..._args: unknown[]) => {
    const q: Record<string, unknown> = {
      order: () => q,
      range: () => q,
      then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
        Promise.resolve(reply()).then((x: { data: unknown }) => resolve({ ...x, count: Array.isArray(x.data) ? x.data.length : null }), reject),
    };
    return q;
  });
  return { reply, rpc, assertRpcResult: vi.fn(<T,>(value: T) => value) };
});

vi.mock('./db', () => ({
  supabase: { rpc },
  assertRpcResult,
}));

import {
  FIELDS_GEOJSON_CACHE_TTL_MS,
  getCachedFieldsGeojson,
  invalidateFieldsGeojsonCache,
  type FieldsGeojsonRow,
} from './fieldsGeojsonCache';

const fields = [{
  id: 'field-1',
  customer_id: 'customer-1',
  customer_name: 'North Farm',
  field_name: 'North 80',
  county: 'Clay',
  crop_type: 'Corn',
  total_acres: 80,
  is_active: true,
  centroid_geojson: '{"type":"Point","coordinates":[-89.4,40]}',
  boundary_geojson: '{"type":"Polygon","coordinates":[]}',
}];

describe('fieldsGeojsonCache', () => {
  beforeEach(() => {
    invalidateFieldsGeojsonCache();
    vi.clearAllMocks();
    reply.mockResolvedValue({ data: fields, error: null });
  });

  it('shares a successful full-geometry RPC response for five minutes', async () => {
    await expect(getCachedFieldsGeojson(1_000)).resolves.toEqual(fields);
    await expect(getCachedFieldsGeojson(1_000 + FIELDS_GEOJSON_CACHE_TTL_MS - 1)).resolves.toEqual(fields);

    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('get_fields_with_geojson', undefined, { count: 'exact' });
    expect(assertRpcResult).toHaveBeenCalledWith(fields, 'get_fields_with_geojson');
  });

  it('refreshes after the cache expires and does not cache a failed RPC', async () => {
    await getCachedFieldsGeojson(1_000);
    reply.mockResolvedValueOnce({ data: [{ ...fields[0], id: 'field-2' }], error: null });
    await expect(getCachedFieldsGeojson(1_000 + FIELDS_GEOJSON_CACHE_TTL_MS)).resolves.toEqual([{ ...fields[0], id: 'field-2' }]);

    invalidateFieldsGeojsonCache();
    reply.mockResolvedValueOnce({ data: null, error: new Error('RLS denied') });
    await expect(getCachedFieldsGeojson(1_000)).rejects.toThrow('RLS denied');
    await getCachedFieldsGeojson(1_001);

    expect(rpc).toHaveBeenCalledTimes(4);
  });

  it('a map read that started before invalidation neither caches nor returns its stale rows', async () => {
    let finishRead!: (value: { data: FieldsGeojsonRow[]; error: null }) => void;
    reply.mockReturnValueOnce(new Promise((resolve) => { finishRead = resolve; }));
    const oldRead = getCachedFieldsGeojson(1_000);
    invalidateFieldsGeojsonCache();
    const updated = [{ ...fields[0], id: 'field-2' }];
    reply.mockResolvedValueOnce({ data: updated, error: null });
    await expect(getCachedFieldsGeojson(1_001)).resolves.toEqual(updated);

    finishRead({ data: fields, error: null });
    await expect(oldRead).resolves.toEqual(updated);
    await expect(getCachedFieldsGeojson(1_002)).resolves.toEqual(updated);
  });
});
