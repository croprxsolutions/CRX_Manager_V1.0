/**
 * Lot Capture & Trace data-access contract: query arguments, error propagation,
 * and the assertRpcResult guard.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { pagedRpcReply } from '../test-utils/inMemoryQuery';
import type { LotApplicationTraceRow } from '../types';

const { mockRpc, mockEq, mockSelect, mockFrom } = vi.hoisted(() => {
  const eq = vi.fn();
  const select = vi.fn(() => ({ eq }));
  const from = vi.fn(() => ({ select }));
  return { mockRpc: vi.fn(), mockEq: eq, mockSelect: select, mockFrom: from };
});

// Mock ./db's supabase only; replicate the real (trivial) assertRpcResult so the
// shim's "throw when no data" guard is genuinely exercised rather than stubbed away.
vi.mock('./db', () => ({
  supabase: { rpc: mockRpc, from: mockFrom },
  assertRpcResult: <T>(data: unknown, rpcName: string): T => {
    if (data === null || data === undefined) {
      throw new Error(`${rpcName} returned no data — operation may have been denied`);
    }
    return data as T;
  },
}));

import {
  fetchRecordLots,
  fetchRecentLots,
  saveRecordLots,
  traceLot,
  countTracedApplications,
  type SaveRecordLotsArgs,
} from './lotRpc';

beforeEach(() => vi.clearAllMocks());

describe('lotRpc shim — fetchRecordLots', () => {
  it('builds the exact from/select/eq chain and returns the rows', async () => {
    const rows = [
      { id: 'lot-1', product_id: 'p1', lot_number: 'L1', source_receiving_record_id: null, quantity_from_lot: null, unit: null },
    ];
    mockEq.mockResolvedValue({ data: rows, error: null });

    const result = await fetchRecordLots('rec-1');

    expect(mockFrom).toHaveBeenCalledWith('application_record_lots');
    expect(mockSelect).toHaveBeenCalledWith(
      'id, product_id, lot_number, source_receiving_record_id, quantity_from_lot, unit'
    );
    expect(mockEq).toHaveBeenCalledWith('application_record_id', 'rec-1');
    expect(result).toEqual(rows);
  });

  it('returns [] when the read yields null data', async () => {
    mockEq.mockResolvedValue({ data: null, error: null });
    expect(await fetchRecordLots('rec-1')).toEqual([]);
  });

  it('throws when the read returns an error', async () => {
    mockEq.mockResolvedValue({ data: null, error: new Error('rls denied') });
    await expect(fetchRecordLots('rec-1')).rejects.toThrow('rls denied');
  });
});

describe('lotRpc shim — fetchRecentLots', () => {
  it('calls supabase.rpc with the exact name + arg and returns the rows', async () => {
    const rows = [
      { lot_number: 'L1', last_received_at: '2026-05-01', receiving_record_id: 'r1', source: 'receiving' },
    ];
    mockRpc.mockResolvedValue({ data: rows, error: null });

    const result = await fetchRecentLots('prod-1');

    expect(mockRpc).toHaveBeenCalledWith('get_recent_lots_for_product', { p_product_id: 'prod-1' });
    expect(result).toEqual(rows);
  });

  it('throws when the rpc returns an error', async () => {
    mockRpc.mockResolvedValue({ data: null, error: new Error('boom') });
    await expect(fetchRecentLots('prod-1')).rejects.toThrow('boom');
  });

  it('throws via assertRpcResult when data is null (denied / no data)', async () => {
    mockRpc.mockResolvedValue({ data: null, error: null });
    await expect(fetchRecentLots('prod-1')).rejects.toThrow(
      /get_recent_lots_for_product returned no data/
    );
  });
});

describe('lotRpc shim — saveRecordLots', () => {
  const args: SaveRecordLotsArgs = {
    p_application_record_id: 'rec-1',
    p_lots: [{ product_id: 'p1', lot_number: 'L1' }],
    p_performed_by: 'user-1',
    p_expected_lots: { 'lot-1': null },
    p_idempotency_key: 'idem-1',
  };

  it('calls supabase.rpc with the exact name + full args object and returns the result', async () => {
    mockRpc.mockResolvedValue({ data: { success: true, count: 1 }, error: null });

    const result = await saveRecordLots(args);

    expect(mockRpc).toHaveBeenCalledWith('set_application_record_lots', args);
    expect(result).toEqual({ success: true, count: 1 });
  });

  it('throws when the rpc returns an error', async () => {
    mockRpc.mockResolvedValue({ data: null, error: new Error('ACTOR_MISMATCH') });
    await expect(saveRecordLots(args)).rejects.toThrow('ACTOR_MISMATCH');
  });
});

describe('lotRpc shim — traceLot', () => {
  it('calls supabase.rpc with the exact name + arg and returns the rows', async () => {
    const rows = [{ application_record_id: 'r1', lot_number: 'L1' }];
    mockRpc.mockReturnValue(pagedRpcReply({ data: rows, error: null }));

    const result = await traceLot('L1');

    expect(mockRpc).toHaveBeenCalledWith('get_lot_application_trace', { p_lot_number: 'L1' }, { count: 'exact' });
    expect(result).toEqual(rows);
  });

  it('returns every row when a lot has more than one request can carry', async () => {
    const rows = Array.from({ length: 1205 }, (_, i) => ({ application_record_id: `r${i}`, lot_number: 'L1' }));
    mockRpc.mockImplementation(() => pagedRpcReply({ data: rows, error: null }));
    expect(await traceLot('L1')).toHaveLength(1205);
  });

  it('throws when the rpc returns an error', async () => {
    mockRpc.mockReturnValue(pagedRpcReply({ data: null, error: new Error('relation does not exist') }));
    await expect(traceLot('L1')).rejects.toThrow('relation does not exist');
  });
});

describe('countTracedApplications', () => {
  const row = (over: Partial<LotApplicationTraceRow>) => ({
    application_record_id: 'r1', product_id: 'p1', customer_id: 'c1', field_names: 'North 40', lot_cleared: false, ...over,
  }) as LotApplicationTraceRow;
  it.each<[string, number, Partial<LotApplicationTraceRow>[]]>([
    ['nothing found', 0, []],
    ['one record, two products', 1, [{}, { product_id: 'p2' }]],
    ['the same lot received twice on one record', 1, [{ source_receiving_record_id: 'a' }, { source_receiving_record_id: 'b' }]],
    ['moved to a field with another name', 2, [{}, { field_names: 'South 80', lot_cleared: true }]],
    ['moved between two fields with the same name', 2, [{}, { lot_cleared: true }]],
    ['moved twice among three fields with the same name', 3, [{}, { lot_cleared: true }, { lot_cleared: true }]],
    ['two products moved together', 2, [{}, { product_id: 'p2' }, { lot_cleared: true }, { product_id: 'p2', lot_cleared: true }]],
    ['two records', 2, [{}, { application_record_id: 'r2' }]],
  ])('%s: %i', (_name, count, rows) => expect(countTracedApplications(rows.map(row))).toBe(count));
});
