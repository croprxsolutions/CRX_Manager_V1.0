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

  it('returns sent and revised booking rows, each with its distinct products that still have something to draw (T1.6)', async () => {
    mockOrder.mockResolvedValueOnce({ data: [
      { id: 'quote-1', quote_number: 'Q-1001', status: 'sent', quote_items: [
        { product_id: 'p1', total_units_needed: 6 }, { product_id: 'p2', total_units_needed: 5 }, { product_id: 'p1', total_units_needed: 4 },
        { product_id: 'p3', total_units_needed: 0.3 }, { product_id: 'p4', total_units_needed: null }, { product_id: 'p5', total_units_needed: 8 },
      ],
      // p1: 6 of 10 left after the order draw, so still on; p3: 0.1 + 0.2 uses 0.3 up exactly; p5: used up by a job.
      quote_product_draws: [{ product_id: 'p1', quantity_drawn: 4 }, { product_id: 'p3', quantity_drawn: 0.1 }],
      job_product_draws: [{ product_id: 'p3', quantity_drawn: 0.2 }, { product_id: 'p5', quantity_drawn: 3 }, { product_id: 'p5', quantity_drawn: 5 }] },
      { id: 'quote-2', quote_number: 'Q-1002', status: 'revised', quote_items: null },
      { id: 'quote-3', quote_number: 'Q-1003', status: 'sent' },
    ], error: null });

    await expect(fetchOpenBookings('customer-1', true)).resolves.toEqual([
      { id: 'quote-1', quote_number: 'Q-1001', status: 'sent', product_ids: ['p1', 'p2'] },
      { id: 'quote-2', quote_number: 'Q-1002', status: 'revised', product_ids: [] },
      { id: 'quote-3', quote_number: 'Q-1003', status: 'sent', product_ids: [] },
    ]);
    expect(mockSelect).toHaveBeenCalledWith('id, quote_number, status, quote_items(product_id, total_units_needed), quote_product_draws(product_id, quantity_drawn), job_product_draws(product_id, quantity_drawn)');
    expect(mockFrom).toHaveBeenCalledWith('quotes');
    expect(mockEq).toHaveBeenCalledWith('customer_id', 'customer-1');
    expect(mockIn).toHaveBeenCalledWith('status', ['sent', 'revised']);
    expect(mockIs).toHaveBeenCalledWith('deleted_at', null);
    expect(mockOrder).toHaveBeenCalledWith('quote_number');
  });

  it('a failed read of the lines and draws still finds the bookings, with no product tagged (Sol r1 MED 5)', async () => {
    const error = new Error('canceling statement due to statement timeout');
    mockOrder.mockResolvedValueOnce({ data: null, error });
    mockOrder.mockResolvedValueOnce({ data: [{ id: 'quote-1', quote_number: 'Q-1001', status: 'sent' }], error: null });
    await expect(fetchOpenBookings('customer-1', true)).resolves.toEqual([{ id: 'quote-1', quote_number: 'Q-1001', status: 'sent', product_ids: [] }]);
    expect(mockSelect).toHaveBeenLastCalledWith('id, quote_number, status');
    expect(mockCaptureException).toHaveBeenCalledWith(error, expect.any(Object));
  });

  it('without the products (Quick Delivery) it reads the bookings alone, once (Sol, last round MED 10)', async () => {
    mockOrder.mockResolvedValueOnce({ data: [{ id: 'quote-1', quote_number: 'Q-1001', status: 'sent' }], error: null });
    await expect(fetchOpenBookings('customer-1')).resolves.toEqual([{ id: 'quote-1', quote_number: 'Q-1001', status: 'sent', product_ids: [] }]);
    expect(mockSelect.mock.calls).toEqual([['id, quote_number, status']]);
  });

  it('returns an empty list and reports an error', async () => {
    const error = new Error('Unable to load quotes');
    mockOrder.mockResolvedValue({ data: null, error });

    await expect(fetchOpenBookings('customer-1', true)).resolves.toEqual([]);
    expect(mockCaptureException).toHaveBeenCalledWith(error, expect.any(Object));
  });
});
