/**
 * Contract for 20270317200000_bill_rest_minus_returns (X9). The behaviour is proven on the real schema by
 * scripts/smoke/prove-bill-rest-minus-returns-real-schema.mjs; this pins the shape the proof relies on.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const MIGRATION = readFileSync('supabase/migrations/20270317200000_bill_rest_minus_returns.sql', 'utf8');
const A2 = readFileSync('supabase/migrations/20270315170000_return_credit_invoice_line.sql', 'utf8');

function body(sql: string, name: string): string {
  const start = sql.indexOf(`FUNCTION public.${name}(`);
  expect(start).toBeGreaterThan(0);
  const open = sql.indexOf('AS $function$', start);
  return sql.slice(open, sql.indexOf('$function$;', open + 13));
}

describe('20270317200000 a return comes off the unbilled units first; Bill the rest subtracts it', () => {
  it('runs as one transaction after A2 and #2763, and pins the three A2 bodies it re-emits', () => {
    expect(MIGRATION).toContain('BILL_REST_MINUS_RETURNS_NOT_IN_TRANSACTION');
    expect(MIGRATION).toContain("'7f5c5cc4fe83876a30fb37b8f0acb113'");
    for (const md5 of ['f0e315c9b6ef753537cb73fa29293e8d', '12243b9e99278f14a9732a101e1e07e2', '719979267b8de23a4c7f4fb2a276cff0']) {
      expect(MIGRATION).toContain(`'${md5}'`);
    }
    expect(MIGRATION.match(/CREATE OR REPLACE FUNCTION/g)).toHaveLength(2);
    // create_invoice_for_unbilled_delivery reads the view; it is not re-emitted
    expect(MIGRATION).not.toMatch(/FUNCTION public\._create_invoice_for_unbilled_delivery/);
  });

  it('the allocator takes the units on no invoice first, then A2\'s posted lines; a pick is unchanged', () => {
    const b = body(MIGRATION, '_return_store_lot_allocation_20270315');
    const first = b.indexOf('_return_unbilled_first_20270317(');
    const alloc = b.indexOf('_return_line_lot_allocation_20270315(');
    expect(first).toBeGreaterThan(0);
    expect(alloc).toBeGreaterThan(first);
    expect(b).toContain('IF p_pick IS NULL THEN');
    expect(b).toContain('v_ri.quantity - v_unbilled_first, p_pick');
    expect(b).toContain('IF v_billed + v_unbilled_first < v_ri.quantity THEN');
  });

  it('a rep\'s limit is what the posted lines billed, counting other returns\' units on no invoice', () => {
    const b = body(MIGRATION, '_create_return_intent_impl_20260812');
    expect(b).toContain('_return_units_on_no_invoice_20270317(v_order_id, v_order_item.id, v_return_id)');
    expect(b).toContain('v_qty + v_held, nullif(v_item->>\'source_invoice_item_id\', \'\')::uuid) a), 0) < v_qty + v_held');
  });

  it('only received or credited returns come off Bill the rest (Q4); every live return holds units for the allocator', () => {
    const v = MIGRATION.slice(MIGRATION.indexOf('CREATE OR REPLACE VIEW public.delivery_billing_remainders'));
    expect(v).toContain("rr.status IN ('received', 'credited')");
    expect(v).toContain('ORDER BY b.completed_at DESC, b.delivery_id DESC');
    expect(body(MIGRATION, '_return_units_on_no_invoice_20270317')).toContain("rr.status NOT IN ('rejected', 'cancelled')");
  });

  it('a split payer, or a caller who cannot read every invoice of the sale, takes nothing off unbilled', () => {
    const b = body(MIGRATION, '_return_unbilled_first_20270317');
    expect(b).toContain('NOT public._return_share_only_20270317(p_order_id, p_customer_id)');
    expect(b).toContain("hidden.status IN ('draft', 'unposted', 'posted', 'overdue', 'paid')");
  });

  it('every re-emitted body is A2\'s plus only the (X9) hunks: exactly these A2 lines are replaced', () => {
    const replaced: Record<string, string[]> = {
      _create_return_intent_impl_20260812: [
        "    IF NOT public.is_admin() AND coalesce((SELECT sum(s.quantity) FROM public.return_item_sources s",
        "                                            WHERE s.return_item_id = v_return_item_id), 0) < v_qty THEN",
      ],
      _return_store_lot_allocation_20270315: [
        '  v_share_only := v_ri.customer_id IS DISTINCT FROM v_ri.order_customer_id',
        '    OR EXISTS (SELECT 1 FROM public.orders so WHERE so.id = v_ri.order_id AND COALESCE(so.needs_split_billing, false))',
        '    OR EXISTS (SELECT 1 FROM public.order_item_field_allocations oifa',
        '                 JOIN public.order_items alloc_oi ON alloc_oi.id = oifa.order_item_id',
        '                WHERE alloc_oi.order_id = v_ri.order_id)',
        '    OR EXISTS (SELECT 1 FROM public.split_invoice_provenance sp WHERE sp.order_id = v_ri.order_id);',
        '                                                      v_ri.quantity, p_pick) a;',
        '  IF v_billed < v_ri.quantity THEN',
      ],
      get_return_line_sources: [
        '         CASE WHEN v_memos_hidden THEN 0 ELSE coalesce(n.cents, 0) END::bigint',
      ],
    };
    for (const [fn, lines] of Object.entries(replaced)) {
      const ours = new Set(body(MIGRATION, fn).split('\n'));
      const missing = body(A2, fn).split('\n').filter((line) => line.trim() && !ours.has(line));
      expect(missing, fn).toEqual(lines);
    }
  });

  it('the helpers are private: no Data API role may call them', () => {
    for (const fn of ['_return_share_only_20270317(uuid, uuid)', '_return_units_on_no_invoice_20270317(uuid, uuid, uuid)',
      '_return_unbilled_first_20270317(uuid, uuid, uuid)']) {
      expect(MIGRATION).toContain(`REVOKE ALL ON FUNCTION public.${fn} FROM PUBLIC, anon, authenticated, service_role;`);
    }
    expect(MIGRATION).not.toMatch(/GRANT EXECUTE ON FUNCTION public\._return_/);
  });
});
