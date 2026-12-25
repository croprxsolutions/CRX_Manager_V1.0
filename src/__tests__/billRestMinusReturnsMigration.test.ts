/**
 * Contract for 20270409120000_bill_rest_minus_returns (X9). The behaviour is proven on the real schema by
 * scripts/smoke/prove-bill-rest-minus-returns-real-schema.mjs; this pins the shape the proof relies on.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const MIGRATION = readFileSync('supabase/migrations/20270409120000_bill_rest_minus_returns.sql', 'utf8').replaceAll('\r\n', '\n');
const A2 = readFileSync('supabase/migrations/20270409110000_return_credit_invoice_line.sql', 'utf8').replaceAll('\r\n', '\n');
const M8 = readFileSync('supabase/migrations/20270405130000_m8_office_role.sql', 'utf8').replaceAll('\r\n', '\n');
const CAP = readFileSync('supabase/migrations/20261029160000_cap_order_invoices_at_delivered.sql', 'utf8').replaceAll('\r\n', '\n');

function body(sql: string, name: string): string {
  const start = sql.indexOf(`FUNCTION public.${name}(`);
  expect(start).toBeGreaterThan(0);
  const open = sql.indexOf('AS $function$', start);
  return sql.slice(open, sql.indexOf('$function$;', open + 13));
}

describe('20270409120000 a return comes off the unbilled units first; Bill the rest subtracts it', () => {
  it('every re-emitted body is A2\'s plus only the (X9) hunks: exactly these A2 lines are replaced', () => {
    const replaced: Record<string, [string, string[]]> = {
      _create_return_intent_impl_20260812: [A2, [
        "    IF NOT public.is_admin() AND coalesce((SELECT sum(s.quantity) FROM public.return_item_sources s",
        "                                            WHERE s.return_item_id = v_return_item_id), 0) < v_qty THEN",
      ]],
      _return_store_lot_allocation_20270315: [A2, [
        '  v_share_only := v_ri.customer_id IS DISTINCT FROM v_ri.order_customer_id',
        '    OR EXISTS (SELECT 1 FROM public.orders so WHERE so.id = v_ri.order_id AND COALESCE(so.needs_split_billing, false))',
        '    OR EXISTS (SELECT 1 FROM public.order_item_field_allocations oifa',
        '                 JOIN public.order_items alloc_oi ON alloc_oi.id = oifa.order_item_id',
        '                WHERE alloc_oi.order_id = v_ri.order_id)',
        '    OR EXISTS (SELECT 1 FROM public.split_invoice_provenance sp WHERE sp.order_id = v_ri.order_id);',
        '                                                      v_ri.quantity, p_pick) a;',
        '  IF v_billed < v_ri.quantity THEN',
        '        JOIN public.order_items oi ON oi.id = di.order_item_id',
        '       WHERE di.order_item_id = v_ri.order_item_id AND di.quantity > 0',
        '         -- (Sol r1 M12) only a draft line of this product in this unit can ever back the credit',
        "         AND di.product_id = oi.product_id AND di.unit_size IS NOT DISTINCT FROM coalesce(oi.unit_size, 'ea')",
        '    -- Units on no invoice of this sale get no credit (Taha, 27 Nov): Bill the rest takes them off what is still owed (X9).',
      ]],
      get_return_line_sources: [A2, [
        '         CASE WHEN v_memos_hidden THEN 0 ELSE coalesce(n.cents, 0) END::bigint',
      ]],
      _return_price_from_invoice_lines_20270315: [A2, [
        "          AND (ri.priced_from = 'order_price'",
        "               OR (ri.priced_from = 'invoice_lines'",
        "                   AND coalesce((SELECT sum(s.quantity) FROM public.return_item_sources s WHERE s.return_item_id = ri.id), 0)",
        "                       < ri.quantity)))",
        "       AND (ri.priced_from = 'order_price'",
        "            OR (ri.priced_from = 'invoice_lines'",
        "                AND coalesce((SELECT sum(s.quantity) FROM public.return_item_sources s WHERE s.return_item_id = ri.id), 0)",
        "                    < ri.quantity))",
        "       AND (ri.priced_from = 'order_price'",
        "            OR (ri.priced_from = 'invoice_lines'",
        "                AND coalesce((SELECT sum(s.quantity) FROM public.return_item_sources s WHERE s.return_item_id = ri.id), 0)",
        "                    < ri.quantity))",
        '  -- the whole line is priced again, oldest first, from live lines only.',
      ]],
      _order_invoice_overbilling: [CAP, [
        'DECLARE v_bad record;',
        '             WHERE a.order_item_id = b.order_item_id AND a.product_id = b.product_id) AS allowed_qty',
        '             WHERE a.product_id = b.product_id) AS allowed_qty',
        "    RETURN format('Product billing totals %s units; completed deliveries allow %s. Refresh the invoice and bill only delivered goods.',",
      ]],
      _create_invoice_for_unbilled_delivery_impl_20260718: [M8, [
        '      oi.price_per_unit, oi.cost_per_unit, oi.product_name AS oi_product_name, p.product_name AS p_name',
        "  IF NOT public.is_billing_staff() THEN RAISE EXCEPTION 'Admin access required to create an invoice for a delivery'; END IF;",
      ]],
    };
    for (const [fn, [source, lines]] of Object.entries(replaced)) {
      const ours = new Set(body(MIGRATION, fn).split('\n'));
      const missing = body(source, fn).split('\n').filter((line) => line.trim() && !ours.has(line));
      expect([...missing].sort(), fn).toEqual([...lines].sort());
    }
  });
});
