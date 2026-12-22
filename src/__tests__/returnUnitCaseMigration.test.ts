/**
 * Contract for 20270430130000_return_unit_case. The behavior is proven on the real schema by
 * scripts/smoke/prove-return-unit-case-real-schema.mjs; this pins the shape the proof relies on: every exact unit
 * comparison between an invoice line and the order line (or the return line copied from it) in the return and credit
 * path goes through one helper, and nothing else about those functions is re-written.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const MIGRATION = readFileSync('supabase/migrations/20270430130000_return_unit_case.sql', 'utf8');
const HELPER = 'public._return_unit_same_20261221';

const FUNCTIONS: Record<string, number> = {
  _return_line_lots_20270315: 1,
  _return_line_lot_allocation_20270315: 1,
  _return_check_parts_20270315: 1,
  _return_customer_line_share: 1,
  _return_order_price_lot_price: 1,
  _return_store_lot_allocation_20270315: 1,
  _return_price_from_invoice_lines_20270315: 1,
  get_return_line_sources: 2,
  _create_return_intent_impl_20260812: 1,
  _receive_return_intent_impl_20260812: 1,
  _issue_return_credit_intent_impl_20260812: 1,
  _issue_return_credit_impl: 7,
  guard_return_credit_lineage: 2,
  guard_return_credit_source_recognition: 3,
};

function body(name: string): string {
  const start = MIGRATION.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  expect(start, `${name} is re-emitted`).toBeGreaterThan(0);
  const open = MIGRATION.indexOf('AS $function$', start);
  return MIGRATION.slice(open, MIGRATION.indexOf('$function$;', open + 13));
}

describe('20270430130000 the same unit spelled differently is one unit in the return path', () => {
  it('re-emits exactly the 14 return-path functions, each pinned by its live body in the preflight', () => {
    expect(MIGRATION.match(/CREATE OR REPLACE FUNCTION/g)).toHaveLength(Object.keys(FUNCTIONS).length);
    for (const name of Object.keys(FUNCTIONS)) expect(MIGRATION).toContain(`('${name}', '`);
    expect(MIGRATION.match(/^ {4}\('[a-z_0-9]+', '[0-9a-f]{32}'\)/gm)).toHaveLength(Object.keys(FUNCTIONS).length);
  });

  it('uses the helper for every invoice-line unit comparison and leaves none exact', () => {
    for (const [name, expected] of Object.entries(FUNCTIONS)) {
      const b = body(name);
      expect(b.split(`${HELPER}(`).length - 1, `${name} helper calls`).toBe(expected);
      // no exact invoice-line unit comparison is left (the order-vs-return-line checks on ri.unit are unchanged)
      expect(b, name).not.toMatch(/\b(?:ii|cl|di|pl|source_line|credit_line|existing_line|remainder)\.unit_size\s+IS\s+(?:NOT\s+)?DISTINCT\s+FROM/);
    }
  });

  it('defines the helpers over the existing unit remap, never converting a quantity, never NULL, and not callable by the app', () => {
    const start = MIGRATION.indexOf('CREATE FUNCTION public._return_unit_key_20261221(');
    const helper = MIGRATION.slice(start, MIGRATION.indexOf('REVOKE ALL ON FUNCTION public._return_unit_key', start));
    expect(helper).toContain('public._job_cost_unit_key(p_unit)');
    expect(helper).toContain("position('/' IN p_unit) > 0");
    expect(helper).toContain('per');
    expect(helper).toContain('IS NOT DISTINCT FROM');
    expect(helper).not.toMatch(/field_app_priced_quantity|convert_to_gl_lb|unit_conversions|SECURITY DEFINER/);
    expect(MIGRATION).toContain('REVOKE ALL ON FUNCTION public._return_unit_same_20261221(text, text) FROM PUBLIC, anon, authenticated, service_role;');
    expect(MIGRATION).not.toMatch(/GRANT EXECUTE ON FUNCTION public\._return_unit_/);
  });

  it('groups the recognized-cost ceiling by canonical unit and joins it exactly, so one order line billed under two spellings still credits', () => {
    const b = body('_issue_return_credit_impl');
    expect(b.match(/_return_unit_key_20261221\(/g)).toHaveLength(4);
    expect(b).toContain('AND s.unit_size IS NOT DISTINCT FROM r.unit_size');
  });
});
