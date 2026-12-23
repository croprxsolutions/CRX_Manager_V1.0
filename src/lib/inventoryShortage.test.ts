/**
 * Unit cover for the per-product need aggregation. The tier-split behaviour
 * that motivated this helper is proven end-to-end against the real page in
 * src/pages/Orders.pickListShortage.test.tsx; these cases pin the input
 * guards, which that page test cannot reach.
 */
import { describe, expect, it } from 'vitest';
import { findShortDeliveries, pickListStock, sumNeedByProduct } from './inventoryShortage';

describe('sumNeedByProduct', () => {
  it('adds every tier line of the same product into one need', () => {
    expect(
      sumNeedByProduct([
        { productId: 'p1', label: 'Concentrate', quantity: 6 },
        { productId: 'p1', label: 'Concentrate', quantity: 6 },
        { productId: 'p2', label: 'Surfactant', quantity: 2 },
      ])
    ).toEqual([
      { productId: 'p1', label: 'Concentrate', quantity: 12 },
      { productId: 'p2', label: 'Surfactant', quantity: 2 },
    ]);
  });

  it('keeps the order the operator sees the lines in', () => {
    const result = sumNeedByProduct([
      { productId: 'p2', label: 'Second', quantity: 1 },
      { productId: 'p1', label: 'First', quantity: 1 },
      { productId: 'p2', label: 'Second', quantity: 1 },
    ]);
    expect(result.map((need) => need.productId)).toEqual(['p2', 'p1']);
  });

  it('ignores lines that cannot represent real demand', () => {
    expect(
      sumNeedByProduct([
        { productId: '', label: 'No product', quantity: 5 },
        { productId: 'p1', label: 'Zero', quantity: 0 },
        { productId: 'p1', label: 'Negative', quantity: -3 },
        { productId: 'p1', label: 'Not a number', quantity: Number.NaN },
        { productId: 'p1', label: 'Infinite', quantity: Number.POSITIVE_INFINITY },
      ])
    ).toEqual([]);
  });

  it('does not let a skipped line strip the quantity off a real one', () => {
    expect(
      sumNeedByProduct([
        { productId: 'p1', label: 'Real', quantity: 4 },
        { productId: 'p1', label: 'Zero', quantity: 0 },
      ])
    ).toEqual([{ productId: 'p1', label: 'Real', quantity: 4 }]);
  });

  it('borrows a later label when the first line has none', () => {
    expect(
      sumNeedByProduct([
        { productId: 'p1', label: '', quantity: 1 },
        { productId: 'p1', label: 'Named later', quantity: 1 },
      ])
    ).toEqual([{ productId: 'p1', label: 'Named later', quantity: 2 }]);
  });

  it('returns nothing for no lines', () => {
    expect(sumNeedByProduct([])).toEqual([]);
  });
});

describe('findShortDeliveries', () => {
  it('flags every delivery that shares a product whose combined need exceeds stock', () => {
    // 10 on hand: each delivery fits alone (6), together they need 12.
    const short = findShortDeliveries(
      [
        { deliveryId: 'd1', productId: 'p1', quantity: 6 },
        { deliveryId: 'd2', productId: 'p1', quantity: 6 },
        { deliveryId: 'd3', productId: 'p2', quantity: 1 },
      ],
      { p1: 10, p2: 5 }
    );
    expect([...short].sort()).toEqual(['d1', 'd2']);
  });

  it('stays quiet when the combined need fits exactly', () => {
    expect(
      findShortDeliveries(
        [
          { deliveryId: 'd1', productId: 'p1', quantity: 6 },
          { deliveryId: 'd2', productId: 'p1', quantity: 4 },
        ],
        { p1: 10 }
      ).size
    ).toBe(0);
  });

  it('still flags a delivery that is short on its own', () => {
    expect([...findShortDeliveries([{ deliveryId: 'd1', productId: 'p1', quantity: 3 }], { p1: 2 })]).toEqual(['d1']);
  });

  it('treats a product with no stock row as zero on hand', () => {
    expect([...findShortDeliveries([{ deliveryId: 'd1', productId: 'p9', quantity: 1 }], {})]).toEqual(['d1']);
  });

  it('does not flag decimal needs that fit exactly despite float rounding', () => {
    // 0.1 + 0.2 is 0.30000000000000004 in binary floating point.
    expect(
      findShortDeliveries(
        [
          { deliveryId: 'd1', productId: 'p1', quantity: 0.1 },
          { deliveryId: 'd2', productId: 'p1', quantity: 0.2 },
        ],
        { p1: 0.3 }
      ).size
    ).toBe(0);
  });

  it('treats a non-finite stock value as zero so the warning still shows', () => {
    expect([...findShortDeliveries([{ deliveryId: 'd1', productId: 'p1', quantity: 1 }], { p1: Number.NaN })]).toEqual(['d1']);
  });

  it('ignores non-positive, non-finite and unlinked lines', () => {
    expect(
      findShortDeliveries(
        [
          { deliveryId: 'd1', productId: 'p1', quantity: 0 },
          { deliveryId: 'd2', productId: 'p1', quantity: -5 },
          { deliveryId: 'd3', productId: 'p1', quantity: Number.NaN },
          { deliveryId: '', productId: 'p1', quantity: 50 },
          { deliveryId: 'd4', productId: '', quantity: 50 },
        ],
        { p1: 0 }
      ).size
    ).toBe(0);
  });
});

// F15: inventory.quantity_prebooked already holds this order's own undelivered quantity (added when the
// order is created, lowered as deliveries complete). The pick list must not subtract it twice.
describe('pickListStock', () => {
  it('need 20 with no stock: Available 0, Short 20 (not -20 and 40)', () => {
    expect(pickListStock({ available: 0, prebooked: 20 }, 20, 'confirmed')).toEqual({ available: 0, short: 20 });
  });

  it('need 12.5 with no stock: Short 12.5', () => {
    expect(pickListStock({ available: 0, prebooked: 12.5 }, 12.5, 'confirmed')).toEqual({ available: 0, short: 12.5 });
  });

  it('stock 30 covers a need of 20: no shortage', () => {
    expect(pickListStock({ available: 30, prebooked: 20 }, 20, 'confirmed')).toEqual({ available: 30, short: 0 });
  });

  it('a partly delivered line uses its remaining quantity', () => {
    // Ordered 20, 8 delivered: 12 remain, and delivery lowered prebooked to 12.
    expect(pickListStock({ available: 5, prebooked: 12 }, 12, 'confirmed')).toEqual({ available: 5, short: 7 });
  });

  it("other orders' commitments still count", () => {
    // 20 on hand; prebooked 21 = 9 for other orders + this order's 12.
    expect(pickListStock({ available: 20, prebooked: 21 }, 12, 'confirmed')).toEqual({ available: 11, short: 1 });
  });

  it('never lets a prebooked figure below our own need add phantom stock', () => {
    expect(pickListStock({ available: 10, prebooked: 4 }, 12, 'confirmed')).toEqual({ available: 10, short: 2 });
  });

  it('a product with no stock row has no Available and no shortage flag', () => {
    expect(pickListStock(undefined, 20, 'confirmed')).toEqual({ available: null, short: 0 });
  });
});

describe('pickListStock — other orders short too (F15 review)', () => {
  it("clamps Available at 0, so this order is never charged other orders' shortage", () => {
    // 5 on hand; prebooked 22 = 10 for other orders + this order's 12.
    expect(pickListStock({ available: 5, prebooked: 22 }, 12, 'confirmed')).toEqual({ available: 0, short: 12 });
  });
});

describe('pickListStock — only a reservation the order still holds is added back (Sol r1 HIGH 2)', () => {
  // Database rule: inventory.quantity_prebooked = the sum of quantity_remaining over lines of live orders whose status
  // is confirmed or partially_fulfilled (20261007150200 postflight). Cancelling (cancel_order, a quick delivery's
  // cancel), voiding or closing the rest releases it.
  it("a cancelled Quick Delivery order holds nothing: 10 on hand all reserved for another order prints Short 10", () => {
    expect(pickListStock({ available: 10, prebooked: 10 }, 10, 'cancelled')).toEqual({ available: 0, short: 10 });
  });

  it('voided and fulfilled orders hold nothing either', () => {
    expect(pickListStock({ available: 10, prebooked: 10 }, 10, 'voided')).toEqual({ available: 0, short: 10 });
    expect(pickListStock({ available: 10, prebooked: 10 }, 10, 'fulfilled')).toEqual({ available: 0, short: 10 });
  });

  it('F15 still holds for a live order: need 20, no free stock, own reservation held → Short 20', () => {
    expect(pickListStock({ available: 0, prebooked: 20 }, 20, 'confirmed')).toEqual({ available: 0, short: 20 });
  });

  it('a partly delivered order holds its remaining', () => {
    // 12 of 20 left; 12 prebooked are this order's; 5 on hand.
    expect(pickListStock({ available: 5, prebooked: 12 }, 12, 'partially_fulfilled')).toEqual({ available: 5, short: 7 });
  });
});
