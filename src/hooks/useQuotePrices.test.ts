// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ fetchQuotePriceForLine: vi.fn(), quoteCheckedOrderItemIds: vi.fn(), captureException: vi.fn() }));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: mocks.captureException } }));
vi.mock('../lib/quotePriceScreens', () => ({ fetchQuotePriceForLine: mocks.fetchQuotePriceForLine, quoteCheckedOrderItemIds: mocks.quoteCheckedOrderItemIds }));

import { useInvoiceQuotePrices, useQuotePrices } from './useQuotePrices';

const QUOTE = { quote_id: 'q1', quote_number: 'Q-1042', quote_item_id: 'qi1', price_cents: 850, unit_size: 'gal', comparable: true };
const a = { productId: 'p1', unitSize: 'gal' };
const b = { productId: 'p2', unitSize: 'gal', quoteItemId: 'qi7' };

async function settle() {
  await act(async () => { await vi.advanceTimersByTimeAsync(400); });
}

describe('useQuotePrices', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.fetchQuotePriceForLine.mockReset();
    mocks.captureException.mockReset();
    mocks.fetchQuotePriceForLine.mockResolvedValue(QUOTE);
  });
  afterEach(() => vi.useRealTimers());

  it('looks up each distinct product, unit and quote line once, and caches it for the page', async () => {
    const { result, rerender } = renderHook(({ lines }) => useQuotePrices('c1', lines, true).quoteFor, { initialProps: { lines: [a, b, { ...a }] } });
    expect(result.current(a)).toBeUndefined();
    await settle();
    expect(mocks.fetchQuotePriceForLine).toHaveBeenCalledTimes(2);
    expect(mocks.fetchQuotePriceForLine).toHaveBeenCalledWith('c1', { productId: 'p2', unitSize: 'gal', quoteItemId: 'qi7' });
    expect(result.current(a)).toEqual(QUOTE);
    rerender({ lines: [a] });
    rerender({ lines: [a, b] });
    await settle();
    expect(mocks.fetchQuotePriceForLine).toHaveBeenCalledTimes(2);
  });

  it('runs again for a new customer and never shows the old customer\'s answer', async () => {
    const { result, rerender } = renderHook(({ c }) => useQuotePrices(c, [a], true).quoteFor, { initialProps: { c: 'c1' } });
    await settle();
    expect(result.current(a)).toEqual(QUOTE);
    rerender({ c: 'c2' });
    expect(result.current(a)).toBeUndefined();
    await settle();
    expect(mocks.fetchQuotePriceForLine).toHaveBeenLastCalledWith('c2', { productId: 'p1', unitSize: 'gal', quoteItemId: null });
  });

  it('customer A -> B -> A inside the pause: A\'s first answers are never drawn again, and a late one never lands', async () => {
    let lateA!: (q: unknown) => void;
    mocks.fetchQuotePriceForLine.mockImplementationOnce(() => new Promise((r) => { lateA = r; }));
    const { result, rerender } = renderHook(({ c }) => useQuotePrices(c, [a], true).quoteFor, { initialProps: { c: 'c1' } });
    await settle();
    rerender({ c: 'c2' });
    rerender({ c: 'c1' });
    await act(async () => { lateA({ ...QUOTE, price_cents: 1200 }); });
    expect(result.current(a)).toBeUndefined();
    await settle();
    expect(result.current(a)).toEqual(QUOTE);
    rerender({ c: 'c2' });
    rerender({ c: 'c1' });
    expect(result.current(a)).toBeUndefined();
  });

  it('makes no call at all when off (Office, booking draw) or without a customer or product', async () => {
    renderHook(() => useQuotePrices('c1', [a], false));
    renderHook(() => useQuotePrices('', [a], true));
    renderHook(() => useQuotePrices('c1', [{ productId: '', unitSize: null }], true));
    await settle();
    expect(mocks.fetchQuotePriceForLine).not.toHaveBeenCalled();
  });

  it('a failed lookup stays "no answer", is reported once, and is not retried on every render', async () => {
    mocks.fetchQuotePriceForLine.mockRejectedValue(new Error('network'));
    const { result, rerender } = renderHook(({ lines }) => useQuotePrices('c1', lines, true).quoteFor, { initialProps: { lines: [a] } });
    await settle();
    rerender({ lines: [{ ...a }] });
    await settle();
    expect(result.current(a)).toBeUndefined();
    expect(mocks.fetchQuotePriceForLine).toHaveBeenCalledTimes(1);
    expect(mocks.captureException).toHaveBeenCalledTimes(1);
  });
  it('a new edit session throws every answer away and asks again (R74: reopening never offers the old quote)', async () => {
    const LOWER = { ...QUOTE, price_cents: 1000 };
    const { result, rerender } = renderHook(({ s }) => useQuotePrices('c1', [a], true, s).quoteFor, { initialProps: { s: 1 } });
    await settle();
    expect(result.current(a)).toEqual(QUOTE);
    mocks.fetchQuotePriceForLine.mockResolvedValue(LOWER);
    rerender({ s: 2 });
    expect(result.current(a)).toBeUndefined();
    await settle();
    expect(mocks.fetchQuotePriceForLine).toHaveBeenCalledTimes(2);
    expect(result.current(a)).toEqual(LOWER);
  });

  it('a failed lookup is asked again at the next session and when the lines change', async () => {
    mocks.fetchQuotePriceForLine.mockRejectedValueOnce(new Error('network'));
    const { result, rerender } = renderHook(({ s, lines }) => useQuotePrices('c1', lines, true, s).quoteFor, { initialProps: { s: 1, lines: [a] } });
    await settle();
    expect(result.current(a)).toBeUndefined();
    rerender({ s: 2, lines: [a] });
    await settle();
    expect(mocks.fetchQuotePriceForLine).toHaveBeenCalledTimes(2);
    expect(result.current(a)).toEqual(QUOTE);
    mocks.fetchQuotePriceForLine.mockRejectedValueOnce(new Error('network'));
    rerender({ s: 2, lines: [a, b] });
    await settle();
    rerender({ s: 2, lines: [a, b, { productId: 'p3', unitSize: 'gal' }] });
    await settle();
    expect(mocks.fetchQuotePriceForLine.mock.calls.filter(([, l]) => l.productId === 'p2')).toHaveLength(2);
  });

  it('recheck asks now, returns the fresh answer and shows it; a failed recheck throws and is reported', async () => {
    const { result } = renderHook(() => useQuotePrices('c1', [a], true));
    await settle();
    mocks.fetchQuotePriceForLine.mockResolvedValue({ ...QUOTE, price_cents: 1000 });
    let fresh: unknown;
    await act(async () => { fresh = await result.current.recheck(a); });
    expect(fresh).toMatchObject({ price_cents: 1000 });
    expect(result.current.quoteFor(a)).toMatchObject({ price_cents: 1000 });
    mocks.fetchQuotePriceForLine.mockRejectedValue(new Error('network'));
    await act(async () => { await expect(result.current.recheck(a)).rejects.toThrow('network'); });
    expect(mocks.captureException).toHaveBeenCalledTimes(1);
  });
});

describe('useInvoiceQuotePrices', () => {
  const draw = { orderItemId: 'oi-draw', productId: 'p1', unitSize: 'gal', quoteItemId: 'qi-b' };
  const direct = { orderItemId: 'oi-direct', productId: 'p2', unitSize: 'gal', quoteItemId: null };
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.fetchQuotePriceForLine.mockReset();
    mocks.fetchQuotePriceForLine.mockResolvedValue(QUOTE);
    mocks.quoteCheckedOrderItemIds.mockReset();
    // oi-draw is a booking draw (or another customer's order): not checked.
    mocks.quoteCheckedOrderItemIds.mockResolvedValue(new Set(['oi-direct']));
    mocks.captureException.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it('never looks up or answers a line the order check leaves out (booking draw, split-bill payer); looks up the others', async () => {
    const { result } = renderHook(() => useInvoiceQuotePrices('c1', [draw, direct], true).quoteFor);
    await settle();
    await settle();
    expect(mocks.quoteCheckedOrderItemIds).toHaveBeenCalledWith(['oi-draw', 'oi-direct'], 'c1');
    expect(mocks.fetchQuotePriceForLine).toHaveBeenCalledTimes(1);
    expect(mocks.fetchQuotePriceForLine).toHaveBeenCalledWith('c1', { productId: 'p2', unitSize: 'gal', quoteItemId: null });
    expect(result.current(direct)).toEqual(QUOTE);
    expect(result.current(draw)).toBeUndefined();
    // Same product, unit and quote line as a checked line: still no answer for the line left out.
    expect(result.current({ ...direct, orderItemId: 'oi-draw' })).toBeUndefined();
  });

  it('a recheck for a line the order check left out asks nothing', async () => {
    const { result } = renderHook(() => useInvoiceQuotePrices('c1', [draw, direct], true));
    await settle();
    await settle();
    mocks.fetchQuotePriceForLine.mockClear();
    let fresh: unknown = 'unset';
    await act(async () => { fresh = await result.current.recheck(draw); });
    expect(fresh).toBeNull();
    expect(mocks.fetchQuotePriceForLine).not.toHaveBeenCalled();
  });

  it('looks nothing up when the order check fails, or when off', async () => {
    mocks.quoteCheckedOrderItemIds.mockRejectedValue(new Error('denied'));
    renderHook(() => useInvoiceQuotePrices('c1', [direct], true));
    renderHook(() => useInvoiceQuotePrices('c1', [direct], false));
    await settle();
    await settle();
    expect(mocks.fetchQuotePriceForLine).not.toHaveBeenCalled();
    expect(mocks.quoteCheckedOrderItemIds).toHaveBeenCalledTimes(1);
  });
});

describe('follow-ups (Sol r2 items 4, 6, 11)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.fetchQuotePriceForLine.mockReset();
    mocks.captureException.mockReset();
    mocks.quoteCheckedOrderItemIds.mockReset();
    mocks.fetchQuotePriceForLine.mockResolvedValue(QUOTE);
  });
  afterEach(() => vi.useRealTimers());

  it('item 4: two checks of one key that return out of order: the newest request\'s answer stays', async () => {
    const { result } = renderHook(() => useQuotePrices('c1', [a], true));
    await settle();
    const replies: ((q: unknown) => void)[] = [];
    mocks.fetchQuotePriceForLine.mockImplementation(() => new Promise((r) => { replies.push(r); }));
    let older!: Promise<unknown>;
    let newer!: Promise<unknown>;
    act(() => { older = result.current.recheck(a); newer = result.current.recheck(a); });
    await act(async () => { replies[1]({ ...QUOTE, price_cents: 900 }); await newer; });
    await act(async () => { replies[0]({ ...QUOTE, price_cents: 1000 }); await older; });
    expect(result.current.quoteFor(a)).toMatchObject({ price_cents: 900 });
  });

  it('item 6: lines back to a set checked before: no answer until its new check returns, none if it fails', async () => {
    const x = { orderItemId: 'oi-x', productId: 'p1', unitSize: 'gal', quoteItemId: null };
    const y = { orderItemId: 'oi-y', productId: 'p2', unitSize: 'gal', quoteItemId: null };
    mocks.quoteCheckedOrderItemIds.mockResolvedValueOnce(new Set(['oi-x']));
    const { result, rerender } = renderHook(({ lines }) => useInvoiceQuotePrices('c1', lines, true).quoteFor, { initialProps: { lines: [x] } });
    await settle();
    await settle();
    expect(result.current(x)).toEqual(QUOTE);
    mocks.quoteCheckedOrderItemIds.mockReturnValueOnce(new Promise(() => {}));
    rerender({ lines: [x, y] });
    mocks.quoteCheckedOrderItemIds.mockRejectedValueOnce(new Error('denied'));
    rerender({ lines: [x] });
    expect(result.current(x)).toBeUndefined();
    await settle();
    expect(result.current(x)).toBeUndefined();
  });

  it('item 11: a plain error object is logged by its message and code', async () => {
    mocks.fetchQuotePriceForLine.mockRejectedValue({ message: 'permission denied', code: '42501', details: null });
    renderHook(() => useQuotePrices('c1', [a], true));
    await settle();
    expect(mocks.captureException.mock.calls[0][0]).toEqual(new Error('permission denied (42501)'));
  });

  it('F1: Use pressed, then the invoice\'s set of lines changes before the answer: the answer is dropped (undefined)', async () => {
    const x = { orderItemId: 'oi-x', productId: 'p1', unitSize: 'gal', quoteItemId: null };
    const y = { orderItemId: 'oi-y', productId: 'p2', unitSize: 'gal', quoteItemId: null };
    mocks.quoteCheckedOrderItemIds.mockResolvedValueOnce(new Set(['oi-x', 'oi-y']));
    const { result, rerender } = renderHook(({ lines }) => useInvoiceQuotePrices('c1', lines, true), { initialProps: { lines: [x, y] } });
    await settle();
    await settle();
    expect(result.current.quoteFor(x)).toEqual(QUOTE);
    let answer!: (q: unknown) => void;
    mocks.fetchQuotePriceForLine.mockImplementationOnce(() => new Promise((r) => { answer = r; }));
    let fresh: Promise<unknown> = Promise.resolve();
    act(() => { fresh = result.current.recheck(x); });
    mocks.quoteCheckedOrderItemIds.mockReturnValueOnce(new Promise(() => {}));
    rerender({ lines: [x] });
    await act(async () => { answer(QUOTE); });
    await expect(fresh).resolves.toBeUndefined();
  });
});

