/**
 * Contract for 20270409100000_return_tax_change_credit (#2066). The behaviour is proven on the real schema by
 * scripts/smoke/prove-return-tax-change-real-schema.mjs; this pins the shape the proof relies on.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const MIGRATION = readFileSync('supabase/migrations/20270409100000_return_tax_change_credit.sql', 'utf8').replaceAll('\r\n', '\n');

function body(name: string): string {
  const start = MIGRATION.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  expect(start).toBeGreaterThan(0);
  const open = MIGRATION.indexOf('AS $function$', start);
  return MIGRATION.slice(open, MIGRATION.indexOf('$function$;', open + 13));
}

describe('20270409100000 return credit after a tax change', () => {


  it('a line from before this change keeps staging\'s refusal while a live invoice carries a tax or discount line', () => {
    for (const fn of ['_receive_return_intent_impl_20260812', '_issue_return_credit_intent_impl_20260812']) {
      const b = body(fn);
      const guard = b.indexOf("AND ri.priced_from = 'unrecorded'\n");
      expect(guard).toBeGreaterThan(b.indexOf('pg_advisory_xact_lock(hashtextextended(v_lock_order_item_id::text, 361))'));
      expect(b.slice(guard, guard + 900)).toContain('NOT s.share_mode AND lp.adjusted');
    }
  });
});
