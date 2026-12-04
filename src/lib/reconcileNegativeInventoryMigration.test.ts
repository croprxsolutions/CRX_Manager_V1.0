import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const migrations = join(process.cwd(), 'supabase', 'migrations');
const readMigration = (file: string) => readFileSync(join(migrations, file), 'utf8').replaceAll('\r\n', '\n');
const candidates = readdirSync(migrations).filter((name) => name.endsWith('_reconcile_negative_inventory_expected_quantity.sql'));
const sql = readMigration(candidates[0]);
const wrapper = sql.split('$wrapper$')[1];
const impl = sql.split('$impl$')[1];
const bodyHash = (body: string) => createHash('md5').update(body).digest('hex');

describe('reconcile negative inventory migration (#2957)', () => {
  it('pins the old and new function bodies and replaces both old signatures', () => {
    expect(candidates).toHaveLength(1);
    const oldWrapper = readMigration('20261016140000_bind_stock_replay_receipts_batch2.sql')
      .split('CREATE FUNCTION public.reconcile_negative_inventory(')[1].split('$function$')[1];
    const oldImpl = readMigration('20270113100000_stock_checks_negative_onorder_chicago.sql')
      .split('CREATE OR REPLACE FUNCTION public._reconcile_negative_inventory_replay_impl_20261015(')[1].split('$function$')[1];
    const preflight = sql.split('$preflight$')[1];
    const postflight = sql.split('$postflight$')[1];
    expect(preflight).toContain(bodyHash(oldWrapper));
    expect(preflight).toContain(bodyHash(oldImpl));
    expect(postflight).toContain(bodyHash(wrapper));
    expect(postflight).toContain(bodyHash(impl));
    for (const name of ['reconcile_negative_inventory', '_reconcile_negative_inventory_replay_impl_20261015']) {
      expect(sql).toContain(`DROP FUNCTION public.${name}(uuid, numeric, text, uuid, text);`);
      expect(sql).toContain(`CREATE FUNCTION public.${name}(\n  p_inventory_id uuid,\n  p_new_quantity numeric,\n  p_expected_quantity numeric,`);
      expect(sql).toContain(`REVOKE ALL ON FUNCTION public.${name}(uuid, numeric, numeric, text, uuid, text)\n  FROM PUBLIC, anon, authenticated, service_role;`);
    }
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.reconcile_negative_inventory(uuid, numeric, numeric, text, uuid, text)\n  TO authenticated;');
  });

  it('keeps the receipt identity and checks the locked balance and whole-item count before any write', () => {
    expect(wrapper).toContain("'expected_quantity', trim_scale(p_expected_quantity)");
    expect(wrapper).toContain("public.check_idempotency_intent(p_idempotency_key, 'reconcile_negative_inventory'");
    expect(wrapper).toContain("public._bind_replay_receipt_20261015(p_idempotency_key, 'reconcile_negative_inventory'");
    expect(wrapper).toContain('IDEMPOTENCY_KEY_REQUIRED');
    expect(impl).toMatch(/RETURN v_existing;[\s\S]+FOR UPDATE;[\s\S]+p_expected_quantity IS NULL[\s\S]+quantity_available::float8 IS DISTINCT FROM p_expected_quantity::float8[\s\S]+Stock changed since you opened this \(now %\)\. Review the new balance and try again\.[\s\S]+PERFORM public\._assert_whole_item_quantity\(v_inv\.product_id, p_new_quantity\);[\s\S]+UPDATE public\.inventory[\s\S]+INSERT INTO public\.inventory_transactions/);
  });
});
