import { describe, expect, it } from 'vitest';
import type { Product } from '../types';
import {
  SECTION_NAME_SUGGESTIONS, appendSection, copySection, fillBlankAcres, moveBlockedReason, moveSection, parseSectionAcres,
  passPerAcre, sectionCopyName,
} from './quoteSectionPasses';

const line = (over: Record<string, unknown> = {}) => ({
  _key: 'i1',
  id: 'row-1',
  product_id: 'p1',
  sort_order: 1,
  notes: 'Apply early',
  price_per_unit: 10,
  price_override: 12 as number | null,
  current_cost: 6,
  quoted_cost: { rowId: 'row-1', productId: 'p1', cost: 5 },
  use_todays_price: true,
  grower_confirmed_cents: 1200,
  suggested_rate: '32 oz',
  actual_rate: 24,
  rate_unit: 'oz',
  oz_per_acre: 24,
  price_per_acre: 1.88,
  acres: 120 as number | null,
  acres_source: 'field' as 'field' | 'typed' | undefined,
  acres_prefill: 'field_changed' as string | undefined,
  acres_confirmed: true as boolean | undefined,
  total_units_needed: 22.5 as number | null,
  unit_size: '2.5 gal',
  profit: 1,
  total_price: 225,
  net_margin: 0.1,
  calc_mode: 'rate_acres' as 'rate_acres' | 'units_direct',
  price_unit: 'gal',
  ...over,
});

const section = (over: Record<string, unknown> = {}) => ({
  _key: 's1',
  id: 'sec-1',
  section_name: 'Pre-emerge corn',
  sort_order: 1,
  section_notes: 'Before planting',
  section_header_notes: 'Header',
  needed_by_date: '2027-04-01',
  field_id: 'f1',
  timing: 'pre_plant',
  confidence: 'firm' as string | null,
  confidence_set_at_switch_on: true,
  confidence_reviewed: true,
  confidence_loaded: 'firm' as string | null,
  items: [line(), line({ _key: 'i2', id: 'row-2', product_id: '' }), line({ _key: 'i3', id: 'row-3', product_id: 'p3', calc_mode: 'units_direct', total_units_needed: 7 })],
  ...over,
});

let n = 0;
const keys = () => `_new${++n}`;

describe('section name suggestions', () => {
  it('lists the nine agreed names', () => {
    expect(SECTION_NAME_SUGGESTIONS).toEqual(['Burndown', 'Pre-emerge corn', 'Post-emerge corn', 'Pre-emerge soybean',
      'Post-emerge soybean', 'Fungicide corn', 'Fungicide soybean', 'Side dress', 'Seed treatment']);
  });
});

describe('copySection', () => {
  it('names the copy, blank names included', () => {
    expect(sectionCopyName('Burndown')).toBe('Burndown (copy)');
    expect(sectionCopyName('  ')).toBe('Untitled section (copy)');
  });

  it('keeps what the rep entered and drops saved ids, level, tag, review, manual price and recorded cost', () => {
    n = 0;
    const source = section();
    const copy = copySection(source, keys);
    expect(copy._key).toBe('_new3');
    expect(copy).not.toHaveProperty('id');
    expect(copy.confidence).toBeNull();
    expect(copy).not.toHaveProperty('confidence_set_at_switch_on');
    expect(copy).not.toHaveProperty('confidence_reviewed');
    expect(copy).not.toHaveProperty('confidence_loaded');
    expect(copy).toMatchObject({ section_name: 'Pre-emerge corn (copy)', timing: 'pre_plant', needed_by_date: '2027-04-01',
      field_id: 'f1', section_notes: 'Before planting', section_header_notes: 'Header' });
    // The no-product line is never saved, so it is not copied.
    expect(copy.items.map((i) => i._key)).toEqual(['_new1', '_new2']);
    expect(copy.items.map((i) => i.sort_order)).toEqual([1, 2]);
    const [first, typedQty] = copy.items;
    for (const item of copy.items) {
      expect(item).not.toHaveProperty('id');
      expect(item).not.toHaveProperty('quoted_cost');
      expect(item).not.toHaveProperty('use_todays_price');
      expect(item).not.toHaveProperty('grower_confirmed_cents');
      expect(item.price_override).toBeNull();
    }
    expect(first).toMatchObject({ product_id: 'p1', actual_rate: 24, rate_unit: 'oz', suggested_rate: '32 oz', unit_size: '2.5 gal',
      price_unit: 'gal', notes: 'Apply early', acres: 120, acres_source: 'field', acres_prefill: 'field_changed', acres_confirmed: true });
    expect(typedQty).toMatchObject({ calc_mode: 'units_direct', total_units_needed: 7 });
    // The source is untouched.
    expect(source.items[0].id).toBe('row-1');
    expect(source.confidence).toBe('firm');
  });

  it('appends last and renumbers 1..n', () => {
    const out = appendSection([{ _key: 'a', sort_order: 1 }, { _key: 'b', sort_order: 1 }], { _key: 'c', sort_order: 9 });
    expect(out.map((s) => [s._key, s.sort_order])).toEqual([['a', 1], ['b', 2], ['c', 3]]);
  });

  it('two copies get distinct keys', () => {
    const a = copySection(section(), keys);
    const b = copySection(section(), keys);
    expect(a._key).not.toBe(b._key);
    expect(new Set([...a.items, ...b.items].map((i) => i._key)).size).toBe(4);
  });
});

describe('moving sections', () => {
  const secs = [
    { _key: 'a', sort_order: 1, job: false },
    { _key: 'b', sort_order: 1, job: false },
    { _key: 'c', sort_order: 2, job: true },
    { _key: 'd', sort_order: 3, job: false },
  ];
  const live = (s: { job: boolean }) => s.job;

  it('swaps neighbours and renumbers tied orders 1..n', () => {
    expect(moveSection(secs, 'b', 'up').map((s) => [s._key, s.sort_order])).toEqual([['b', 1], ['a', 2], ['c', 3], ['d', 4]]);
    expect(moveSection(secs, 'a', 'up')).toBe(secs);
  });

  it('allows two unlocked sections on the same side of a live job', () => {
    expect(moveBlockedReason(secs, 'a', 'down', live)).toBeNull();
    expect(moveBlockedReason(secs, 'b', 'up', live)).toBeNull();
  });

  it('blocks the ends, a live-job section and moving past one', () => {
    expect(moveBlockedReason(secs, 'a', 'up', live)).toBe('Already the first section.');
    expect(moveBlockedReason(secs, 'd', 'down', live)).toBe('Already the last section.');
    expect(moveBlockedReason(secs, 'c', 'up', live)).toBe('A section with a scheduled job keeps its place.');
    expect(moveBlockedReason(secs, 'b', 'down', live)).toBe('Cannot move past a section with a scheduled job.');
    expect(moveBlockedReason(secs, 'd', 'up', live)).toBe('Cannot move past a section with a scheduled job.');
  });

  it('a one-section quote says so', () => {
    expect(moveBlockedReason([secs[0]], 'a', 'down', live)).toBe('This is the only section.');
  });

  it('a cancelled job (not live) does not block', () => {
    expect(moveBlockedReason(secs, 'd', 'up', () => false)).toBeNull();
  });

  it('on a sent quote, two passes sharing a product keep their order; others still move', () => {
    const passes = [
      { _key: 'x', items: [{ product_id: 'p1' }, { product_id: null }] },
      { _key: 'y', items: [{ product_id: 'p1' }] },
      { _key: 'z', items: [{ product_id: 'p2' }] },
    ];
    const none = () => false;
    expect(moveBlockedReason(passes, 'x', 'down', none, true)).toBe('On a sent quote, passes with the same product keep their order.');
    expect(moveBlockedReason(passes, 'y', 'up', none, true)).toBe('On a sent quote, passes with the same product keep their order.');
    expect(moveBlockedReason(passes, 'y', 'down', none, true)).toBeNull();
    // A draft that was never sent has no sent price to protect.
    expect(moveBlockedReason(passes, 'x', 'down', none, false)).toBeNull();
  });
});

describe('section acres fill', () => {
  const items = [
    line({ _key: 'blank', acres: null, acres_source: undefined, acres_prefill: undefined }),
    line({ _key: 'zero', acres: 0 }),
    line({ _key: 'typed', acres: 80, acres_source: 'typed', acres_prefill: undefined }),
    line({ _key: 'qty', acres: null, calc_mode: 'units_direct', total_units_needed: 7 }),
    line({ _key: 'empty', product_id: '', acres: null }),
  ];

  it('fills blank and 0 product lines only, as typed, without a check hint', () => {
    const { items: out, changed } = fillBlankAcres(items, 120, new Map());
    expect(changed).toEqual(['blank', 'zero', 'qty']);
    const by = Object.fromEntries(out.map((i) => [i._key, i]));
    expect(by.blank).toMatchObject({ acres: 120, acres_source: 'typed', acres_prefill: undefined, acres_confirmed: undefined });
    expect(by.zero.acres).toBe(120);
    expect(by.typed).toBe(items[2]);
    expect(by.qty).toMatchObject({ acres: 120, calc_mode: 'units_direct', total_units_needed: 7 });
    expect(by.empty).toBe(items[4]);
  });

  it('refills lines the box filled, never a line the rep changed since', () => {
    const first = fillBlankAcres(items, 1200, new Map());
    const filled = new Map(first.changed.map((k) => [k, 1200]));
    const edited = first.items.map((i) => (i._key === 'zero' ? { ...i, acres: 90 } : i));
    const second = fillBlankAcres(edited, 100, filled);
    expect(second.changed).toEqual(['blank', 'qty']);
    expect(second.items.find((i) => i._key === 'zero')?.acres).toBe(90);
    expect(second.items.find((i) => i._key === 'typed')?.acres).toBe(80);
  });

  it('parses like the line Acres box and refuses anything but a number > 0', () => {
    expect(parseSectionAcres('120')).toBe(120);
    expect(parseSectionAcres('12.5')).toBe(12.5);
    for (const bad of ['', '0', '-4', 'abc']) expect(parseSectionAcres(bad)).toBeNull();
  });
});

describe('pass $/acre', () => {
  const priced = (over: Record<string, unknown>) => line({ product: undefined as Product | undefined, ...over });
  const none = () => false;

  it('divides the exact-cents total once, half away from zero', () => {
    expect(passPerAcre([priced({ acres: 100, total_price: 1000.01 }), priced({ acres: 100, total_price: 234.55 })], none))
      .toEqual({ kind: 'per_acre', dollars: 12.35 });
    expect(passPerAcre([priced({ acres: 8, total_price: 1 })], none)).toEqual({ kind: 'per_acre', dollars: 0.13 });
    // A float trap: 2.01 / 2 is 1.0049999... in binary, so plain Math.round gives 1.00.
    expect(passPerAcre([priced({ acres: 2, total_price: 2.01 })], none)).toEqual({ kind: 'per_acre', dollars: 1.01 });
    // Summed in cents, not floats: 0.1 + 0.2 + 0.7 is exactly 1.00.
    expect(passPerAcre([0.1, 0.2, 0.7].map((total_price) => priced({ acres: 1, total_price })), none)).toEqual({ kind: 'per_acre', dollars: 1 });
  });

  it('counts a $0 line and ignores lines with no product', () => {
    expect(passPerAcre([priced({ acres: 10, total_price: 50 }), priced({ acres: 10, total_price: 0 }),
      priced({ product_id: '', acres: null, total_price: 0 })], none)).toEqual({ kind: 'per_acre', dollars: 5 });
  });

  it('shows mixed acres, or nothing for blank acres, a missing price or no lines', () => {
    expect(passPerAcre([priced({ acres: 100 }), priced({ acres: 90 })], none)).toEqual({ kind: 'mixed' });
    expect(passPerAcre([priced({ acres: 100 }), priced({ acres: null })], none)).toBeNull();
    expect(passPerAcre([priced({ acres: 100 }), priced({ acres: 0 })], none)).toBeNull();
    expect(passPerAcre([priced({ acres: 100, _key: 'x' })], (i) => i._key === 'x')).toBeNull();
    expect(passPerAcre([priced({ product_id: '' })], none)).toBeNull();
    expect(passPerAcre([priced({ acres: Infinity })], none)).toBeNull();
    // Unequal acres say "mixed" before a missing price is considered.
    expect(passPerAcre([priced({ acres: 100, _key: 'x' }), priced({ acres: 90 })], (i) => i._key === 'x')).toEqual({ kind: 'mixed' });
  });

  it('never uses cost', () => {
    const a = passPerAcre([priced({ acres: 10, total_price: 100, current_cost: 1 })], none);
    const b = passPerAcre([priced({ acres: 10, total_price: 100, current_cost: 999 })], none);
    expect(a).toEqual(b);
  });
});
