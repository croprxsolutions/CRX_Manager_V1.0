import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), captureException: vi.fn() }));
vi.mock('./db', () => ({
  supabase: { rpc: mocks.rpc, from: mocks.from },
  assertRpcResult: <T,>(data: unknown, name: string): T => {
    if (data === null || data === undefined) throw new Error(`${name} returned no data`);
    return data as T;
  },
}));
vi.mock('./sentry', () => ({ Sentry: { captureException: mocks.captureException } }));

import { fetchQuotePriceForLine, lineCents, signedPerUnit, quoteCheckedOrderItemIds, trySaveOrderLineReasons } from './quotePriceScreens';

const QUOTE = { quote_id: 'q1', quote_number: 'Q-1042', quote_item_id: 'qi1', price_cents: 850, unit_size: 'gal', comparable: true, not_comparable_reason: null };

/** A `from(table).select().eq()/in()` chain that resolves to the given rows. */
function rowsQuery(rows: unknown[], error: unknown = null) {
  const answer = Promise.resolve({ data: rows, error });
  const chain = {
    select: vi.fn(() => chain), eq: vi.fn(() => chain), in: vi.fn(() => chain), order: vi.fn(() => chain),
    then: answer.then.bind(answer),
  };
  return chain;
}

beforeEach(() => {
  mocks.rpc.mockReset();
  mocks.from.mockReset();
  mocks.captureException.mockReset();
});

describe('money text', () => {
  it('reads a typed dollar price as whole cents, and refuses what the database would round', () => {
    expect(lineCents(7.25)).toBe(725);
    expect(lineCents(4.1)).toBe(410);
    expect(lineCents(0)).toBe(0);
    expect(lineCents(7.255)).toBeNull();
    expect(lineCents(Number.NaN)).toBeNull();
    expect(lineCents(-1)).toBeNull();
    // I4: a nonsense price whose cents are not a safe integer is no price, never a throw later.
    // (9e13 dollars is still 9e15 cents, a safe integer; the first unsafe price is $90,071,992,547,410.)
    expect(lineCents(90071992547410)).toBeNull();
    expect(lineCents(1e14)).toBeNull();
    expect(lineCents(9e13)).toBe(9e15);
    // Item 7: printed as 1e-7, never read as 0 cents.
    expect(lineCents(1e-7)).toBeNull();
    expect(lineCents(0.0000001)).toBeNull();
  });

  it('signs a difference with a true minus or a plus', () => {
    expect(signedPerUnit(-125, 'gal')).toBe('\u2212$1.25/gal');
    expect(signedPerUnit(25, 'gal')).toBe('+$0.25/gal');
    expect(signedPerUnit(-35, null)).toBe('\u2212$0.35/unit');
    expect(signedPerUnit(-10800, 'gal')).toBe('\u2212$108.00/gal');
    expect(signedPerUnit(6450, 'lb')).toBe('+$64.50/lb');
  });
});

describe('fetchQuotePriceForLine', () => {
  it('sends the line and returns the quote price, or null when there is no quote', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: QUOTE, error: null });
    await expect(fetchQuotePriceForLine('c1', { productId: 'p1', unitSize: 'gal', quoteItemId: null })).resolves.toEqual(QUOTE);
    expect(mocks.rpc).toHaveBeenCalledWith('get_quote_price_for_line', { p_customer_id: 'c1', p_product_id: 'p1', p_unit_size: 'gal', p_quote_item_id: undefined });
    mocks.rpc.mockResolvedValueOnce({ data: null, error: null });
    await expect(fetchQuotePriceForLine('c1', { productId: 'p1', unitSize: null, quoteItemId: 'qi9' })).resolves.toBeNull();
    expect(mocks.rpc).toHaveBeenLastCalledWith('get_quote_price_for_line', { p_customer_id: 'c1', p_product_id: 'p1', p_unit_size: null, p_quote_item_id: 'qi9' });
  });

  it('throws on an error or a malformed answer', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: 'NOT_AUTHORIZED' } });
    await expect(fetchQuotePriceForLine('c1', { productId: 'p1', unitSize: null })).rejects.toBeTruthy();
    mocks.rpc.mockResolvedValueOnce({ data: { ...QUOTE, price_cents: 8.5 }, error: null });
    await expect(fetchQuotePriceForLine('c1', { productId: 'p1', unitSize: null })).rejects.toThrow(/malformed/);
  });

  it.each([
    ['a price that does not survive cents to dollars and back (7,036,874,417,766,401 cents)', { price_cents: 7036874417766401 }],
    ['a negative price', { price_cents: -1 }],
    ['a null price (the lookup always sends one)', { price_cents: null }],
    ['a missing quote number', { quote_number: undefined }],
    ['a reason on a comparable answer', { not_comparable_reason: 'different_unit' }],
    ['no reason on an answer that is not comparable', { comparable: false, not_comparable_reason: null }],
    ['an unknown reason', { comparable: false, not_comparable_reason: 'other' }],
    ['no reason key at all', { not_comparable_reason: undefined }],
  ])('refuses %s', async (_name, over) => {
    mocks.rpc.mockResolvedValueOnce({ data: { ...QUOTE, ...over }, error: null });
    await expect(fetchQuotePriceForLine('c1', { productId: 'p1', unitSize: null })).rejects.toThrow(/malformed/);
  });

  it.each([999999998, 999999999, 1000000000])('accepts %i cents and both reasons on an answer that is not comparable', async (cents) => {
    for (const reason of ['different_unit', 'conflicting_prices']) {
      const answer = { ...QUOTE, price_cents: cents, comparable: false, not_comparable_reason: reason };
      mocks.rpc.mockResolvedValueOnce({ data: answer, error: null });
      await expect(fetchQuotePriceForLine('c1', { productId: 'p1', unitSize: null })).resolves.toEqual(answer);
    }
    expect(lineCents(cents / 100)).toBe(cents);
  });
});

describe('quoteCheckedOrderItemIds', () => {
  it('keeps only lines of an order that is not a booking draw and is the invoice customer\'s own (never a split-bill payer\'s)', async () => {
    const lines = rowsQuery([{ id: 'oi1', order_id: 'o1' }, { id: 'oi2', order_id: 'o2' }, { id: 'oi3', order_id: 'o3' }]);
    const orders = rowsQuery([
      { id: 'o1', booking_draw: true, customer_id: 'c1' },
      { id: 'o2', booking_draw: false, customer_id: 'c1' },
      { id: 'o3', booking_draw: false, customer_id: 'c-order' },
    ]);
    mocks.from.mockImplementation((table: string) => (table === 'order_items' ? lines : orders));
    // oi4 was not returned (not readable): it is not checked either.
    await expect(quoteCheckedOrderItemIds(['oi1', 'oi2', 'oi3', 'oi4'], 'c1')).resolves.toEqual(new Set(['oi2']));
    expect(lines.in).toHaveBeenCalledWith('id', ['oi1', 'oi2', 'oi3', 'oi4']);
    expect(orders.select).toHaveBeenCalledWith('id, booking_draw, customer_id');
    expect(orders.in).toHaveBeenCalledWith('id', ['o1', 'o2', 'o3']);
  });

  it('no lines: no read', async () => {
    await expect(quoteCheckedOrderItemIds([], 'c1')).resolves.toEqual(new Set());
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('no order line read back: no orders read', async () => {
    mocks.from.mockReturnValue(rowsQuery([]));
    await expect(quoteCheckedOrderItemIds(['oi1'], 'c1')).resolves.toEqual(new Set());
    expect(mocks.from.mock.calls.map(([t]) => t)).toEqual(['order_items']);
  });
});

describe('trySaveOrderLineReasons', () => {
  it('nothing typed: no read, no call', async () => {
    expect(await trySaveOrderLineReasons('o1', [{ productId: 'p1', unitSize: 'gal', chargedCents: 725, reason: '  ' }], 'u1')).toBe(true);
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('a known line keeps its id; new lines are matched by product and price, never to a line that was there before', async () => {
    mocks.from.mockReturnValue(rowsQuery([
      { id: 'old', product_id: 'p1', unit_size: 'gal', price_per_unit: 7.25 },
      { id: 'known', product_id: 'p2', unit_size: 'gal', price_per_unit: 5 },
      { id: 'other-price', product_id: 'p1', unit_size: 'gal', price_per_unit: 8 },
      { id: 'new-oz', product_id: 'p1', unit_size: 'oz', price_per_unit: 7.25 },
      { id: 'new-gal', product_id: 'p1', unit_size: 'Gal', price_per_unit: '7.25' },
    ]));
    mocks.rpc.mockResolvedValue({ data: 2, error: null });
    const ok = await trySaveOrderLineReasons('o1', [
      { lineId: 'known', productId: 'p2', unitSize: 'gal', chargedCents: 500, reason: ' A ' },
      { productId: 'p1', unitSize: 'gal', chargedCents: 725, reason: 'B' },
      { productId: 'p9', unitSize: 'gal', chargedCents: 100, reason: 'finds no line' },
    ], 'u1', ['old', 'known']);
    expect(ok).toBe(true);
    const [name, args] = mocks.rpc.mock.calls[0];
    expect(name).toBe('set_price_mismatch_reasons');
    expect(args).toMatchObject({ p_performed_by: 'u1', p_entries: [
      { line_id: 'known', reason: 'A', charged_cents: 500 }, { line_id: 'new-gal', reason: 'B', charged_cents: 725 }] });
    expect(args.p_idempotency_key).toMatch(/^set_price_mismatch_reasons:u1:/);
  });

  it('a failed save is false, never a throw', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'no' } });
    expect(await trySaveOrderLineReasons('o1', [{ lineId: 'l', productId: 'p', unitSize: null, chargedCents: 1, reason: 'x' }], 'u1')).toBe(false);
  });
});
