import { describe, expect, it } from 'vitest';
import {
  createBelowCostReasonMemo,
  parseBelowCostApprovalError,
  reasonBoundToShownList,
  stripBelowCostApprovalNote,
  withBelowCostReason,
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
      { product_name: 'Atrazine 4L', unit_price_cents: 1050, locked_unit_cost_cents: 1225, quantity: 10, line_shortfall_cents: 1750, per: 'unit' },
      { product_name: 'Fee', unit_price_cents: 4000, locked_unit_cost_cents: 4500, quantity: 1, line_shortfall_cents: 500, per: 'line' },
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
      .toEqual({ p_notes: 'Deliver south\nBelow-cost approved: price match' });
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

describe('order-note approval line (#2617, contract item 21)', () => {
  it('replaces every older approval line, so the database reads only the fresh one', () => {
    const notes = 'Deliver Tuesday\nBelow-cost approved: old unmarked reason\nGate code 12\n  Below-cost approved: older still';
    const sent = withBelowCostReason('create_direct_order', { p_notes: notes }, 'new reason [shown:0123456789abcdef0123456789abcdef]');
    // The fingerprint never goes into notes reps can read (Sol round 1): these two paths stay unbound.
    expect(sent.p_notes).toBe('Deliver Tuesday\nGate code 12\nBelow-cost approved: new reason');
    const lines = sent.p_notes.split('\n').filter((line) => line.trimStart().startsWith('Below-cost approved:'));
    expect(lines).toHaveLength(1);
  });

  it('keeps the shown marker on every other transport', () => {
    const marked = 'ok [shown:0123456789abcdef0123456789abcdef]';
    expect(withBelowCostReason('create_rush_order', { p_items: [{ id: 'l1' }] }, marked).p_items)
      .toEqual([{ id: 'l1', below_cost_reason: marked }]);
  });

  it('treats a lone carriage return as a line end, as PostgreSQL does', () => {
    expect(stripBelowCostApprovalNote('Gate 12\rBelow-cost approved: stale\rCall first')).toBe('Gate 12\nCall first');
    expect(withBelowCostReason('bulk_import_order', { p_notes: 'Gate 12\r\nBelow-cost approved: stale' }, 'fresh').p_notes)
      .toBe('Gate 12\nBelow-cost approved: fresh');
  });

  it('drops an older approval line from the first send too, so it cannot approve before any prompt', () => {
    expect(withBelowCostReason('bulk_import_order', { p_notes: 'Gate 12\nBelow-cost approved: stale' }, null).p_notes)
      .toBe('Gate 12');
    const untouched = { p_notes: 'Gate 12' };
    expect(withBelowCostReason('create_direct_order', untouched, null)).toBe(untouched);
    expect(withBelowCostReason('save_invoice', { p_items: [] }, null)).toEqual({ p_items: [] });
  });

  it('writes only the approval line when the notes held nothing else', () => {
    expect(withBelowCostReason('bulk_import_order', { p_notes: 'Below-cost approved: stale' }, 'fresh').p_notes)
      .toBe('Below-cost approved: fresh');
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
