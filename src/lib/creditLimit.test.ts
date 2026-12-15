import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockCaptureException, mockLogNotificationFailure, mockNotifyCreditLimitExceeded, mockRpc } = vi.hoisted(() => ({
  mockCaptureException: vi.fn(),
  mockLogNotificationFailure: vi.fn(),
  mockNotifyCreditLimitExceeded: vi.fn(),
  mockRpc: vi.fn(),
}));

vi.mock('./sentry', () => ({
  Sentry: { captureException: mockCaptureException },
}));

vi.mock('./db', () => ({
  supabase: { rpc: mockRpc },
  assertRpcResult: (data: unknown, rpcName: string) => {
    if (data === null || data === undefined) {
      throw new Error(`${rpcName} returned no data`);
    }
    return data;
  },
}));

vi.mock('./notificationTriggers', () => ({
  notifyCreditLimitExceeded: mockNotifyCreditLimitExceeded,
  logNotificationFailure: mockLogNotificationFailure,
}));

import { warnIfOverCreditLimit, warnIfSavedDirectOrderOverCreditLimit } from './creditLimit';

describe('warnIfOverCreditLimit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockNotifyCreditLimitExceeded.mockResolvedValue(undefined);
  });

  it('warns and notifies when the credit limit is exceeded', async () => {
    mockRpc.mockResolvedValueOnce({
      data: {
        exceeded: true,
        farm_name: 'Sample Farm',
        outstanding_ar: 125000,
        credit_limit: 100000,
      },
      error: null,
    });
    const toast = vi.fn();

    await warnIfOverCreditLimit('customer-1', toast);

    expect(mockRpc).toHaveBeenCalledWith('check_customer_credit_limit', {
      p_customer_id: 'customer-1',
    });
    expect(toast).toHaveBeenCalledWith(
      'warning',
      'Credit limit warning: Sample Farm outstanding AR $125,000 exceeds limit $100,000'
    );
    expect(mockNotifyCreditLimitExceeded).toHaveBeenCalledWith(
      'Sample Farm',
      125000,
      100000,
      'customer-1'
    );
    expect(toast).toHaveBeenCalledTimes(1);
    expect(mockCaptureException).not.toHaveBeenCalled();
  });

  it('stays silent when the credit limit is not exceeded', async () => {
    mockRpc.mockResolvedValueOnce({
      data: {
        exceeded: false,
        farm_name: 'Sample Farm',
        outstanding_ar: 50000,
        credit_limit: 100000,
      },
      error: null,
    });
    const toast = vi.fn();

    await warnIfOverCreditLimit('customer-1', toast);

    expect(toast).not.toHaveBeenCalled();
    expect(mockNotifyCreditLimitExceeded).not.toHaveBeenCalled();
    expect(mockCaptureException).not.toHaveBeenCalled();
  });

  it('warns that it could not check when the RPC returns an error', async () => {
    const rpcError = { message: 'permission denied', code: '42501' };
    mockRpc.mockResolvedValueOnce({ data: null, error: rpcError });
    const toast = vi.fn();

    await expect(warnIfOverCreditLimit('customer-1', toast)).resolves.toBeUndefined();

    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith('warning', expect.stringContaining("Couldn't check"));
    expect(mockCaptureException).toHaveBeenCalledWith(rpcError, expect.anything());
    expect(mockNotifyCreditLimitExceeded).not.toHaveBeenCalled();
  });

  it('warns that it could not check when the RPC call rejects, without throwing', async () => {
    mockRpc.mockRejectedValueOnce(new Error('RPC unavailable'));
    const toast = vi.fn();

    await expect(warnIfOverCreditLimit('customer-1', toast)).resolves.toBeUndefined();

    expect(toast).toHaveBeenCalledWith('warning', expect.stringContaining("Couldn't check"));
    expect(mockCaptureException).toHaveBeenCalledTimes(1);
    expect(mockNotifyCreditLimitExceeded).not.toHaveBeenCalled();
  });

  it('returns immediately for an empty customer id', async () => {
    await expect(warnIfOverCreditLimit('', vi.fn())).resolves.toBeUndefined();

    expect(mockRpc).not.toHaveBeenCalled();
    expect(mockNotifyCreditLimitExceeded).not.toHaveBeenCalled();
  });
});

describe('warnIfSavedDirectOrderOverCreditLimit', () => {
  const roleRefusal = { message: 'Admin or Sales Rep role required', code: '42501' };
  const balance = (exceeded: boolean) => ({
    data: { exceeded, farm_name: 'Sample Farm', outstanding_ar: 125000, credit_limit: 100000 },
    error: null,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockLogNotificationFailure.mockResolvedValue(undefined);
  });

  it('logs nothing when the sender refuses an Office user and the customer is under the limit', async () => {
    mockRpc.mockResolvedValueOnce({ data: null, error: roleRefusal }).mockResolvedValueOnce(balance(false));
    const toast = vi.fn();

    await warnIfSavedDirectOrderOverCreditLimit('customer-1', 'key-1', false, toast);

    expect(mockRpc).toHaveBeenNthCalledWith(2, 'check_customer_credit_limit', { p_customer_id: 'customer-1' });
    expect(mockLogNotificationFailure).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });

  it('logs the refused send and warns when the customer is over the limit', async () => {
    mockRpc.mockResolvedValueOnce({ data: null, error: roleRefusal }).mockResolvedValueOnce(balance(true));
    const toast = vi.fn();

    await warnIfSavedDirectOrderOverCreditLimit('customer-1', 'key-1', false, toast);

    expect(mockLogNotificationFailure).toHaveBeenCalledWith('credit_limit_exceeded', roleRefusal, 'customer', 'customer-1');
    expect(toast).toHaveBeenCalledWith('warning', expect.stringContaining('Credit limit warning: Sample Farm'));
  });

  it('logs the failed send when the balance check also fails', async () => {
    mockRpc
      .mockResolvedValueOnce({ data: null, error: roleRefusal })
      .mockResolvedValueOnce({ data: null, error: { message: 'down', code: '500' } });
    const toast = vi.fn();

    await warnIfSavedDirectOrderOverCreditLimit('customer-1', 'key-1', false, toast);

    expect(mockLogNotificationFailure).toHaveBeenCalledWith('credit_limit_exceeded', roleRefusal, 'customer', 'customer-1');
    expect(toast).toHaveBeenCalledWith('warning', expect.stringContaining("Couldn't check"));
  });
});

 describe('redacted credit warnings', () => {
  it.each([false, true])('handles exceeded=%s without amounts or fabricated notifications', async (exceeded) => {
    vi.clearAllMocks();
    mockRpc.mockResolvedValue({ data: { exceeded, credit_limit: null, outstanding_ar: null, available_credit: null }, error: null });
    const toast = vi.fn();
    await warnIfOverCreditLimit('customer-1', toast);
    if (exceeded) expect(toast).toHaveBeenCalledWith('warning', 'Over credit limit, talk to an admin');
    else expect(toast).not.toHaveBeenCalled();
    expect(mockNotifyCreditLimitExceeded).not.toHaveBeenCalled();
  });
  it('redacts the saved-order fallback warning too', async () => {
    mockRpc.mockResolvedValue({ data: { exceeded: true, credit_limit: null, outstanding_ar: null }, error: null });
    const toast = vi.fn();
    await warnIfSavedDirectOrderOverCreditLimit('customer-1', 'key', true, toast);
    expect(toast).toHaveBeenCalledWith('warning', 'Over credit limit, talk to an admin');
  });
});
