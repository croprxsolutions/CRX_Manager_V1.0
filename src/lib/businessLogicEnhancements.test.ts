/**
 * businessLogicEnhancements.test.ts
 * Tests for the business logic enhancements (IMPL Tasks T1-T5, AUDIT A2.1-A2.8)
 *
 * These tests verify:
 * - New notification trigger functions
 * - RPC contract shapes for new/modified RPCs
 * - Credit limit check logic
 * - Delivery remainder age calculation
 * - Commission status type includes 'cancelled'
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// Use vi.hoisted so mock variables are available when vi.mock factory runs (hoisted above imports)
const { mockRpc, mockRpcThrowOnError, mockInsert, mockSelect, mockEq } = vi.hoisted(() => ({
  mockRpcThrowOnError: vi.fn().mockResolvedValue({ data: null, error: null }),
  mockRpc: vi.fn(),
  mockInsert: vi.fn().mockResolvedValue({ data: null, error: null }),
  mockSelect: vi.fn().mockReturnThis(),
  mockEq: vi.fn().mockReturnThis(),
}));

mockRpc.mockReturnValue({ throwOnError: mockRpcThrowOnError });

vi.mock('./db', () => ({
  supabase: {
    from: vi.fn().mockReturnValue({
      select: mockSelect,
      eq: mockEq,
      gt: vi.fn().mockResolvedValue({ data: [] }),
      gte: vi.fn().mockResolvedValue({ data: [] }),
      in: vi.fn().mockReturnThis(),
      lte: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: null }),
      insert: mockInsert,
    }),
    rpc: mockRpc,
  },
}));

vi.mock('./activityLogger', () => ({
  createNotification: vi.fn().mockResolvedValue(undefined),
  notifyAdmins: vi.fn().mockResolvedValue(undefined),
}));

import {
  notifyDamagedReceiving,
  notifyCreditLimitExceeded,
} from './notificationTriggers';
import { notifyAdmins } from './activityLogger';

const mockNotifyAdmins = vi.mocked(notifyAdmins);

beforeEach(() => {
  vi.clearAllMocks();
});

// ═══════════════════════════════════════════════════════════════
// AUDIT 3.2: Damaged receiving notification
// ═══════════════════════════════════════════════════════════════
describe('notifyDamagedReceiving', () => {
  it('calls RPC with correct params when damaged items exist', async () => {
    const items = [
      { productName: 'Atrazine', quantity: 5, condition: 'damaged' },
      { productName: 'Glyphosate', quantity: 2, condition: 'wrong_item' },
    ];
    await notifyDamagedReceiving('PO-001', items, 'po-uuid', ['receipt-b', 'receipt-a']);

    expect(mockRpc).toHaveBeenCalledWith('notify_damaged_receiving', {
      p_po_number: 'PO-001',
      p_items_summary: expect.stringContaining('Atrazine'),
      p_po_id: 'po-uuid',
      p_idempotency_key: expect.stringMatching(/^damaged-receiving:po-uuid:[0-9a-f]{64}$/),
    });
  });

  it('does nothing when no damaged items', async () => {
    await notifyDamagedReceiving('PO-001', [], 'po-uuid', ['receipt-a']);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('does nothing when damaged items have no receipt intent IDs', async () => {
    await notifyDamagedReceiving(
      'PO-001',
      [{ productName: 'Atrazine', quantity: 5, condition: 'damaged' }],
      'po-uuid',
      [],
    );
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('does not throw on error', async () => {
    mockRpcThrowOnError.mockRejectedValueOnce(new Error('fail'));
    await expect(
      notifyDamagedReceiving('PO-001', [{ productName: 'X', quantity: 1, condition: 'damaged' }], 'po-uuid', ['receipt-a'])
    ).resolves.toBeUndefined();
  });
});

// ═══════════════════════════════════════════════════════════════
// AUDIT 3.3: Credit limit notification
// ═══════════════════════════════════════════════════════════════
describe('notifyCreditLimitExceeded', () => {
  it('notifies admins when AR exceeds credit limit', async () => {
    await notifyCreditLimitExceeded('Big Farm', 75000, 50000, 'cust-uuid');

    expect(mockNotifyAdmins).toHaveBeenCalledWith(
      'Credit Limit Exceeded',
      expect.stringContaining('$75,000'),
      'credit_limit_exceeded',
      'customer',
      'cust-uuid'
    );
  });

  it('does NOT notify when AR is within limit', async () => {
    await notifyCreditLimitExceeded('Small Farm', 10000, 50000, 'cust-uuid');
    expect(mockNotifyAdmins).not.toHaveBeenCalled();
  });

  it('does NOT notify when AR equals limit exactly', async () => {
    await notifyCreditLimitExceeded('Farm', 50000, 50000, 'cust-uuid');
    expect(mockNotifyAdmins).not.toHaveBeenCalled();
  });

  it('does not throw on error', async () => {
    mockNotifyAdmins.mockRejectedValueOnce(new Error('fail'));
    await expect(
      notifyCreditLimitExceeded('Farm', 99999, 10000, 'id')
    ).resolves.toBeUndefined();
  });
});
