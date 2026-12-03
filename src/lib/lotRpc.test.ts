/**
 * Lot Capture & Trace data-access tests. They cover the read that pairs the
 * displayed rows with their version, the RPC arguments, and error propagation.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockRpc, mockEq, mockOrder, mockSelect, mockFrom } = vi.hoisted(() => {
  const order = vi.fn();
  const eq = vi.fn(() => ({ order }));
  const select = vi.fn(() => ({ eq }));
  const from = vi.fn(() => ({ select }));
  return { mockRpc: vi.fn(), mockEq: eq, mockOrder: order, mockSelect: select, mockFrom: from };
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
  type SaveRecordLotsArgs,
} from './lotRpc';

beforeEach(() => vi.clearAllMocks());

describe('lotRpc shim — fetchRecordLots', () => {
  it('reads the lot IDs and receipt links with the displayed rows', async () => {
    const rows = [
      { id: 'lot-1', product_id: 'p1', lot_number: 'L1', source_receiving_record_id: 'receipt-1', quantity_from_lot: null, unit: null },
    ];
    mockOrder.mockResolvedValue({ data: rows, count: 1, error: null });

    const result = await fetchRecordLots('rec-1');

    expect(mockFrom).toHaveBeenCalledWith('application_record_lots');
    expect(mockSelect).toHaveBeenCalledWith(
      'id, product_id, lot_number, source_receiving_record_id, quantity_from_lot, unit',
      { count: 'exact' },
    );
    expect(mockEq).toHaveBeenCalledWith('application_record_id', 'rec-1');
    expect(mockOrder).toHaveBeenCalledWith('id');
    expect(result).toEqual({ rows, version: [['lot-1', 'receipt-1']] });
  });

  it('returns a valid empty version for a record with no lots', async () => {
    mockOrder.mockResolvedValue({ data: [], count: 0, error: null });
    expect(await fetchRecordLots('rec-1')).toEqual({ rows: [], version: [] });
  });

  it('refuses a partial read before the editor can submit it', async () => {
    mockOrder.mockResolvedValue({ data: [], count: 1, error: null });
    await expect(fetchRecordLots('rec-1')).rejects.toThrow('Could not load all lots');
  });

  it('throws when the read returns an error', async () => {
    mockOrder.mockResolvedValue({ data: null, error: new Error('rls denied') });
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
    p_expected_lots_version: [['lot-1', null]],
    p_lots: [{ product_id: 'p1', lot_number: 'L1' }],
    p_performed_by: 'user-1',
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
    mockRpc.mockResolvedValue({ data: rows, error: null });

    const result = await traceLot('L1');

    expect(mockRpc).toHaveBeenCalledWith('get_lot_application_trace', { p_lot_number: 'L1' });
    expect(result).toEqual(rows);
  });

  it('throws when the rpc returns an error', async () => {
    mockRpc.mockResolvedValue({ data: null, error: new Error('relation does not exist') });
    await expect(traceLot('L1')).rejects.toThrow('relation does not exist');
  });
});
