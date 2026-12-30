import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const saveReasons = vi.hoisted(() => vi.fn());
vi.mock('../lib/quotePriceScreens', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), trySaveOrderLineReasons: saveReasons }));

const quotes = { byProduct: new Map<string, QuotePriceAnswer>() };

import type { QuotePriceAnswer, QuotePriceForLine } from '../lib/quotePriceMismatch';
import { cantTell } from '../test-utils/priceMismatchSample';
import { usePriceMismatchPrompt, type PricedLine } from './usePriceMismatchPrompt';

const Q = (cents: number): QuotePriceForLine => ({ quote_id: 'q1', quote_number: 'Q-1042', quote_item_id: 'qi', price_cents: cents, unit_size: 'gal', comparable: true, not_comparable_reason: null });
const quoteFor = (l: { productId: string }) => quotes.byProduct.get(l.productId);
const clet: PricedLine = { key: 'k1', productId: 'p1', productName: 'Clethodim 2EC', unitSize: 'gal', quantity: 50, chargedCents: 725 };
const glyp: PricedLine = { key: 'k2', productId: 'p2', productName: 'Glyphosate 5.5', unitSize: 'gal', quantity: 10, chargedCents: 410 };

beforeEach(() => {
  quotes.byProduct = new Map<string, QuotePriceAnswer>([['p1', Q(850)], ['p2', Q(410)]]);
});

describe('usePriceMismatchPrompt', () => {
  it('no mismatch: Save runs at once and no prompt opens', () => {
    const save = vi.fn();
    const { result } = renderHook(() => usePriceMismatchPrompt([glyp], quoteFor, 'c1'));
    act(() => result.current.beforeSave(save));
    expect(save).toHaveBeenCalledTimes(1);
    expect(result.current.dialogProps.open).toBe(false);
    expect(result.current.takeReasons()).toEqual([]);
  });

  it('a mismatch opens the prompt first; its Save closes it, keeps the reasons and runs the save', () => {
    const save = vi.fn();
    const { result } = renderHook(() => usePriceMismatchPrompt([clet, glyp], quoteFor, 'c1'));
    expect(result.current.mismatches.map((m) => m.key)).toEqual(['k1']);
    act(() => result.current.beforeSave(save));
    expect(save).not.toHaveBeenCalled();
    expect(result.current.dialogProps.open).toBe(true);
    expect(result.current.dialogProps.lines).toEqual([{ key: 'k1', productName: 'Clethodim 2EC', chargedCents: 725, quotedCents: 850, quoteNumber: 'Q-1042', unit: 'gal' }]);
    act(() => result.current.dialogProps.onReasonChange('k1', 'Matched co-op price'));
    expect(result.current.dialogProps.reasons).toEqual({ k1: 'Matched co-op price' });
    act(() => result.current.dialogProps.onSave());
    expect(result.current.dialogProps.open).toBe(false);
    expect(save).toHaveBeenCalledTimes(1);
    expect(result.current.takeReasons()).toEqual([{ line: clet, quotedCents: 850, reason: 'Matched co-op price' }]);
    expect(result.current.takeReasons()).toEqual([]);
  });

  it('typed reasons survive a save that fails, for the same lines; a success, or a new price, starts blank', () => {
    let lines = [clet];
    const { result, rerender } = renderHook(() => usePriceMismatchPrompt(lines, quoteFor, 'c1'));
    act(() => result.current.beforeSave(vi.fn()));
    act(() => result.current.dialogProps.onReasonChange('k1', 'Matched co-op price'));
    act(() => result.current.dialogProps.onSave());
    // The save was refused: the page never takes the reasons. Saving again shows the same text.
    act(() => result.current.beforeSave(vi.fn()));
    expect(result.current.dialogProps.reasons).toEqual({ k1: 'Matched co-op price' });
    lines = [{ ...clet, chargedCents: 700 }];
    rerender();
    expect(result.current.dialogProps.reasons).toEqual({ k1: '' });
    lines = [clet];
    rerender();
    act(() => result.current.dialogProps.onSave());
    act(() => { result.current.takeReasons(); });
    act(() => result.current.beforeSave(vi.fn()));
    expect(result.current.dialogProps.reasons).toEqual({ k1: '' });
  });

  it('reasons are kept per form: an earlier form gets its own, a form never pressed here gets none and clears nothing', () => {
    let lines = [clet];
    const { result, rerender } = renderHook(() => usePriceMismatchPrompt(lines, quoteFor, 'c1'));
    act(() => result.current.beforeSave(vi.fn(), 'first form'));
    act(() => result.current.dialogProps.onReasonChange('k1', 'First deal'));
    act(() => result.current.dialogProps.onSave());
    lines = [{ ...clet, chargedCents: 700 }];
    rerender();
    act(() => result.current.beforeSave(vi.fn(), 'edited form'));
    act(() => result.current.dialogProps.onReasonChange('k1', 'Second deal'));
    act(() => result.current.dialogProps.onSave());
    act(() => { expect(result.current.takeReasons('other tab')).toEqual([]); });
    expect(result.current.dialogProps.reasons).toEqual({ k1: 'Second deal' });
    let first: unknown;
    act(() => { first = result.current.takeReasons('first form'); });
    expect(first).toEqual([{ line: clet, quotedCents: 850, reason: 'First deal' }]);
    act(() => { expect(result.current.takeReasons('edited form')).toEqual([{ line: lines[0], quotedCents: 850, reason: 'Second deal' }]); });
  });

  it('a reason typed for one product never shows for another product, or unit, on the same line at the same prices', () => {
    quotes.byProduct.set('p3', Q(850));
    let lines = [clet];
    const { result, rerender } = renderHook(() => usePriceMismatchPrompt(lines, quoteFor, 'c1'));
    act(() => result.current.beforeSave(vi.fn()));
    act(() => result.current.dialogProps.onReasonChange('k1', 'Matched co-op price'));
    lines = [{ ...clet, productId: 'p3', productName: 'Atrazine 4L' }];
    rerender();
    expect(result.current.dialogProps.reasons).toEqual({ k1: '' });
    lines = [{ ...clet, unitSize: 'oz' }];
    rerender();
    expect(result.current.dialogProps.reasons).toEqual({ k1: '' });
  });

  it('each reason is sent with its quantity, its price and the quoted price the prompt showed, even if the quote has moved since', async () => {
    saveReasons.mockResolvedValue(true);
    const { result, rerender } = renderHook(() => usePriceMismatchPrompt([clet], quoteFor, 'c1'));
    act(() => result.current.beforeSave(vi.fn()));
    act(() => result.current.dialogProps.onReasonChange('k1', 'Matched co-op price'));
    act(() => result.current.dialogProps.onSave());
    quotes.byProduct.set('p1', Q(900));
    rerender();
    await act(async () => { await result.current.sendReasons('o1', 'u1', ['old'], '', 7); });
    expect(saveReasons).toHaveBeenCalledWith('o1', [{ lineId: undefined, productId: 'p1', unitSize: 'gal', quantity: 50, chargedCents: 725, quotedCents: 850, reason: 'Matched co-op price' }], 'u1', ['old'], 7);
  });

  it('another customer or order: an open prompt closes and the typed text goes', () => {
    let sale = 'c1';
    const { result, rerender } = renderHook(() => usePriceMismatchPrompt([clet], quoteFor, sale));
    act(() => result.current.beforeSave(vi.fn()));
    act(() => result.current.dialogProps.onReasonChange('k1', 'Matched co-op price'));
    sale = 'c2';
    rerender();
    expect(result.current.dialogProps.open).toBe(false);
    expect(result.current.dialogProps.reasons).toEqual({ k1: '' });
  });

  it('a line changed under the open prompt (a late Use answer): the prompt closes, so the older price is never saved as if it were the new one', () => {
    const save = vi.fn();
    let lines = [clet, glyp];
    const { result, rerender } = renderHook(() => usePriceMismatchPrompt(lines, quoteFor, 'c1'));
    act(() => result.current.beforeSave(save));
    // The same lines drawn again keep it open.
    lines = [{ ...clet }, { ...glyp }];
    rerender();
    expect(result.current.dialogProps.open).toBe(true);
    lines = [{ ...clet, chargedCents: 850 }, glyp];
    rerender();
    expect(result.current.dialogProps.open).toBe(false);
    expect(save).not.toHaveBeenCalled();
    // The next Save is the page's own, with the price it now shows; typing the old price back does not reopen the prompt.
    lines = [clet, glyp];
    rerender();
    expect(result.current.dialogProps.open).toBe(false);
  });

  it('Back closes without saving', () => {
    const save = vi.fn();
    const { result } = renderHook(() => usePriceMismatchPrompt([clet], quoteFor, 'c1'));
    act(() => result.current.beforeSave(save));
    act(() => result.current.dialogProps.onBack());
    expect(save).not.toHaveBeenCalled();
    expect(result.current.dialogProps.open).toBe(false);
  });

  it('off (Office, booking draw), still loading or an unreadable price: never asks', () => {
    const save = vi.fn();
    const off = renderHook(() => usePriceMismatchPrompt([clet], () => undefined, 'c1'));
    act(() => off.result.current.beforeSave(save));
    quotes.byProduct = new Map();
    const loading = renderHook(() => usePriceMismatchPrompt([clet], quoteFor, 'c1'));
    act(() => loading.result.current.beforeSave(save));
    quotes.byProduct = new Map([['p1', Q(850)]]);
    const unreadable = renderHook(() => usePriceMismatchPrompt([{ ...clet, chargedCents: null }], quoteFor, 'c1'));
    act(() => unreadable.result.current.beforeSave(save));
    expect(save).toHaveBeenCalledTimes(3);
  });

  it('asks nothing about a line whose quoted price is not known, and still asks about a normal one beside it', () => {
    quotes.byProduct.set('p2', cantTell());
    const only = renderHook(() => usePriceMismatchPrompt([glyp], quoteFor, 'c1'));
    const save = vi.fn();
    act(() => only.result.current.beforeSave(save));
    expect(save).toHaveBeenCalledTimes(1);
    const both = renderHook(() => usePriceMismatchPrompt([clet, glyp], quoteFor, 'c1'));
    expect(both.result.current.mismatches.map((m) => m.key)).toEqual(['k1']);
  });
});
