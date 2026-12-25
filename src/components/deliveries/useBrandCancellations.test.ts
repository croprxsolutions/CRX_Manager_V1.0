// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeliveryBrandLine } from '../../lib/deliveryBrands';
import { CHECK_TIMEOUT_MS } from '../../lib/epaRegistrationStatus';
import { useBrandCancellations } from './useBrandCancellations';

const { mockFrom, mockRpc } = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
}));

vi.mock('../../lib/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/db')>();
  return { ...actual, supabase: { from: mockFrom }, supabaseUntyped: { rpc: mockRpc } };
});
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));

const EPA_NUMBER = '123-45';
const PRODUCT = { id: 'product-a', epa_registration: EPA_NUMBER };
const CANCELLED_ON = '2025-03-01';
type ProductRead = { data: (typeof PRODUCT)[] | null; error: Error | null };
const readProducts = vi.fn<(column: string, ids: string[]) => Promise<ProductRead>>();
const readError = { data: null, error: new Error('Read failed') };

function line(productId: string): DeliveryBrandLine {
  return {
    delivery_item_id: `line-${productId}`,
    product_id: productId,
    product_name: null,
    quantity: 1,
    quantity_delivered: null,
    unit_size: null,
    brand_list: [],
    picks: [],
  };
}

function renderCheck(lines = [line(PRODUCT.id)]) {
  return renderHook(
    (props) => useBrandCancellations(props.lines, {}, 'delivery-1', props.refresh),
    { initialProps: { lines, refresh: 'first' } },
  );
}

function cancelledReply(date: string | null) {
  return {
    data: [{ epa_registration: EPA_NUMBER, registration_status: 'cancelled', cancelled_on: date }],
    error: null,
  };
}

beforeEach(() => {
  mockFrom.mockReset();
  mockFrom.mockReturnValue({ select: (columns: string) => { expect(columns).toBe('id, epa_registration'); return { in: readProducts }; } });
  readProducts.mockReset();
  readProducts.mockImplementation(async (_column, ids) => ({
    data: ids.includes(PRODUCT.id) ? [PRODUCT] : [],
    error: null,
  }));
  mockRpc.mockReset();
  mockRpc.mockResolvedValue({ data: [], error: null });
});

afterEach(() => vi.useRealTimers());

describe('useBrandCancellations product EPA lookup', () => {
  it('reports an incomplete check when even one requested product is missing from the read', async () => {
    const { result } = renderCheck([line(PRODUCT.id), line('product-missing')]);

    await waitFor(() => expect(result.current.check).toBe('incomplete'));
    expect(mockFrom).toHaveBeenCalledWith('products');
    expect(readProducts).toHaveBeenCalledWith('id', [PRODUCT.id, 'product-missing']);
    expect(result.current.productNumbers.has('product-missing')).toBe(false);
    expect(result.current.cancelled.size).toBe(0);
  });

  it('keeps the earlier numbers when a refresh fails and reports an incomplete check', async () => {
    const lines = [line(PRODUCT.id)];
    const { result, rerender } = renderCheck(lines);
    await waitFor(() => expect(result.current.check).toBe('complete'));
    expect(result.current.productNumbers.get(PRODUCT.id)).toBe(EPA_NUMBER);

    readProducts.mockResolvedValueOnce(readError);
    rerender({ lines, refresh: 'retry' });
    expect(result.current.check).toBe('checking');
    expect(result.current.productNumbers.get(PRODUCT.id)).toBe(EPA_NUMBER);

    await waitFor(() => expect(result.current.check).toBe('incomplete'));
    expect(result.current.productNumbers.get(PRODUCT.id)).toBe(EPA_NUMBER);
  });

  it('reports an incomplete check at the deadline and completes when the slow read answers', async () => {
    vi.useFakeTimers();
    readProducts.mockImplementationOnce(() => new Promise((resolve) => {
      setTimeout(() => resolve({ data: [PRODUCT], error: null }), CHECK_TIMEOUT_MS + 1);
    }));
    const { result } = renderCheck();

    await act(async () => { await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS - 1); });
    expect(result.current.check).toBe('checking');

    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(result.current.check).toBe('incomplete');

    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(result.current.check).toBe('complete');
    expect(result.current.productNumbers.get(PRODUCT.id)).toBe(EPA_NUMBER);
  });

  it('clears the old product numbers while checking the changed product list', async () => {
    const { result, rerender } = renderCheck();
    await waitFor(() => expect(result.current.productNumbers.get(PRODUCT.id)).toBe(EPA_NUMBER));

    const replacement = { id: 'product-b', epa_registration: '456-78' };
    readProducts.mockResolvedValueOnce({ data: [replacement], error: null });
    rerender({ lines: [line(replacement.id)], refresh: 'first' });
    expect(result.current.check).toBe('checking');
    expect(result.current.productNumbers.size).toBe(0);

    await waitFor(() => expect(result.current.check).toBe('complete'));
    expect(readProducts).toHaveBeenLastCalledWith('id', [replacement.id]);
    expect(result.current.productNumbers).toEqual(new Map([[replacement.id, '456-78']]));
  });
});

describe('useBrandCancellations sticky warnings', () => {
  it('keeps a known cancellation through a failed refresh and clears it on remount', async () => {
    const lines = [line(PRODUCT.id)];
    mockRpc.mockResolvedValue(cancelledReply(CANCELLED_ON));
    const { result, rerender, unmount } = renderCheck(lines);
    await waitFor(() => expect(result.current.cancelled.get(EPA_NUMBER)).toBe(CANCELLED_ON));
    expect(mockRpc).toHaveBeenCalledWith('get_epa_registrations', { p_numbers: [EPA_NUMBER] });

    mockRpc.mockResolvedValue(readError);
    rerender({ lines, refresh: 'retry' });
    await waitFor(() => expect(result.current.check).toBe('incomplete'));
    expect(result.current.cancelled.get(EPA_NUMBER)).toBe(CANCELLED_ON);

    unmount();
    const reloaded = renderCheck(lines);
    await waitFor(() => expect(reloaded.result.current.check).toBe('incomplete'));
    expect(reloaded.result.current.cancelled.has(EPA_NUMBER)).toBe(false);
  });

  it('replaces the missing date when a later check returns the cancellation date', async () => {
    const lines = [line(PRODUCT.id)];
    mockRpc.mockResolvedValue(cancelledReply(null));
    const { result, rerender } = renderCheck(lines);
    await waitFor(() => expect(result.current.cancelled.get(EPA_NUMBER)).toBeNull());

    mockRpc.mockResolvedValue(cancelledReply(CANCELLED_ON));
    rerender({ lines, refresh: 'with-date' });
    await waitFor(() => expect(result.current.cancelled.get(EPA_NUMBER)).toBe(CANCELLED_ON));
  });
});
