/**
 * useOrderDepositSummary.test.ts — T1.3: the order page's read of an order's payments. Fake data only.
 */
import { useLayoutEffect } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { OrderDepositSummary } from '../types';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../lib/db', async () => ({ ...(await vi.importActual<typeof import('../lib/db')>('../lib/db')), supabase: { rpc } }));

import { useOrderDepositSummary } from './useOrderDepositSummary';

const summaryOf = (order_id: string, held_cents = 0): OrderDepositSummary => ({
  order_id, order_number: `ORD-${order_id}`, order_total_cents: 100000, order_state: 'open', order_open: true,
  held_cents, paid_other_cents: 0, balance_cents: 100000 - held_cents, free_prepay_cents: 0, entries: [],
});
const ok = (s: OrderDepositSummary) => Promise.resolve({ data: s, error: null });
const down = () => Promise.resolve({ data: null, error: { message: 'TypeError: Failed to fetch', code: '' } });
const mount = (orderId = 'A') => renderHook(({ id, tick }) => useOrderDepositSummary(id, true, tick), { initialProps: { id: orderId, tick: 0 } });

beforeEach(() => { rpc.mockReset(); });

describe('useOrderDepositSummary', () => {
  it('holds a save that got no answer for this visit to the order: on screen while it lasts, dropped on another order and on the way back', async () => {
    rpc.mockImplementation((_name: string, args: { p_order_id: string }) => ok(summaryOf(args.p_order_id)));
    const { result, rerender } = mount('A');
    await waitFor(() => expect(result.current.summary?.order_id).toBe('A'));
    const save = { what: 'move of $300.00', noun: 'move' as const, sentAt: 0, failure: 'no answer', send: vi.fn(), fail: vi.fn(), forget: vi.fn() };
    act(() => result.current.slot.hold(save));
    expect(result.current.slot.pending).toBe(save);
    // Re-reads of the same visit keep it (the panel can be gone and back meanwhile: it lives here, with the page).
    rerender({ id: 'A', tick: 1 });
    await waitFor(() => expect(result.current.fresh).toBe(true));
    expect(result.current.slot.pending).toBe(save);
    rerender({ id: 'B', tick: 1 });
    expect(result.current.slot.pending).toBeNull();
    rerender({ id: 'A', tick: 1 });
    expect(result.current.slot.pending).toBeNull();
    await waitFor(() => expect(result.current.summary?.order_id).toBe('A'));
    expect(result.current.slot.pending).toBeNull();
  });

  it('a refresh that fails keeps the figures but marks them stale, until a read succeeds', async () => {
    rpc.mockImplementationOnce(() => ok(summaryOf('A', 500))).mockImplementationOnce(down).mockImplementationOnce(() => ok(summaryOf('A', 700)));
    const { result, rerender } = mount();
    await waitFor(() => expect(result.current.summary?.held_cents).toBe(500));
    expect(result.current.stale).toBe(false);
    rerender({ id: 'A', tick: 1 });
    await waitFor(() => expect(result.current.stale).toBe(true));
    expect(result.current.load).toBe('ready');
    expect(result.current.summary?.held_cents).toBe(500);
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.summary?.held_cents).toBe(700));
    expect(result.current.stale).toBe(false);
  });

  it("a save's answer for order A never installs on order B, and never drops B's read", async () => {
    let answerB!: (v: unknown) => void;
    rpc.mockImplementationOnce(() => ok(summaryOf('A')))
      .mockImplementationOnce(() => new Promise((resolve) => { answerB = resolve; }));
    const { result, rerender } = mount('A');
    await waitFor(() => expect(result.current.summary?.order_id).toBe('A'));
    const fromA = result.current;
    rerender({ id: 'B', tick: 0 });
    expect(result.current.load).toBe('loading');

    // Order A's late success and late refusal arrive while B is still loading.
    act(() => fromA.setSummary(summaryOf('A', 900)));
    act(() => fromA.reload());
    expect(result.current.summary).toBeNull();
    expect(rpc).toHaveBeenCalledTimes(2);

    await act(async () => { answerB({ data: summaryOf('B', 300), error: null }); });
    await waitFor(() => expect(result.current.summary?.order_id).toBe('B'));
    expect(result.current.summary?.held_cents).toBe(300);
  });

  it('the ticket of the order just left is void as soon as the next order is on screen, before any later effect', async () => {
    rpc.mockImplementation((_name: string, args: { p_order_id: string }) => ok(summaryOf(args.p_order_id)));
    let onA: (() => boolean) | null = null;
    const atCommit: Array<boolean | undefined> = [];
    const { result, rerender } = renderHook(({ id }) => {
      const pay = useOrderDepositSummary(id, true, 0);
      useLayoutEffect(() => { atCommit.push(onA?.()); }, [id]);
      return pay;
    }, { initialProps: { id: 'A' } });
    await waitFor(() => expect(result.current.summary?.order_id).toBe('A'));
    onA = result.current.ticket();
    rerender({ id: 'B' });
    expect(atCommit).toEqual([undefined, false]);
  });

  it('a ticket taken on one visit to an order is void on the next order, on a return to the same order, and after the page is left', async () => {
    rpc.mockImplementation((_name: string, args: { p_order_id: string }) => ok(summaryOf(args.p_order_id)));
    const { result, rerender, unmount } = mount('A');
    await waitFor(() => expect(result.current.summary?.order_id).toBe('A'));
    const firstVisit = result.current.ticket();
    expect(firstVisit()).toBe(true);
    rerender({ id: 'B', tick: 0 });
    expect(firstVisit()).toBe(false);
    const onB = result.current.ticket();
    // Back on A: the same order id, but a new visit. An answer from the first visit must not land here.
    rerender({ id: 'A', tick: 0 });
    expect(firstVisit()).toBe(false);
    expect(onB()).toBe(false);
    const secondVisit = result.current.ticket();
    expect(secondVisit()).toBe(true);
    unmount();
    expect(secondVisit()).toBe(false);
  });

  it("a read's late answer from an earlier visit to the same order is dropped", async () => {
    const answers: Array<(v: unknown) => void> = [];
    rpc.mockImplementation(() => new Promise((resolve) => { answers.push(resolve); }));
    const { result, rerender } = mount('A');
    rerender({ id: 'B', tick: 0 });
    rerender({ id: 'A', tick: 0 });
    expect(answers).toHaveLength(3);
    // The first visit's read answers last, with older figures.
    await act(async () => { answers[2]({ data: summaryOf('A', 700), error: null }); });
    await act(async () => { answers[0]({ data: summaryOf('A', 100), error: null }); });
    expect(result.current.summary?.held_cents).toBe(700);
  });

  it('is fresh only after a read succeeded and while no read is running', async () => {
    const answers: Array<(v: unknown) => void> = [];
    rpc.mockImplementation(() => new Promise((resolve) => { answers.push(resolve); }));
    const { result } = mount('A');
    expect(result.current.fresh).toBe(false);
    await act(async () => { answers[0]({ data: summaryOf('A', 100), error: null }); });
    expect(result.current.fresh).toBe(true);
    // A re-read is running (after a refusal, after a save): the figures on screen may be about to change.
    act(() => result.current.reload());
    expect(result.current.fresh).toBe(false);
    expect(result.current.summary?.held_cents).toBe(100);
    await act(async () => { answers[1]({ data: null, error: { message: 'TypeError: Failed to fetch', code: '' } }); });
    expect([result.current.stale, result.current.fresh]).toEqual([true, false]);
    act(() => result.current.reload());
    await act(async () => { answers[2]({ data: summaryOf('A', 300), error: null }); });
    expect([result.current.stale, result.current.fresh]).toEqual([false, true]);
    // What a save returned shows at once and is fresh.
    act(() => result.current.reload());
    act(() => result.current.setSummary(summaryOf('A', 900)));
    expect([result.current.summary?.held_cents, result.current.fresh]).toEqual([900, true]);
  });

  it('shows a summary a save returned at once', async () => {
    rpc.mockImplementation(() => ok(summaryOf('A')));
    const { result } = mount('A');
    await waitFor(() => expect(result.current.load).toBe('ready'));
    act(() => result.current.setSummary(summaryOf('A', 900)));
    expect(result.current.summary?.held_cents).toBe(900);
    expect(result.current.stale).toBe(false);
  });
});
