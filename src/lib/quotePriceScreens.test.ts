import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), captureException: vi.fn() }));
vi.mock('./db', () => ({
  supabase: { rpc: mocks.rpc, from: mocks.from },
  assertRpcResult: <T,>(data: unknown, name: string): T => {
    if (data === null || data === undefined) throw new Error(`${name} returned no data`);
    return data as T;
  },
}));
vi.mock('./sentry', () => ({ Sentry: { captureException: mocks.captureException } }));

import { fetchQuotePriceForLine, hasVisibleText, lineCents, signedPerUnit, quoteCheckedOrderItemIds, trySaveOrderLineReasons } from './quotePriceScreens';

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

describe('hasVisibleText', () => {
  it('spaces of every kind and zero-width marks are blank, as in the database; any other character is not', () => {
    for (const blank of ['', '  ', '\u00a0', '\u200b\u200d', '\u2060\ufeff', '\u00ad\u034f\u180e\u3164']) expect(hasVisibleText(blank)).toBe(false);
    for (const text of ['x', ' .\u200b', '\u200b7']) expect(hasVisibleText(text)).toBe(true);
  });
});

describe('trySaveOrderLineReasons', () => {
  const reason = { productId: 'p1', unitSize: 'gal', quantity: 2, chargedCents: 725, quotedCents: 850, reason: 'B' };
  const row = { product_id: 'p1', unit_size: 'gal', total_units_needed: 2, price_per_unit: 7.25 };
  const entries = () => mocks.rpc.mock.calls[0][1].p_entries;
  afterEach(() => { vi.useRealTimers(); });

  it('nothing typed, or only characters nobody can see: no read, no call', async () => {
    expect(await trySaveOrderLineReasons('o1', [{ ...reason, reason: '  ' }, { ...reason, reason: '\u200b\u00a0' }], 'u1')).toBe(true);
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('an invisible reason does not take the others down with it', async () => {
    mocks.rpc.mockResolvedValue({ data: 1, error: null });
    expect(await trySaveOrderLineReasons('o1', [{ ...reason, lineId: 'a', reason: '\u200b' }, { ...reason, lineId: 'b' }], 'u1')).toBe(true);
    expect(entries()).toEqual([{ line_id: 'b', reason: 'B', charged_cents: 725, quoted_cents: 850 }]);
  });

  it('order edit sends the version its own save left the order at with every reason; New Order has none to send', async () => {
    mocks.rpc.mockResolvedValue({ data: 1, error: null });
    await trySaveOrderLineReasons('o1', [{ ...reason, lineId: 'a' }], 'u1', ['a'], 7);
    expect(entries()).toEqual([{ line_id: 'a', reason: 'B', charged_cents: 725, quoted_cents: 850, order_version: 7 }]);
    mocks.rpc.mockClear();
    await trySaveOrderLineReasons('o1', [{ ...reason, lineId: 'a' }], 'u1');
    expect(entries()).toEqual([{ line_id: 'a', reason: 'B', charged_cents: 725, quoted_cents: 850 }]);
  });

  it('a known line keeps its id; a new line is matched by product and price, never to a line that was there before', async () => {
    mocks.from.mockReturnValue(rowsQuery([
      { ...row, id: 'old' },
      { ...row, id: 'known', product_id: 'p2', price_per_unit: 5 },
      { ...row, id: 'other-price', price_per_unit: 8 },
      { ...row, id: 'new-oz', unit_size: 'oz' },
      { ...row, id: 'new-gal', unit_size: 'Gal', price_per_unit: '7.25' },
    ]));
    mocks.rpc.mockResolvedValue({ data: 2, error: null });
    expect(await trySaveOrderLineReasons('o1', [
      { ...reason, lineId: 'known', productId: 'p2', chargedCents: 500, quotedCents: 600, reason: ' A ' }, reason,
    ], 'u1', ['old', 'known'])).toBe(true);
    const [name, args] = mocks.rpc.mock.calls[0];
    expect(name).toBe('set_price_mismatch_reasons');
    expect(args).toMatchObject({ p_performed_by: 'u1', p_entries: [
      { line_id: 'known', reason: 'A', charged_cents: 500, quoted_cents: 600 }, { line_id: 'new-gal', reason: 'B', charged_cents: 725, quoted_cents: 850 }] });
    expect(args.p_idempotency_key).toMatch(/^set_price_mismatch_reasons:u1:/);
  });

  it('two new lines alike in product, unit and price: each reason goes to the line with its quantity', async () => {
    const rows = [{ ...row, id: 'ten', total_units_needed: '10' }, { ...row, id: 'two' }];
    mocks.rpc.mockResolvedValue({ data: 1, error: null });
    for (const order of [rows, [...rows].reverse()]) {
      mocks.rpc.mockClear();
      mocks.from.mockReturnValue(rowsQuery(order));
      // The 10-unit line was left blank, so only the 2-unit line's reason is sent.
      expect(await trySaveOrderLineReasons('o1', [reason], 'u1')).toBe(true);
      expect(entries()).toEqual([{ line_id: 'two', reason: 'B', charged_cents: 725, quoted_cents: 850 }]);
    }
  });

  it('a line that cannot be told apart gets no guess: the others are saved and the answer is false', async () => {
    mocks.from.mockReturnValue(rowsQuery([{ ...row, id: 'ten', total_units_needed: 10 }, { ...row, id: 'five', total_units_needed: 5 }]));
    mocks.rpc.mockResolvedValue({ data: 1, error: null });
    expect(await trySaveOrderLineReasons('o1', [{ ...reason, lineId: 'known' }, reason], 'u1')).toBe(false);
    expect(entries().map((e: { line_id: string }) => e.line_id)).toEqual(['known']);
  });

  it('two new lines alike in everything, a reason on one only: no guess which row is it, so none is sent and the answer is false', async () => {
    mocks.from.mockReturnValue(rowsQuery([{ ...row, id: 'first' }, { ...row, id: 'second' }]));
    mocks.rpc.mockResolvedValue({ data: 1, error: null });
    expect(await trySaveOrderLineReasons('o1', [reason], 'u1')).toBe(false);
    expect(mocks.rpc).not.toHaveBeenCalled();
    // Two different reasons cannot be told apart either; another line's reason still goes.
    expect(await trySaveOrderLineReasons('o1', [reason, { ...reason, reason: 'C' }, { ...reason, lineId: 'known' }], 'u1')).toBe(false);
    expect(entries().map((e: { line_id: string }) => e.line_id)).toEqual(['known']);
  });

  it('two new lines alike in everything with the same reason: both get it', async () => {
    mocks.from.mockReturnValue(rowsQuery([{ ...row, id: 'first' }, { ...row, id: 'second' }]));
    mocks.rpc.mockResolvedValue({ data: 2, error: null });
    expect(await trySaveOrderLineReasons('o1', [reason, { ...reason, reason: ' B ' }], 'u1')).toBe(true);
    expect(entries().map((e: { line_id: string }) => e.line_id)).toEqual(['first', 'second']);
  });

  it('units the database rewrote to the stock unit no longer tell two lines apart: none is guessed', async () => {
    mocks.from.mockReturnValue(rowsQuery([{ ...row, id: 'first', unit_size: 'Gal' }, { ...row, id: 'second', unit_size: 'Gal' }]));
    mocks.rpc.mockResolvedValue({ data: 1, error: null });
    expect(await trySaveOrderLineReasons('o1', [{ ...reason, unitSize: 'jug' }], 'u1')).toBe(false);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('a new line that is not on the saved order: false', async () => {
    mocks.from.mockReturnValue(rowsQuery([]));
    expect(await trySaveOrderLineReasons('o1', [reason], 'u1')).toBe(false);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('the database kept fewer reasons than were sent: false', async () => {
    mocks.rpc.mockResolvedValue({ data: 1, error: null });
    expect(await trySaveOrderLineReasons('o1', [{ ...reason, lineId: 'a' }, { ...reason, lineId: 'b' }], 'u1')).toBe(false);
  });

  it('a lost answer is asked again with the same key and entries', async () => {
    vi.useFakeTimers();
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: 'Failed to fetch' } }).mockResolvedValue({ data: 1, error: null });
    const saved = trySaveOrderLineReasons('o1', [{ ...reason, lineId: 'l' }], 'u1');
    await vi.runAllTimersAsync();
    expect(await saved).toBe(true);
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    expect(mocks.rpc.mock.calls[1]).toEqual(mocks.rpc.mock.calls[0]);
    expect(mocks.captureException).not.toHaveBeenCalled();
  });

  it('still failing after three tries: false, never a throw', async () => {
    vi.useFakeTimers();
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'no' } });
    const saved = trySaveOrderLineReasons('o1', [{ ...reason, lineId: 'l' }], 'u1');
    await vi.runAllTimersAsync();
    expect(await saved).toBe(false);
    expect(mocks.rpc).toHaveBeenCalledTimes(3);
    expect(mocks.captureException).toHaveBeenCalledTimes(1);
  });
});
