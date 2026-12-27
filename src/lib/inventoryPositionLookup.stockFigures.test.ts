import { describe, expect, it } from 'vitest';
import { stockFigures } from './inventoryPositionLookup';

describe('stockFigures (New Order)', () => {
  it('Net = on order + on floor - promised, in whole hundredths, never -0; no stock row reads 0', () => {
    expect(stockFigures({ available: 300, onOrder: 20, prebooked: 330 })).toEqual({ onFloor: 300, net: -10 });
    // As floats this is -1.1e-16, which shows as a red "-0".
    expect(Object.is(stockFigures({ available: 0.7, onOrder: 0.1, prebooked: 0.8 }).net, 0)).toBe(true);
    expect(stockFigures(undefined)).toEqual({ onFloor: 0, net: 0 });
  });
});
