// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { deliveryLineFigures, unitsLeft } from './deliveryLineRemaining';

describe('deliveryLineFigures (F05 "Remaining After")', () => {
  it('a completed partial load does not count itself twice (staging DEL-00031: 2 ordered, 1 delivered)', () => {
    expect(deliveryLineFigures({ status: 'completed', ordered: 2, orderDelivered: 1, otherOpen: 0, scheduled: 2, actual: 1 }))
      .toEqual({ prevDelivered: 0, remainingAfter: 1 });
  });
  it('a completed load leaves out units another open load holds', () => {
    expect(deliveryLineFigures({ status: 'completed', ordered: 2, orderDelivered: 1, otherOpen: 1, scheduled: 2, actual: 1 }))
      .toEqual({ prevDelivered: 0, remainingAfter: 0 });
  });
  it('an open load subtracts itself and the other open loads', () => {
    expect(deliveryLineFigures({ status: 'scheduled', ordered: 10, orderDelivered: 2, otherOpen: 3, scheduled: 4, actual: 0 }))
      .toEqual({ prevDelivered: 2, remainingAfter: 1 });
    expect(deliveryLineFigures({ status: 'in_progress', ordered: 10, orderDelivered: 2, otherOpen: 3, scheduled: 4, actual: 0 }).remainingAfter).toBe(1);
  });
  it('a cancelled or voided load holds nothing and delivered nothing', () => {
    for (const status of ['cancelled', 'voided']) {
      expect(deliveryLineFigures({ status, ordered: 5, orderDelivered: 1, otherOpen: 0, scheduled: 4, actual: 4 }))
        .toEqual({ prevDelivered: 1, remainingAfter: 4 });
    }
  });
  it('never shows a negative number on an already-over legacy line', () => {
    expect(deliveryLineFigures({ status: 'scheduled', ordered: 2, orderDelivered: 3, otherOpen: 1, scheduled: 1, actual: 0 }).remainingAfter).toBe(0);
  });
});

describe('unitsLeft (#4020)', () => {
  it('leaves no decimal dust: a fully allocated line is exactly 0', () => {
    expect(unitsLeft(1, 0.7, 0.3)).toBe(0);
    expect(unitsLeft(1, 0.7)).toBe(0.3); // plain subtraction gives 0.30000000000000004, which the server refuses
    expect(deliveryLineFigures({ status: 'scheduled', ordered: 1, orderDelivered: 0, otherOpen: 0.7, scheduled: 0.3, actual: 0 }).remainingAfter).toBe(0);
  });
  it('keeps every digit of a long decimal, and never goes below zero', () => {
    expect(unitsLeft(3.3333333333333335)).toBe(3.3333333333333335);
    expect(unitsLeft(2, 3)).toBe(0);
  });
});
