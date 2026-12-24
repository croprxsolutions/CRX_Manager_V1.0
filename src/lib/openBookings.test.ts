import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockCaptureException, mockEq, mockFrom, mockIn, mockIs, mockOrder, mockSelect } = vi.hoisted(() => {
  const mockOrder = vi.fn().mockResolvedValue({ data: [], error: null });
  const mockIs = vi.fn();
  const mockIn = vi.fn();
  const mockEq = vi.fn();
  const chain = { eq: mockEq, in: mockIn, is: mockIs, order: mockOrder };
  mockEq.mockReturnValue(chain);
  mockIn.mockReturnValue(chain);
  mockIs.mockReturnValue(chain);

  const mockSelect = vi.fn().mockReturnValue(chain);
  const mockFrom = vi.fn().mockReturnValue({ select: mockSelect });
  const mockCaptureException = vi.fn();
  return { mockCaptureException, mockEq, mockFrom, mockIn, mockIs, mockOrder, mockSelect };
});

vi.mock('./db', () => ({ supabase: { from: mockFrom } }));
vi.mock('./sentry', () => ({ Sentry: { captureException: mockCaptureException } }));

import { fetchOpenBookings } from './openBookings';

describe('fetchOpenBookings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockOrder.mockResolvedValue({ data: [], error: null });
  });

  it('returns sent and revised booking rows, each with its distinct product ids (T1.6)', async () => {
    mockOrder.mockResolvedValueOnce({ data: [
      { id: 'quote-1', quote_number: 'Q-1001', status: 'sent', quote_items: [{ product_id: 'p1' }, { product_id: 'p2' }, { product_id: 'p1' }] },
      { id: 'quote-2', quote_number: 'Q-1002', status: 'revised', quote_items: null },
      { id: 'quote-3', quote_number: 'Q-1003', status: 'sent' },
    ], error: null });

    await expect(fetchOpenBookings('customer-1')).resolves.toEqual([
      { id: 'quote-1', quote_number: 'Q-1001', status: 'sent', product_ids: ['p1', 'p2'] },
      { id: 'quote-2', quote_number: 'Q-1002', status: 'revised', product_ids: [] },
      { id: 'quote-3', quote_number: 'Q-1003', status: 'sent', product_ids: [] },
    ]);
    expect(mockSelect).toHaveBeenCalledWith('id, quote_number, status, quote_items(product_id)');
    expect(mockFrom).toHaveBeenCalledWith('quotes');
    expect(mockEq).toHaveBeenCalledWith('customer_id', 'customer-1');
    expect(mockIn).toHaveBeenCalledWith('status', ['sent', 'revised']);
    expect(mockIs).toHaveBeenCalledWith('deleted_at', null);
    expect(mockOrder).toHaveBeenCalledWith('quote_number');
  });

  it('returns an empty list and reports an error', async () => {
    const error = new Error('Unable to load quotes');
    mockOrder.mockResolvedValueOnce({ data: null, error });

    await expect(fetchOpenBookings('customer-1')).resolves.toEqual([]);
    expect(mockCaptureException).toHaveBeenCalledWith(error, expect.any(Object));
  });
});
