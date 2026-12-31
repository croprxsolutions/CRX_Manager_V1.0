import { describe, expect, it } from 'vitest';
import { isUnnamedProductLine } from './crewProducts';

describe('isUnnamedProductLine', () => {
  it.each([
    [{ product_id: 'p1', product: null }, true],
    [{ product_id: 'p1', product: { product_name: '  ' } }, true],
    [{ product_id: 'p1', product: { product_name: null } }, true],
    [{ product_id: 'p1', product: { product_name: 'Named' } }, false],
    [{ product_id: null, product: null }, false],
  ])('%j: %s', (line, unnamed) => { expect(isUnnamedProductLine(line)).toBe(unnamed); });
});
