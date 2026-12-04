import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockRpc } = vi.hoisted(() => ({ mockRpc: vi.fn() }));

// vi.mock factories are hoisted — cannot reference variables declared outside.
// Use inline return values instead.

vi.mock('./db', () => ({
  assertRpcResult: (data: unknown) => {
    if (data == null) throw new Error('RPC returned no data');
    return data;
  },
  supabase: {
    from: vi.fn().mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      gt: vi.fn().mockResolvedValue({ data: [] }),
      gte: vi.fn().mockResolvedValue({ data: [] }),
      in: vi.fn().mockReturnThis(),
      lte: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: null }),
      insert: vi.fn().mockResolvedValue({ data: null, error: null }),
    }),
    rpc: mockRpc,
  },
}));

// Mock activityLogger since notificationTriggers imports it
vi.mock('./activityLogger', () => ({
  createNotification: vi.fn().mockResolvedValue(undefined),
  notifyAdmins: vi.fn().mockResolvedValue(undefined),
}));

// Import after mocks
import {
  logNotificationFailure,
  notifyLargeOrder,
  notifySavedDeliveryCompletion,
} from './notificationTriggers';
import { createNotification, notifyAdmins } from './activityLogger';

const mockCreateNotification = vi.mocked(createNotification);
const mockNotifyAdmins = vi.mocked(notifyAdmins);

beforeEach(() => {
  vi.clearAllMocks();
  mockRpc.mockReset();
  mockRpc.mockReturnValue({ throwOnError: vi.fn().mockResolvedValue({ error: null }) });
});

describe('notifySavedDeliveryCompletion', () => {
  const args = { p_delivery_id: 'delivery-id', p_completion_key: 'saved-key', p_idempotency_key: 'notice-key' };

  it.each([
    { error: { message: 'Failed to fetch' }, data: null },
    { error: null, data: { status: 'pending', failed: 1 } },
  ])('reuses the same notice key after a missing reply or partial send', async firstReply => {
    mockRpc.mockResolvedValueOnce(firstReply).mockResolvedValueOnce({ data: { status: 'sent' }, error: null });
    await notifySavedDeliveryCompletion('delivery-id', 'saved-key', 'notice-key');
    expect(mockRpc.mock.calls).toEqual([
      ['notify_saved_delivery_completion', args],
      ['notify_saved_delivery_completion', args],
    ]);
    expect(mockCreateNotification).not.toHaveBeenCalled();
    expect(mockNotifyAdmins).not.toHaveBeenCalled();
  });

  it('logs a disabled sender without retrying an unavailable route or rejecting the saved delivery', async () => {
    mockRpc.mockResolvedValueOnce({ data: null, error: { message: 'Delivery alerts are temporarily disabled' } });
    await expect(notifySavedDeliveryCompletion('delivery-id', 'saved-key', 'notice-key')).resolves.toBeUndefined();
    expect(mockRpc.mock.calls).toEqual([
      ['notify_saved_delivery_completion', args],
      ['log_failed_notification', expect.objectContaining({
        p_entity_id: 'delivery-id',
        p_error_message: 'Delivery alerts are temporarily disabled',
      })],
    ]);
    expect(mockCreateNotification).not.toHaveBeenCalled();
    expect(mockNotifyAdmins).not.toHaveBeenCalled();
  });
});

describe('logNotificationFailure', () => {
  const circular: Record<string, unknown> = {};
  circular.self = circular;

  it.each([
    [{ message: 'permission denied for table notifications', code: '42501', details: null }, '42501: permission denied for table notifications'],
    [{ message: 'Bad gateway' }, 'Bad gateway'],
    [new Error('Failed to fetch'), 'Failed to fetch'],
    ['plain text', 'plain text'],
    [{ code: 'PGRST301' }, '{"code":"PGRST301"}'],
    [null, 'null'],
    [{ message: 'Request failed', toString: null }, 'Request failed'],
    [Object.assign(Object.create(null), { self: null }), '{"self":null}'],
    [circular, 'Unreadable error'],
  ])('saves the readable reason for %o', async (error, saved) => {
    await logNotificationFailure('job_dispatched', error, 'job', 'job-1');
    expect(mockRpc).toHaveBeenCalledWith('log_failed_notification', expect.objectContaining({ p_error_message: saved }));
  });
});

describe('notifyLargeOrder', () => {
  it('notifies admins when total exceeds threshold', async () => {
    await notifyLargeOrder('ord-1', 'ORD-001', 'Big Farm', 75000);

    expect(mockNotifyAdmins).toHaveBeenCalledWith(
      'Large Order Created',
      expect.stringContaining('$75,000'),
      'large_order',
      'order',
      'ord-1'
    );
  });

  it('uses custom threshold when provided', async () => {
    await notifyLargeOrder('ord-1', 'ORD-001', 'Farm', 30000, 25000);
    expect(mockNotifyAdmins).toHaveBeenCalled();
  });

  it('does NOT notify when below threshold', async () => {
    await notifyLargeOrder('ord-1', 'ORD-001', 'Farm', 10000);
    expect(mockNotifyAdmins).not.toHaveBeenCalled();
  });

  it('notifies when exactly at threshold (uses strict less-than)', async () => {
    // Source: if (totalPrice < threshold) return;
    // 50000 < 50000 is false → does NOT return early → DOES notify
    await notifyLargeOrder('ord-1', 'ORD-001', 'Farm', 50000);
    expect(mockNotifyAdmins).toHaveBeenCalled();
  });

  it('does not throw on failure', async () => {
    mockNotifyAdmins.mockRejectedValueOnce(new Error('fail'));
    await expect(
      notifyLargeOrder('o', 'O-1', 'C', 99999)
    ).resolves.toBeUndefined();
  });
});
