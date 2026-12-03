import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { sanitizeError } from '../lib/errorSanitizer';

const migration = (name: string) => readFileSync(`supabase/migrations/${name}.sql`, 'utf8').replace(/\r\n/g, '\n');

function expectBefore(sql: string, first: string, second: string) {
  expect(sql).toContain(first);
  expect(sql).toContain(second);
  expect(sql.indexOf(first)).toBeLessThan(sql.indexOf(second));
}

describe('stock and lot migration contracts', () => {
  it('#2950 requires an active admin before either receipt lookup', () => {
    const [wrapper, implementation] = migration('20270415120000_manual_inventory_add_admin_only')
      .split('CREATE OR REPLACE FUNCTION public._manual_inventory_add_replay_impl_20261015');
    const admin = "id = v_actor AND is_active = true AND role = 'admin'";
    expectBefore(wrapper, admin, 'public.check_idempotency_intent(');
    expectBefore(implementation, admin, "check_idempotency(p_idempotency_key, 'manual_inventory_add')");
    expect(implementation).not.toContain("'sales_rep'");
  });

  it('#2954 keeps count history and can distinguish retired adjustments from older unlinked lines', () => {
    const sql = migration('20270415120100_retire_stock_keep_cycle_count_history');
    expectBefore(sql, "SET LOCAL lock_timeout = '10s'", "AND confdeltype = 'a'");
    expectBefore(sql, "AND confdeltype = 'a'", 'ALTER TABLE public.cycle_count_items ADD COLUMN');
    expect(sql).toContain('FOREIGN KEY (inventory_id) REFERENCES public.inventory(id) ON DELETE SET NULL');
    expectBefore(sql, "c.status = 'in_progress'", 'DELETE FROM inventory');
    expect(sql).toContain("(to_jsonb(NEW) - 'inventory_id') = (to_jsonb(OLD) - 'inventory_id')");
    expectBefore(sql, "IF v_status IN ('completed', 'cancelled')", 'NEW.retired_inventory_id := OLD.inventory_id');
    expect(sql).toContain('WHERE id = OLD.cycle_count_id FOR UPDATE NOWAIT');
    expectBefore(sql, 'AND retired_inventory_id IS NOT NULL\n       AND is_counted AND variance <> 0', 'PERFORM public._reverse_completed_cycle_count_impl(');
  });

  it('#2954 shows the retirement reversal refusal through the Cycle Counts sanitizer', () => {
    const sql = migration('20270415120100_retire_stock_keep_cycle_count_history');
    const refusal = sql.match(/RAISE EXCEPTION '(This count includes[^']+)'/)?.[1];
    expect(sanitizeError({ code: 'P0001', message: refusal })).toBe(
      'This count includes an adjustment whose stock row is gone. The count cannot be reversed.',
    );
  });

  it('#2957 binds the expected balance and validates stock under the row lock before writing', () => {
    const [wrapper, implementation] = migration('20270415120200_reconcile_stock_checks_seen_quantity')
      .split('CREATE OR REPLACE FUNCTION public._reconcile_negative_inventory_replay_impl_20261015');
    expectBefore(wrapper, "jsonb_build_object('expected_current_quantity', p_expected_current_quantity)", 'public.check_idempotency_intent(');
    expectBefore(wrapper, "RETURN v_replay -> 'result'", "RAISE EXCEPTION 'STOCK_VERSION_REQUIRED:");
    expect(wrapper).toContain('p_expected_current_quantity text DEFAULT NULL');
    expectBefore(wrapper, 'FOR UPDATE;', 'v_current_quantity IS DISTINCT FROM p_expected_current_quantity::numeric');
    expectBefore(wrapper, 'RAISE EXCEPTION \'STOCK_CHANGED:', 'v_result := public._reconcile_negative_inventory_replay_impl_20261015(');
    expectBefore(implementation, 'public._assert_whole_item_quantity(v_inv.product_id, p_new_quantity)', 'UPDATE inventory');
  });

  it('#2951 locks the record and its lot links and refuses a stale replacement after checking for an exact retry', () => {
    const sql = migration('20270415120300_refuse_stale_application_lot_saves');
    expectBefore(sql, 'FROM public.application_records WHERE id = p_application_record_id FOR UPDATE;', 'public.check_idempotency_intent(');
    expectBefore(sql, "jsonb_build_object('expected_lots_version', p_expected_lots_version)", 'public.check_idempotency_intent(');
    expectBefore(sql, "RETURN v_replay -> 'result'", "RAISE EXCEPTION 'LOTS_VERSION_REQUIRED:");
    expectBefore(sql, 'ORDER BY r.id FOR KEY SHARE;', 'ORDER BY id FOR UPDATE');
    expectBefore(sql, 'ORDER BY id FOR UPDATE', 'v_current_version IS DISTINCT FROM p_expected_lots_version');
    expectBefore(sql, 'RAISE EXCEPTION \'LOTS_CHANGED:', 'v_result := public._set_application_record_lots_replay_impl_20261015(');
  });
});
