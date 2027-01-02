/**
 * Lot Capture & Trace data-access contract: query arguments, error propagation,
 * and the assertRpcResult guard.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { pagedRpcReply } from '../test-utils/inMemoryQuery';

const { mockRpc, mockFrom } = vi.hoisted(() => ({ mockRpc: vi.fn(), mockFrom: vi.fn() }));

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
  fetchRecordLotState,
  fetchRecentLots,
  saveRecordLots,
  traceLot,
  type SaveRecordLotsArgs,
} from './lotRpc';

beforeEach(() => vi.clearAllMocks());

describe('lotRpc shim — fetchRecordLotState', () => {
  it('calls the editor read with the record id and returns the record, its mark, its lots and its version', async () => {
    const state = { record_id: 'rec-1', record_number: 'AR-1', being_corrected: false, version: 'v1', product_data: [], lots: [] };
    mockRpc.mockResolvedValue({ data: state, error: null });

    expect(await fetchRecordLotState('rec-1')).toEqual(state);
    expect(mockRpc).toHaveBeenCalledWith('get_application_record_lot_state', { p_application_record_id: 'rec-1' });
  });

  it('throws when the read returns an error', async () => {
    mockRpc.mockResolvedValue({ data: null, error: new Error('rls denied') });
    await expect(fetchRecordLotState('rec-1')).rejects.toThrow('rls denied');
  });

  it('throws via assertRpcResult when the record comes back empty', async () => {
    mockRpc.mockResolvedValue({ data: null, error: null });
    await expect(fetchRecordLotState('rec-1')).rejects.toThrow(/get_application_record_lot_state returned no data/);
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
    p_expected_record_version: 'ver-1',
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

  it('sorts only on columns the search had before 2.5, so undoing that change cannot break it', async () => {
    const reply = pagedRpcReply({ data: [], error: null });
    mockRpc.mockReturnValue(reply);
    await traceLot('L1');
    const sorted = (reply.order as ReturnType<typeof vi.fn>).mock.calls.map(([column]) => column);
    expect(sorted.length).toBeGreaterThan(5);
    expect(sorted.filter((column) => ['lot_cleared', 'being_corrected'].includes(column))).toEqual([]);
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
