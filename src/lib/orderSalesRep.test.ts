// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { repChangeToast, repNoteText, setOrderRep, useActiveSalesReps, useOrderSalesRep, type SalesRepOption } from './orderSalesRep';

const { mockFrom, rpc } = vi.hoisted(() => ({ mockFrom: vi.fn(), rpc: vi.fn() }));
vi.mock('./db', () => ({ supabaseUntyped: { from: mockFrom, rpc }, assertRpcResult: (d: unknown, n: string) => { if (d == null) throw new Error(`${n} returned no data`); return d; } }));
const chain = (result: { data: unknown; error: unknown }) => {
  const c: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'order', 'maybeSingle']) c[m] = () => c;
  c.then = (ok: (v: unknown) => unknown) => Promise.resolve(result).then(ok);
  return c;
};

const keys = { getKeyFor: vi.fn(() => 'k'), resetKeyFor: vi.fn() };
const REPS: SalesRepOption[] = [{ id: 'rep-1', full_name: 'Test Rep One' }, { id: 'rep-2', full_name: 'Test Rep Two' }];
const BIG_SKY = { id: 'c-big', farm_name: 'Big Sky Farms 18', assigned_sales_rep: 'rep-1' };
const CEDAR = { id: 'c-cedar', farm_name: 'Cedar Creek Farms 12', assigned_sales_rep: null };
const ADMIN_ASSIGNED = { id: 'c-maple', farm_name: 'Maple Hollow Farms 7', assigned_sales_rep: 'admin-1' };

const hook = () => renderHook(() => useOrderSalesRep(REPS));

describe('useOrderSalesRep (week 4 item 5)', () => {
  it('fills the rep from the customer and says where it came from', () => {
    const { result } = hook();
    act(() => result.current.applyCustomer(BIG_SKY));
    expect(result.current.repId).toBe('rep-1');
    expect(repNoteText(result.current.note)).toBe("From Big Sky Farms 18's assigned rep.");
  });

  it('a customer with no assigned rep, or one that is not an active rep, leaves it blank and says so', () => {
    const { result } = hook();
    act(() => result.current.applyCustomer(BIG_SKY));
    act(() => result.current.applyCustomer(CEDAR));
    expect(result.current.repId).toBeNull();
    expect(repNoteText(result.current.note)).toBe('Cedar Creek Farms 12 has no assigned rep.');
    act(() => result.current.applyCustomer(ADMIN_ASSIGNED));
    expect(result.current.repId).toBeNull();
    expect(repNoteText(result.current.note)).toBe("Maple Hollow Farms 7's assigned rep isn't an active sales rep.");
  });

  it('a rep picked by hand is never replaced: the next customer offers its rep, Keep mine keeps, Use it takes', () => {
    const { result } = hook();
    act(() => result.current.applyCustomer(CEDAR));
    act(() => result.current.pick('rep-2'));
    expect(result.current.note).toBeNull();
    act(() => result.current.applyCustomer(BIG_SKY));
    expect(result.current.repId).toBe('rep-2');
    expect(repNoteText(result.current.note)).toBe("Use the customer's rep, Test Rep One?");
    act(() => result.current.keep());
    expect(result.current.repId).toBe('rep-2');
    expect(result.current.note).toBeNull();
    act(() => result.current.applyCustomer(BIG_SKY));
    act(() => result.current.takeOffer());
    expect(result.current.repId).toBe('rep-1');
    expect(repNoteText(result.current.note)).toBe("From Big Sky Farms 18's assigned rep.");
  });

  it('picking the offered rep by hand takes the offer (Sol r1 LOW 16)', () => {
    const { result } = hook();
    act(() => result.current.pick('rep-2'));
    act(() => result.current.applyCustomer(BIG_SKY));
    expect(result.current.note?.kind).toBe('offer');
    act(() => result.current.pick('rep-1'));
    expect(repNoteText(result.current.note)).toBe("From Big Sky Farms 18's assigned rep.");
  });

  it('a restored draft keeps a hand pick a hand pick: the customer only offers its rep (Sol MED)', () => {
    const { result } = hook();
    act(() => result.current.restore('rep-2', 'rep-1', null));
    act(() => result.current.applyCustomer(BIG_SKY));
    expect(result.current.repId).toBe('rep-2');
    expect(repNoteText(result.current.note)).toBe("Use the customer's rep, Test Rep One?");
  });

  it('a restored "No sales rep" stays blank', () => {
    const { result } = hook();
    act(() => result.current.restore(null, 'rep-1', null));
    act(() => result.current.applyCustomer(BIG_SKY));
    expect(result.current.repId).toBeNull();
  });

  it('picking back the rep the customer gave is not a hand pick', () => {
    const { result } = hook();
    act(() => result.current.applyCustomer(BIG_SKY));
    act(() => result.current.pick('rep-2'));
    act(() => result.current.pick('rep-1'));
    act(() => result.current.applyCustomer(CEDAR));
    expect(result.current.repId).toBeNull();
    expect(repNoteText(result.current.note)).toBe('Cedar Creek Farms 12 has no assigned rep.');
  });

  it('a hand-picked "No sales rep" kept for a customer with an inactive rep shows that customer\'s note, not "Yours is kept" (Luna)', () => {
    const { result } = hook();
    act(() => result.current.applyCustomer(BIG_SKY));
    act(() => result.current.pick(null));
    act(() => result.current.applyCustomer(ADMIN_ASSIGNED));
    expect(result.current.repId).toBeNull();
    expect(repNoteText(result.current.note)).toBe("Maple Hollow Farms 7's assigned rep isn't an active sales rep.");
  });

  it('a hand-picked rep kept for a customer with none says it was kept; clearing the customer drops any offer', () => {
    const { result } = hook();
    act(() => result.current.pick('rep-2'));
    act(() => result.current.applyCustomer(CEDAR));
    expect(result.current.repId).toBe('rep-2');
    expect(repNoteText(result.current.note)).toBe('Cedar Creek Farms 12 has no active assigned rep. Yours is kept.');
    act(() => result.current.applyCustomer(BIG_SKY));
    act(() => result.current.clearCustomer());
    expect(result.current.note).toBeNull();
    expect(result.current.repId).toBe('rep-2');
  });

  // Sol screens r1 HIGH 1: the rep in a create that may already have committed never changes by itself.
  it('the same customer coming back with another rep only offers it; a restored filled rep is kept', () => {
    const { result } = hook();
    act(() => result.current.applyCustomer(BIG_SKY));
    act(() => result.current.applyCustomer({ ...BIG_SKY, assigned_sales_rep: 'rep-2' }));
    expect(result.current.repId).toBe('rep-1');
    expect(repNoteText(result.current.note)).toBe("Use the customer's rep, Test Rep Two?");
    const restored = hook();
    act(() => restored.result.current.restore('rep-1', 'rep-1', 'c-big'));
    act(() => restored.result.current.applyCustomer({ ...BIG_SKY, assigned_sales_rep: 'rep-2' }));
    expect(restored.result.current.repId).toBe('rep-1');
    expect(restored.result.current.note?.kind).toBe('offer');
    act(() => restored.result.current.applyCustomer(BIG_SKY));
    expect(repNoteText(restored.result.current.note)).toBe("From Big Sky Farms 18's assigned rep.");
  });

  // Sol screens r1 MED 6: a hand pick that happens to match an earlier customer's rep is still a hand pick.
  it('a hand pick equal to an earlier customer\'s filled rep is not replaced by the next customer', () => {
    const { result } = hook();
    act(() => result.current.applyCustomer(BIG_SKY));
    act(() => result.current.pick('rep-2'));
    act(() => result.current.applyCustomer(CEDAR));
    act(() => result.current.pick('rep-1'));
    act(() => result.current.applyCustomer({ id: 'c-oak', farm_name: 'Oak Farms 3', assigned_sales_rep: 'rep-2' }));
    expect(result.current.repId).toBe('rep-1');
    expect(result.current.note?.kind).toBe('offer');
  });

  // Sol screens r2 MED 3: a taken offer makes its customer the source, so going back to the first customer fills again.
  it('after taking another customer\'s offer, the first customer fills its rep again', () => {
    const { result } = hook();
    act(() => result.current.applyCustomer(BIG_SKY));
    act(() => result.current.pick(null));
    act(() => result.current.applyCustomer({ id: 'c-oak', farm_name: 'Oak Farms 3', assigned_sales_rep: 'rep-2' }));
    act(() => result.current.takeOffer());
    act(() => result.current.applyCustomer(BIG_SKY));
    expect(result.current.repId).toBe('rep-1');
  });

  // Sol screens r1 MED 7: a restore and a fill in the same batch: the fill sees the restored pick.
  it('a fill in the same batch as a restore keeps the restored hand pick', () => {
    const { result } = hook();
    act(() => { result.current.restore('rep-2', null, 'c-big'); result.current.applyCustomer(BIG_SKY); });
    expect(result.current.repId).toBe('rep-2');
  });

  // Sol screens r1 LOW 12.
  it('picking back the customer\'s own rep says where it came from', () => {
    const { result } = hook();
    act(() => result.current.applyCustomer(BIG_SKY));
    act(() => result.current.pick('rep-2'));
    act(() => result.current.pick('rep-1'));
    expect(repNoteText(result.current.note)).toBe("From Big Sky Farms 18's assigned rep.");
  });
});

describe('useActiveSalesReps (Luna, 18 Nov)', () => {
  it('says the list is loading, then ready', async () => {
    mockFrom.mockReturnValue(chain({ data: REPS, error: null }));
    const { result } = renderHook(() => useActiveSalesReps(true));
    expect(result.current.load).toBe('loading');
    await waitFor(() => expect(result.current.load).toBe('ready'));
    expect(result.current.reps).toEqual(REPS);
  });

  it('a failed read is "failed" (never an empty list that looks like no reps), and Retry reads again', async () => {
    mockFrom.mockReturnValue(chain({ data: null, error: { message: 'boom' } }));
    const { result } = renderHook(() => useActiveSalesReps(true));
    await waitFor(() => expect(result.current.load).toBe('failed'));
    mockFrom.mockReturnValue(chain({ data: REPS, error: null }));
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.load).toBe('ready'));
    expect(result.current.reps).toHaveLength(2);
  });
});

describe('setOrderRep (the sale page, #2771 contract)', () => {
  it('sends the row_version the screen loaded and returns the new one', async () => {
    rpc.mockReset().mockResolvedValue({ data: { order_id: 'o-1', salesman_id: 'rep-2', changed: true, row_version: 8 }, error: null });
    keys.resetKeyFor.mockClear();
    await expect(setOrderRep('o-1', 'rep-2', 7, keys)).resolves.toEqual({ problem: null, rowVersion: 8 });
    expect(keys.getKeyFor).toHaveBeenCalledWith('o-1:rep-2:7');
    expect(keys.resetKeyFor).toHaveBeenCalledWith('o-1:rep-2:7');
    expect(rpc).toHaveBeenCalledWith('set_order_salesman', { p_order_id: 'o-1', p_salesman_id: 'rep-2', p_expected_row_version: 7, p_idempotency_key: 'k' });
  });

  it.each([
    ['ORDER_REP_STALE: this sale changed since you opened it. Reload it, then change the rep', /changed since you opened it\. Reload it/],
    ['ORDER_REP_DRAFTS_OPEN: void this sale\'s draft invoices first, then change the rep', /Void this sale's draft invoices first/],
    ['ORDER_REP_BILLED: this sale is already billed, so its rep can\'t change. Void and reissue its invoices to change it', /already billed/],
    ['ORDER_REP_ORDER_CLOSED: a cancelled or voided sale can\'t change its rep', /cancelled or voided sale/],
    ['ORDER_REP_ADMIN_ONLY: only an admin can change a sale\'s rep', /Only an admin/],
  ])('maps %s to a clear message', async (raw, expected) => {
    rpc.mockReset().mockResolvedValue({ data: null, error: { message: raw } });
    keys.resetKeyFor.mockClear();
    const { problem, rowVersion } = await setOrderRep('o-1', 'rep-2', 7, keys);
    expect(keys.resetKeyFor).not.toHaveBeenCalled();
    expect(problem).toMatch(expected);
    expect(problem).not.toMatch(/ORDER_REP_/);
    expect(rowVersion).toBeNull();
  });

  it('a reply with no row_version is not taken as saved (Sol r1 MED 12)', async () => {
    rpc.mockReset().mockResolvedValue({ data: { order_id: 'o-1' }, error: null });
    const { problem } = await setOrderRep('o-1', 'rep-2', 7, keys);
    expect(problem).toMatch(/couldn't be confirmed/);
  });

  // Sol screens r1 MED 8: the reply must name this sale and this rep.
  it('a reply for another sale or rep is not taken as saved', async () => {
    // Sol screens r2 MED 9: a reply with no rep, or a version that didn't move on, isn't a confirmed change either.
    for (const data of [{ order_id: 'o-2', salesman_id: 'rep-2', row_version: 8 }, { order_id: 'o-1', salesman_id: 'rep-1', row_version: 8 },
      { order_id: 'o-1', row_version: 8 }, { order_id: 'o-1', salesman_id: 'rep-2', row_version: 7 }]) {
      rpc.mockReset().mockResolvedValue({ data, error: null });
      keys.resetKeyFor.mockClear();
      const { problem } = await setOrderRep('o-1', 'rep-2', 7, keys);
      expect(problem).toMatch(/couldn't be confirmed/);
      expect(keys.resetKeyFor).not.toHaveBeenCalled();
    }
    rpc.mockReset().mockResolvedValue({ data: { order_id: 'o-1', row_version: 8 }, error: null });
    expect((await setOrderRep('o-1', null, 7, keys)).problem).toMatch(/couldn't be confirmed/);
  });

  it('a stale screen with no loaded version is refused before calling', async () => {
    rpc.mockReset();
    const { problem } = await setOrderRep('o-1', 'rep-2', null, keys);
    expect(problem).toMatch(/Reload/);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('says what changed', () => {
    expect(repChangeToast('Test Rep Two', 'rep-2')).toBe('Sales rep changed to Test Rep Two.');
    expect(repChangeToast(null, null)).toBe('Sales rep cleared.');
  });
});
