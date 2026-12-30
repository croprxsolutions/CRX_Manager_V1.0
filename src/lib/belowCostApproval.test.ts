import { describe, expect, it } from 'vitest';
import {
  createBelowCostReasonMemo,
  parseBelowCostApprovalError,
  reasonAsTyped,
  reasonBoundToShownList,
  sittingAfterSave,
  sittingReasonForOrder,
  sittingReasonForSave,
  stripBelowCostApprovalNote,
  withBelowCostReason,
  type BelowCostApprovalDetail,
  type BelowCostLine,
} from './belowCostApproval';

const detail = {
  operation: 'save_invoice',
  entity_type: 'invoice',
  entity_id: 'invoice-1',
  line_id: 'line-1',
  product_id: 'product-1',
  product_name: 'Atrazine 4L',
  unit_price_cents: 1050,
  locked_unit_cost_cents: 1225,
};
const parsed = { ...detail, zero_line_product_names: [], zero_lines: [], lines: [], more_count: 0, total_shortfall_cents: null, shown: null };

describe('parseBelowCostApprovalError', () => {
  it.each([
    ['BELOW_COST_CONTEXT_REQUIRED', 'context'],
    ['BELOW_COST_ADMIN_REQUIRED', 'admin'],
    ['BELOW_COST_REASON_REQUIRED', 'reason'],
  ] as const)('parses %s from a Supabase RPC error', (prefix, kind) => {
    expect(parseBelowCostApprovalError({
      code: 'P0001',
      message: `${prefix}:${JSON.stringify(detail)}`,
    })).toEqual({ kind, detail: parsed });
  });

  it('parses a thrown Error', () => {
    expect(parseBelowCostApprovalError(new Error(
      `BELOW_COST_REASON_REQUIRED:${JSON.stringify(detail)}`,
    ))).toEqual({ kind: 'reason', detail: parsed });
  });

  it('lists every $0 line a blend-ticket approval covers', () => {
    const zero = {
      ...detail, operation: 'create_invoice_from_blend_ticket', unit_price_cents: 0,
      zero_lines: [{ line_id: 'l1', product_name: 'Atrazine 4L' }, { line_id: 'l2', product_name: 'Roundup' }, { line_id: 'l3' }],
    };
    expect(parseBelowCostApprovalError({ message: `BELOW_COST_REASON_REQUIRED:${JSON.stringify(zero)}` })?.detail?.zero_line_product_names)
      .toEqual(['Atrazine 4L', 'Roundup']);
  });

  it('keeps the line and product id, kind and cost of each $0 line so the approval can name exactly those lines', () => {
    const zero = {
      ...detail, operation: 'create_invoice_from_blend_ticket', unit_price_cents: 0,
      zero_lines: [
        { line_id: 'l1', product_id: 'p1', product_name: 'Atrazine 4L', kind: 'grower_share', cost_cents: 500, basis: 'b1' },
        { line_id: 'l2' }, { product_id: 'p3' }, null,
        { line_id: 'l4', product_id: 'p4', cost_cents: 12.5 },
      ],
    };
    expect(parseBelowCostApprovalError({ message: `BELOW_COST_REASON_REQUIRED:${JSON.stringify(zero)}` })?.detail?.zero_lines)
      .toEqual([
        { line_id: 'l1', product_id: 'p1', product_name: 'Atrazine 4L', kind: 'grower_share', cost_cents: 500, basis: 'b1' },
        { line_id: 'l4', product_id: 'p4', product_name: null, kind: null, cost_cents: null, basis: null },
      ]);
  });

  it('keeps every listed below-cost line, the count beyond the list and the total', () => {
    const listed = {
      ...detail,
      lines: [
        { ...detail, quantity: 10, line_shortfall_cents: 1750, per: 'unit' },
        { product_name: 'Fee', unit_price_cents: 4000, locked_unit_cost_cents: 4500, quantity: 1, line_shortfall_cents: 500, per: 'line' },
        { product_name: 'No cost', unit_price_cents: 100, quantity: 1, line_shortfall_cents: 5 },
        { product_name: 'Huge', unit_price_cents: 100, locked_unit_cost_cents: 2 ** 53, quantity: 1, line_shortfall_cents: 2 ** 53 },
        null,
      ],
      line_count: 7,
      more_count: 5,
      total_shortfall_cents: 9999,
    };
    const result = parseBelowCostApprovalError({ message: `BELOW_COST_REASON_REQUIRED:${JSON.stringify(listed)}` })?.detail;
    expect(result?.lines).toEqual([
      { line_id: 'line-1', product_id: 'product-1', product_name: 'Atrazine 4L', unit_price_cents: 1050, locked_unit_cost_cents: 1225, quantity: 10, line_shortfall_cents: 1750, per: 'unit' },
      { line_id: null, product_id: null, product_name: 'Fee', unit_price_cents: 4000, locked_unit_cost_cents: 4500, quantity: 1, line_shortfall_cents: 500, per: 'line' },
    ]);
    expect(result?.more_count).toBe(8); // 5 beyond the list + 3 entries the screen cannot show exactly
    expect(result?.total_shortfall_cents).toBe(9999);
  });

  it('fails soft when the JSON detail is truncated or malformed', () => {
    expect(parseBelowCostApprovalError({
      message: 'BELOW_COST_REASON_REQUIRED:{"product_name":"Atrazine',
    })).toEqual({ kind: 'reason', detail: null });
  });

  it('keeps a 32-hex shown fingerprint and drops anything else (#2617)', () => {
    const shown = '0123456789abcdef0123456789abcdef';
    const parse = (value: unknown) => parseBelowCostApprovalError({
      message: `BELOW_COST_REASON_REQUIRED:${JSON.stringify({ ...detail, shown: value })}`,
    })?.detail?.shown;
    expect(parse(shown)).toBe(shown);
    expect(parse('ABC')).toBeNull();
    expect(parse(`${shown}] x`)).toBeNull();
    expect(parse(42)).toBeNull();
  });

  it('returns null for unrelated errors', () => {
    expect(parseBelowCostApprovalError({ message: 'QUOTE_STALE_WRITE' })).toBeNull();
    expect(parseBelowCostApprovalError(null)).toBeNull();
  });
});

describe('withBelowCostReason', () => {
  it('uses the exact wrapper-specific reason transport', () => {
    expect(withBelowCostReason('create_direct_order', { p_notes: 'Deliver south' }, ' price match '))
      .toEqual({ p_notes: 'Deliver south', p_below_cost_reason: ' price match ' });
    expect(withBelowCostReason('update_order_items', { p_items: [{ id: 'line-1' }] }, 'approved'))
      .toEqual({ p_items: [{ id: 'line-1', below_cost_reason: 'approved' }] });
    expect(withBelowCostReason('save_quote', { p_sections: [{ section_name: 'A' }] }, 'approved'))
      .toEqual({ p_sections: [{ section_name: 'A', below_cost_reason: 'approved' }] });
    expect(withBelowCostReason('duplicate_quote', { p_source_quote_id: 'quote-1' }, 'approved'))
      .toEqual({ p_source_quote_id: 'quote-1', p_below_cost_reason: 'approved' });
  });

  it('strips the internal order-note marker from customer output', () => {
    expect(stripBelowCostApprovalNote('Deliver south\nBelow-cost approved: price match'))
      .toBe('Deliver south');
  });
});

describe('reasonBoundToShownList (#2617)', () => {
  it('ends the reason with the shown marker only when the refusal carried one', () => {
    const shown = '0123456789abcdef0123456789abcdef';
    expect(reasonBoundToShownList('competitor match', { ...parsed, shown })).toBe(`competitor match [shown:${shown}]`);
    expect(reasonBoundToShownList('competitor match', parsed)).toBe('competitor match');
    expect(reasonBoundToShownList('competitor match', null)).toBe('competitor match');
  });
});

describe('order-note approval line (#2617, #2742)', () => {
  it('sends the marked reason in its own argument and never in the notes reps read', () => {
    const notes = 'Deliver Tuesday\nBelow-cost approved: old unmarked reason\nGate code 12\n  Below-cost approved: older still';
    const marked = 'new reason [shown:0123456789abcdef0123456789abcdef]';
    for (const operation of ['create_direct_order', 'bulk_import_order'] as const) {
      expect(withBelowCostReason(operation, { p_notes: notes }, marked))
        .toEqual({ p_notes: 'Deliver Tuesday\nGate code 12', p_below_cost_reason: marked });
    }
  });

  it('keeps the shown marker on every other transport', () => {
    const marked = 'ok [shown:0123456789abcdef0123456789abcdef]';
    expect(withBelowCostReason('create_rush_order', { p_items: [{ id: 'l1' }] }, marked).p_items)
      .toEqual([{ id: 'l1', below_cost_reason: marked }]);
  });

  it('treats a lone carriage return as a line end, as PostgreSQL does', () => {
    expect(stripBelowCostApprovalNote('Gate 12\rBelow-cost approved: stale\rCall first')).toBe('Gate 12\nCall first');
    expect(withBelowCostReason('bulk_import_order', { p_notes: 'Gate 12\r\nBelow-cost approved: stale' }, 'fresh'))
      .toEqual({ p_notes: 'Gate 12', p_below_cost_reason: 'fresh' });
  });

  it('drops an older approval line from the first send too, so it cannot approve before any prompt', () => {
    expect(withBelowCostReason('bulk_import_order', { p_notes: 'Gate 12\nBelow-cost approved: stale' }, null).p_notes)
      .toBe('Gate 12');
    const untouched = { p_notes: 'Gate 12' };
    expect(withBelowCostReason('create_direct_order', untouched, null)).toBe(untouched);
    expect(withBelowCostReason('save_invoice', { p_items: [] }, null)).toEqual({ p_items: [] });
  });

  it('leaves the notes empty when they held only an older approval line', () => {
    expect(withBelowCostReason('bulk_import_order', { p_notes: 'Below-cost approved: stale' }, 'fresh'))
      .toEqual({ p_notes: null, p_below_cost_reason: 'fresh' });
  });
});

describe('createBelowCostReasonMemo', () => {
  it('resends the reason approved under a key, so a retry matches the committed request', () => {
    const reasonFor = createBelowCostReasonMemo();
    const args = { p_notes: 'Deliver south', p_idempotency_key: 'k1' };
    // First attempt: no reason yet. The approved attempt carries one.
    expect(reasonFor('k1', null)).toBeNull();
    const approved = withBelowCostReason('create_direct_order', args, reasonFor('k1', 'Price match'));
    // A retry's first attempt (no fresh reason) sends the identical request.
    const retry = withBelowCostReason('create_direct_order', args, reasonFor('k1', null));
    expect(retry).toEqual(approved);
  });

  it('never applies one key\'s reason to another key', () => {
    const reasonFor = createBelowCostReasonMemo();
    reasonFor('k1', 'Price match');
    expect(reasonFor('k2', null)).toBeNull();
  });

  it('forgets a key\'s reason once that approval was refused or abandoned (#2617)', () => {
    const reasonFor = createBelowCostReasonMemo();
    reasonFor('k1', 'Price match');
    reasonFor('k2', 'Other');
    reasonFor.forget('k1');
    expect(reasonFor('k1', null)).toBeNull();
    expect(reasonFor('k2', null)).toBe('Other');
  });

  it('a fresh reason replaces the earlier one for its key', () => {
    const reasonFor = createBelowCostReasonMemo();
    reasonFor('k1', 'First');
    expect(reasonFor('k1', 'Second')).toBe('Second');
    expect(reasonFor('k1', null)).toBe('Second');
  });
});

describe('the reason typed once in a sitting (F7, Mason 2026-12-25)', () => {
  const scope = { quoteId: 'q1', customerId: 'c1', userId: 'admin1' };
  const line = (line_id: string | null, patch: Partial<BelowCostLine> = {}): BelowCostLine => ({
    line_id, product_id: 'p1', product_name: 'Roundup', unit_price_cents: 1000, locked_unit_cost_cents: 1200, quantity: 10,
    line_shortfall_cents: 2000, per: 'unit', ...patch,
  });
  const listed = (lines: BelowCostLine[], patch: Partial<BelowCostApprovalDetail> = {}): BelowCostApprovalDetail => ({
    ...parsed, lines, shown: 'a'.repeat(32), ...patch,
  });
  const saved = (id: string, patch: Partial<{ productId: string; price: number; units: number | null; isNew: boolean }> = {}) => ({
    id, productId: 'p1', price: 10, units: 10, isNew: false, ...patch,
  });
  const approve = (lines: BelowCostLine[], savedLines = lines.map((l) => saved(l.line_id!))) =>
    sittingAfterSave(scope, { reason: 'price match', detail: listed(lines), reused: null }, savedLines);
  const sitting = approve([line('l1')]);

  it('covers the same line at the same price and cost, for the same or fewer units', () => {
    expect(sittingReasonForSave(sitting, scope, listed([line('l1')]))).toBe('price match');
    expect(sittingReasonForSave(sitting, scope, listed([line('l1', { quantity: 9.5 })]))).toBe('price match');
  });

  it.each([
    ['more units', scope, listed([line('l1', { quantity: 10.0001 })])],
    ['a price one cent lower', scope, listed([line('l1', { unit_price_cents: 999 })])],
    ['a price one cent higher', scope, listed([line('l1', { unit_price_cents: 1001 })])],
    ['another cost', scope, listed([line('l1', { locked_unit_cost_cents: 1201 })])],
    ['another product on the line', scope, listed([line('l1', { product_id: 'p2' })])],
    ['another line with the same terms', scope, listed([line('l2')])],
    ['one covered line and one new one', scope, listed([line('l1'), line('l2')])],
    ['another customer', { ...scope, customerId: 'c2' }, listed([line('l1')])],
    ['another quote', { ...scope, quoteId: 'q2' }, listed([line('l1')])],
    ['another user', { ...scope, userId: 'admin2' }, listed([line('l1')])],
    ['a list with lines not shown', scope, listed([line('l1')], { more_count: 1 })],
    ['a list with no fingerprint', scope, listed([line('l1')], { shown: null })],
    ['a line the database did not name', scope, listed([line(null)])],
    ['no list', scope, listed([])],
    ['no detail', scope, null],
  ])('asks for %s', (_label, who, detail) => {
    expect(sittingReasonForSave(sitting, who, detail)).toBeNull();
    expect(sittingReasonForSave(null, who, detail)).toBeNull();
  });

  it('keeps only the lines of the last save, and the units first approved', () => {
    const both = approve([line('l1'), line('l2')]);
    const smaller = sittingAfterSave(scope, { reason: 'price match', detail: listed([line('l1', { quantity: 4 })]), reused: both }, [saved('l1'), saved('l2')]);
    expect(sittingReasonForSave(smaller, scope, listed([line('l1')]))).toBe('price match');
    expect(sittingReasonForSave(smaller, scope, listed([line('l2')]))).toBeNull();
    // A reason typed for four units covers four.
    const typedForFour = approve([line('l1', { quantity: 4 })]);
    expect(sittingReasonForSave(typedForFour, scope, listed([line('l1')]))).toBeNull();
    expect(sittingAfterSave(scope, null, [saved('l1')])).toBeNull();
  });

  it('names a line saved for the first time only when it is certain which one it is', () => {
    const covers = (state: ReturnType<typeof approve>, id: string) => sittingReasonForSave(state, scope, listed([line(id)])) !== null;
    // The refused try listed ids that were rolled back; the saved lines have new ones.
    const first = approve([line('gone-1'), line('gone-2')], [saved('n1', { isNew: true }), saved('n2', { isNew: true })]);
    expect([covers(first, 'n1'), covers(first, 'n2')]).toEqual([true, true]);
    // Two alike lines were saved but only one was below cost: neither is taken as approved.
    const unsure = approve([line('gone-1')], [saved('n1', { isNew: true }), saved('n2', { isNew: true })]);
    expect([covers(unsure, 'n1'), covers(unsure, 'n2')]).toEqual([false, false]);
    // Alike lines at two costs, or stored with other units: asked again.
    const costs = approve([line('gone-1'), line('gone-2', { locked_unit_cost_cents: 1300 })], [saved('n1', { isNew: true }), saved('n2', { isNew: true })]);
    expect(covers(costs, 'n1')).toBe(false);
    expect(covers(approve([line('gone-1')], [saved('n1', { isNew: true, units: 12 })]), 'n1')).toBe(false);
    // An older line with the same terms that was not listed is never the new one.
    const beside = approve([line('gone-1')], [saved('l9'), saved('n1', { isNew: true })]);
    expect([covers(beside, 'n1'), covers(beside, 'l9')]).toEqual([true, false]);
  });

  describe('for an order from the quote', () => {
    const order = (lines: BelowCostLine[], quoteLines = [saved('l1')], state = sitting, who = scope) =>
      sittingReasonForOrder(state, who, listed(lines), quoteLines);

    it('covers order lines of approved quote lines, up to the units approved together', () => {
      expect(order([line('o1')])).toBe('price match');
      const two = approve([line('l1'), line('l2')]);
      expect(order([line('o1'), line('o2')], [saved('l1'), saved('l2')], two)).toBe('price match');
      expect(order([line('o1'), line('o2', { quantity: 10.5 })], [saved('l1'), saved('l2')], two)).toBeNull();
      expect(order([line('o1', { quantity: 6 }), line('o2', { quantity: 6 })])).toBeNull();
    });

    it.each([
      ['another price', () => order([line('o1', { unit_price_cents: 900 })])],
      ['another cost', () => order([line('o1', { locked_unit_cost_cents: 1300 })])],
      ['another product', () => order([line('o1', { product_id: 'p2' })])],
      ['a quote line it could be that was not approved', () => order([line('o1')], [saved('l1'), saved('l2')])],
      ['another customer', () => order([line('o1')], undefined, undefined, { ...scope, customerId: 'c2' })],
      ['no sitting', () => order([line('o1')], undefined, null)],
    ])('asks for %s', (_label, reason) => { expect(reason()).toBeNull(); });
  });

  it('takes the marker off again, and nothing the admin typed', () => {
    const detailShown = listed([line('l1')]);
    expect(reasonAsTyped(reasonBoundToShownList('price match', detailShown), detailShown)).toBe('price match');
    expect(reasonAsTyped('price match', null)).toBe('price match');
  });
});
