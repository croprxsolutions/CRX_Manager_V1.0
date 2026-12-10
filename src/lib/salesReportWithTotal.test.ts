import { describe, expect, it } from 'vitest';
import { parseSalesReportWithTotal } from './salesReportWithTotal';

const group = (over: Record<string, unknown> = {}) => ({
  group_key: 'Roundup', group_id: 'p1', total_quantity: 2.5, total_revenue: 20.01,
  total_cost: null, total_profit: null, margin_pct: null, order_count: 1, line_count: 1, ...over,
});

describe('parseSalesReportWithTotal', () => {
  it('keeps the distinct total, not the sum of the groups', () => {
    const r = parseSalesReportWithTotal({ order_total: 1, groups: [group(), group({ group_key: 'Atrazine', group_id: 'p2' })] });
    expect(r?.order_total).toBe(1);
    expect(r?.groups).toHaveLength(2);
  });

  it('accepts an empty report and admin cost values', () => {
    expect(parseSalesReportWithTotal({ order_total: 0, groups: [] })).toEqual({ order_total: 0, groups: [] });
    expect(parseSalesReportWithTotal({ order_total: 1, groups: [group({ total_cost: 12, total_profit: 8.01, margin_pct: 40 })] })).not.toBeNull();
  });

  it.each([
    ['null', null],
    ['an array', []],
    ['no total', { groups: [] }],
    ['a text total', { order_total: '1', groups: [] }],
    ['a negative total', { order_total: -1, groups: [] }],
    ['a fractional total', { order_total: 1.5, groups: [group()] }],
    ['no groups', { order_total: 0 }],
    ['a total with no groups', { order_total: 7, groups: [] }],
    ['a total above the summed groups', { order_total: 3, groups: [group(), group({ group_id: 'p2' })] }],
    ['a total below the biggest group', { order_total: 1, groups: [group({ order_count: 2 })] }],
    ['a group with no revenue', { order_total: 1, groups: [group({ total_revenue: undefined })] }],
    ['a group with text revenue', { order_total: 1, groups: [group({ total_revenue: '20' })] }],
    ['a group with a zero count', { order_total: 0, groups: [group({ order_count: 0 })] }],
    ['a group with no key', { order_total: 1, groups: [group({ group_key: null })] }],
    ['a group with no cost field', { order_total: 1, groups: [{ ...group(), total_cost: undefined }] }],
  ])('refuses %s', (_label, reply) => {
    expect(parseSalesReportWithTotal(reply)).toBeNull();
  });
});
