import { beforeEach, expect, it, vi } from 'vitest';
import { readPaymentDiscounts } from './paymentDiscountReceipt';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('./db', () => ({ supabase: { rpc }, assertRpcResult: (data: unknown) => data }));

const ids = Array.from({ length: 1001 }, (_, index) => 'invoice-' + index);
const row = (invoice_id: string) => ({
  invoice_id, taken_cents: 125, offer_cents: 125, discount_date: null, blocked: null,
});
beforeEach(() => {
  rpc.mockReset().mockImplementation(async (_, { p_invoice_ids }: { p_invoice_ids: string[] }) =>
    ({ data: p_invoice_ids.map(row).reverse(), error: null }));
});

it.each([500, 501])('confirms each of %i filled discounts once in invoice order', async size => {
  const expected = ids.slice(0, size);
  expect(await readPaymentDiscounts(expected, () => true)).toEqual(expected.map(row));
  expect(rpc.mock.calls.map(([, args]) => args.p_invoice_ids.length)).toEqual(size === 500 ? [500] : [500, 1]);
});

it('keeps verified pages on both sides of a failed page', async () => {
  rpc.mockResolvedValueOnce({ data: ids.slice(0, 500).map(row) })
    .mockResolvedValueOnce({ error: new Error('Lookup failed') });
  expect(await readPaymentDiscounts(ids, () => true)).toEqual([...ids.slice(0, 500), ids[1000]].map(row));
});

it('discards duplicates, unrelated IDs and invalid amounts instead of filling missing slots', async () => {
  rpc.mockResolvedValueOnce({ data: [row(ids[0]), row(ids[0]), row(ids[1]), row('other'), { ...row(ids[2]), taken_cents: 1.5 }] });
  expect(await readPaymentDiscounts(ids.slice(0, 3), () => true)).toEqual([row(ids[1])]);
});

it('stops reading pages when the user leaves this receipt', async () => {
  let active = true;
  rpc.mockImplementationOnce(async () => {
    active = false;
    return { data: ids.slice(0, 500).map(row) };
  });
  expect(await readPaymentDiscounts(ids, () => active)).toBeNull();
  expect(rpc).toHaveBeenCalledTimes(1);
});
