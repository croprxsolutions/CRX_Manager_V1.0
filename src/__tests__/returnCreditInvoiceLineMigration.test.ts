/**
 * Contract for 20270409110000_return_credit_invoice_line (A2). The behaviour is proven on the real schema by
 * scripts/smoke/prove-return-credit-invoice-line-real-schema.mjs; this pins the shape the proof relies on.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const MIGRATION = readFileSync('supabase/migrations/20270409110000_return_credit_invoice_line.sql', 'utf8');

function body(name: string): string {
  const start = MIGRATION.indexOf(`FUNCTION public.${name}(`);
  expect(start).toBeGreaterThan(0);
  const open = MIGRATION.indexOf('AS $function$', start);
  return MIGRATION.slice(open, MIGRATION.indexOf('$function$;', open + 13));
}

describe('20270409110000 a return credits the exact posted invoice line', () => {
  it('runs as one transaction, needs #2066 first, and pins the four bodies it re-emits', () => {
    expect(MIGRATION).toContain('RETURN_CREDIT_INVOICE_LINE_NOT_IN_TRANSACTION');
    expect(MIGRATION).toContain('must be applied first');
    for (const md5 of ['01b4a477ced99e9b8257b46714074160', '1e0bb863015fdab9c87f1fe778c54651',
      '9194e89d1892da9b1d7242bcbe5ba7a4', 'a1e3183c3b962501b810e64333313a7c']) {
      expect(MIGRATION).toContain(`'${md5}'`);
    }
    expect(MIGRATION.match(/CREATE OR REPLACE FUNCTION/g)).toHaveLength(4);
    // the tax ledger freeze (#2591) is not re-emitted
    expect(MIGRATION).not.toMatch(/FUNCTION public\._freeze_credit_sales_tax_20270109/);
  });

  it('keeps where a return is credited from out of the Data API (RLS on, read only)', () => {
    expect(MIGRATION).toContain('ALTER TABLE public.return_item_sources ENABLE ROW LEVEL SECURITY');
    expect(MIGRATION).toContain('REVOKE ALL ON public.return_item_sources FROM PUBLIC, anon, authenticated, service_role');
    expect(MIGRATION).toContain('GRANT SELECT ON public.return_item_sources TO authenticated, service_role');
  });

  it('create_return prices every line from its posted invoice lines, never the order price', () => {
    const b = body('_create_return_intent_impl_20260812');
    expect(b).toContain('_return_store_lot_allocation_20270315');
    expect(b).toContain("'invoice_lines'");
    expect(b).not.toContain('price_per_unit * 100');
    expect(b).toContain("nullif(v_item->>'source_invoice_item_id', '')::uuid");
  });

  for (const fn of ['_receive_return_intent_impl_20260812', '_issue_return_credit_intent_impl_20260812']) {
    it(`${fn}: prices and re-checks invoice-line lines under the line locks, before anything else`, () => {
      const b = body(fn);
      const lock = b.indexOf('pg_advisory_xact_lock(hashtextextended(v_lock_order_item_id::text, 361))');
      const price = b.indexOf('_return_price_from_invoice_lines_20270315(p_return_id');
      expect(lock).toBeGreaterThan(0);
      expect(price).toBeGreaterThan(lock);
      expect(b).toContain("ri.priced_from <> 'invoice_lines'");
    });
  }

  it('the credit memo writes one line per recorded invoice line with exactly its cents', () => {
    const b = body('_issue_return_credit_impl');
    expect(b).toContain('JOIN public.return_item_sources s ON s.return_item_id = rs.id');
    expect(b).toContain('COALESCE(-s.exact_cents');
    expect(b).toContain("WHERE rs.priced_from IS DISTINCT FROM 'invoice_lines'");
    // Sol r1 H6: the implementation itself (service_role can call it) re-checks under its own locks
    const lock = b.indexOf('pg_advisory_xact_lock(hashtextextended(v_lock_order_item_id::text, 361))');
    expect(b.indexOf("_return_price_from_invoice_lines_20270315(p_return_id, 'return_credit_issued')")).toBeGreaterThan(lock);
  });

  it('Sol r1: a part is capped at its own units, parts keep 4 places, a rep cannot return unbilled units', () => {
    expect(body('_return_lot_part_cents_20270315')).toContain('ceil(p_lot_cents * p_take / p_lot_qty)');
    expect(MIGRATION).toContain('quantity numeric(14,4) NOT NULL');
    expect(body('_create_return_intent_impl_20260812')).toContain("RAISE EXCEPTION 'RETURN_QUANTITY_EXCEEDS_BILLED_SHARE'");
    expect(body('_issue_return_credit_impl')).toContain('RETURN_NOTHING_TO_CREDIT');
  });

  it('Sol r2: create takes the line locks, the credit locks the return row first, $0 closes without a memo', () => {
    const create = body('_create_return_intent_impl_20260812');
    const lock = create.indexOf('pg_advisory_xact_lock(hashtextextended(v_return_item_id::text, 361))');
    expect(lock).toBeGreaterThan(0);
    expect(lock).toBeLessThan(create.indexOf('_return_store_lot_allocation_20270315('));
    expect(create).toContain("count(DISTINCT (item->>'order_item_id')::uuid)");
    const impl = body('_issue_return_credit_impl');
    const row = impl.indexOf('PERFORM 1 FROM public.returns WHERE id = p_return_id FOR UPDATE');
    expect(row).toBeGreaterThan(0);
    expect(row).toBeLessThan(impl.indexOf('pg_advisory_xact_lock(hashtextextended(v_lock_order_item_id::text, 361))'));
    expect(impl).toContain('IDEMPOTENCY_KEY_REUSED');
    const credit = body('_issue_return_credit_intent_impl_20260812');
    expect(credit).toContain("SET status = 'credited', credited_at = now(), credited_by = v_actor, total_credit_cents = 0");
    expect(credit.indexOf("SET status = 'credited'")).toBeLessThan(credit.indexOf('_issue_return_credit_impl(p_return_id'));
    // Sol r3 H1: billed units at $0 are refused before any $0 close
    expect(credit.indexOf('RETURN_CREDIT_BY_HAND')).toBeGreaterThan(0);
    expect(credit.indexOf('RETURN_CREDIT_BY_HAND')).toBeLessThan(credit.indexOf("SET status = 'credited'"));
  });

  it('Sol r3: recorded parts are checked for life first, then exactly after the line is priced again', () => {
    const helper = body('_return_price_from_invoice_lines_20270315');
    const first = helper.indexOf('_return_check_parts_20270315(p_return_id, false)');
    const store = helper.indexOf('_return_store_lot_allocation_20270315(v_line.id, NULL)');
    const last = helper.indexOf('_return_check_parts_20270315(p_return_id, true)');
    expect(first).toBeGreaterThan(0);
    expect(store).toBeGreaterThan(first);
    expect(last).toBeGreaterThan(store);
    expect(body('get_return_line_sources')).toContain('v_memos_hidden');
  });

  it('Sol r4: the preview masks hidden memo use, sources need the invoice, $0 close gated, lock order, replay actor', () => {
    const preview = body('get_return_line_sources');
    expect(preview).toContain('CASE WHEN v_memos_hidden THEN 0 ELSE x.used_qty END');
    expect(preview).toContain('CASE WHEN v_memos_hidden THEN 0 ELSE x.used_cents END');
    const policy = MIGRATION.slice(MIGRATION.indexOf('CREATE POLICY return_item_sources_select'),
      MIGRATION.indexOf('ALTER TABLE public.return_items DROP CONSTRAINT'));
    expect(policy).toContain('ii.id = return_item_sources.source_invoice_item_id');
    const credit = body('_issue_return_credit_intent_impl_20260812');
    const close = credit.indexOf("SET status = 'credited', credited_at = now()");
    expect(close).toBeGreaterThan(credit.indexOf('RETURN_CREDIT_BY_HAND'));
    expect(credit.slice(close, close + 600)).toContain("deleted_at IS NULL AND status = 'received'");
    expect(credit.slice(close, close + 600)).toContain('check_period_open(');
    const impl = body('_issue_return_credit_impl');
    const row = impl.indexOf('PERFORM 1 FROM public.returns WHERE id = p_return_id FOR UPDATE');
    const order = impl.indexOf('FROM public.orders o');
    expect(row).toBeGreaterThan(0);
    expect(order).toBeGreaterThan(row);
    expect(order).toBeLessThan(impl.indexOf('pg_advisory_xact_lock(hashtextextended(v_lock_order_item_id::text, 361))'));
    const actor = impl.indexOf('ACTOR_MISMATCH');
    expect(actor).toBeGreaterThan(0);
    expect(actor).toBeLessThan(impl.indexOf('this retry key was used for another return'));
    const role = impl.indexOf('INSUFFICIENT_ROLE');
    expect(role).toBeGreaterThan(0);
    expect(role).toBeLessThan(impl.indexOf('RETURN v_cached'));
  });

  it('Sol r4 #16: a failed preview read is kept as unknown on the Returns screen', () => {
    const page = readFileSync('src/pages/Returns.tsx', 'utf8');
    expect(page).toContain('sourcesResult.error ? null');
    expect(page).toContain('Credit preview unavailable');
  });

  it('one formula prices a part of a lot, and receive/credit re-check against it', () => {
    expect(body('_return_line_lot_allocation_20270315')).toContain('_return_lot_part_cents_20270315');
    expect(body('_return_check_parts_20270315')).toContain('_return_lot_part_cents_20270315');
    expect(body('_return_check_parts_20270315')).toContain('RETURN_SOURCE_LINE_CHANGED');
  });
});
