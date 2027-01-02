import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const lf = (path: string) => readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
const migrations = 'supabase/migrations';
const named = (suffix: string) => {
  const name = readdirSync(migrations).find(file => file.endsWith(suffix));
  if (!name) throw new Error(`${suffix} is missing`);
  return lf(join(migrations, name));
};
const migration = named('_quick_delivery_confirmed_price.sql');
const prior = named('_quick_delivery_roles.sql');
const recovery = lf('scripts/smoke/quick-delivery-confirmed-price-recovery.sql');

const WRAPPER = 'create_quick_delivery';
const IMPL = '_create_quick_delivery_intent_impl_20260802';
const STEP = '_create_quick_delivery_confirmed';
const SAVED = '_quick_delivery_saved_figures';
const PREVIEW = 'preview_quick_delivery';

/** The whole CREATE statement of one function, from its head to the end of its body. */
function definition(sql: string, fn: string): string {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${fn}(`);
  const open = sql.indexOf('AS $function$', start);
  const end = sql.indexOf('$function$;', open + 13);
  if (start < 0 || open < 0 || end < 0) throw new Error(`${fn} is missing`);
  return sql.slice(start, end);
}

/** The pin the files compare: the body plus the attributes, arguments and grants it expects. */
function pin(sql: string, fn: string, { definer = false, volatility = 'v', grantees = ['postgres'] } = {}): string {
  const text = definition(sql, fn);
  const args = text.slice(text.indexOf('(') + 1, text.indexOf(')\n RETURNS'));
  const grants = grantees.map(role => `${role}:EXECUTE:false:postgres`).join('\x1f');
  const body = text.slice(text.indexOf('AS $function$') + 13);
  return createHash('md5').update(`${body}|${definer}|false|${volatility}|false|postgres|search_path=public, pg_temp|${args}|${grants}`).digest('hex');
}

describe('quick delivery confirmed price migration', () => {
  // Text checks only; scripts/smoke/prove-quick-delivery-confirmed-price-real-schema.mjs runs the cases on the real schema.
  it('keeps the receipt rules: the public function changes only by the new input and how a found receipt is returned', () => {
    const secondLookup = `    RETURN public.${IMPL}(
      p_customer_id, p_items, p_driver_id, p_scheduled_date,
      p_delivery_notes, p_performed_by, p_idempotency_key, p_skip_invoice
    );
  END IF;
`;
    const receiptRead = `    -- The role again, after the wait on the key. Then the receipt just read is the answer: looking it up a second time
    -- could miss one that expired and was cleaned up meanwhile, and save a second delivery.
    IF NOT EXISTS (SELECT 1 FROM public.profiles
                    WHERE id = v_actor AND is_active = true AND role IN ('admin', 'sales_rep', 'office')) THEN
      RAISE EXCEPTION 'INSUFFICIENT_ROLE: only admins, office staff and sales reps can create quick deliveries';
    END IF;
    RETURN v_existing.result;
  END IF;
`;
    const undone = definition(migration, WRAPPER)
      .replace(receiptRead, secondLookup)
      .replace(', p_confirmed jsonb DEFAULT NULL::jsonb)', ')')
      .replace("  v_confirmed jsonb := NULLIF(p_confirmed, 'null'::jsonb);  -- null, in either form, means not sent\n", '')
      .replace('convert_to((jsonb_build_object(', 'convert_to(jsonb_build_object(')
      .replace(") || CASE WHEN v_confirmed IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('confirmed', v_confirmed) END)::text", ')::text')
      .replaceAll('p_skip_invoice, v_confirmed\n', 'p_skip_invoice\n')
      .replaceAll(STEP, IMPL);
    expect(undone).toBe(definition(prior, WRAPPER));
    // A found receipt never reaches the step that writes, so it can never save a second delivery.
    expect(definition(migration, WRAPPER)).not.toContain(IMPL);
    expect(definition(migration, WRAPPER).split(`public.${STEP}(`)).toHaveLength(3);
  });

  it('does not re-create the private step that writes the rows', () => {
    for (const sql of [migration, recovery]) expect(sql).not.toContain(`FUNCTION public.${IMPL}(p_customer_id`);
  });

  it('never names a cost, margin or profit in the preview or the saved figures', () => {
    for (const fn of [PREVIEW, SAVED]) expect(definition(migration, fn)).not.toMatch(/cost|margin|profit/i);
  });

  it('runs the preview, the save, the discount step and the comparison in that order', () => {
    const body = definition(migration, STEP);
    const order = [`public.${PREVIEW}(`, `public.${IMPL}(`, 'public._recompute_standing_discount_20261231(', `public.${SAVED}(`].map(text => body.indexOf(text));
    expect(order.every(at => at > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('refuses with one message that carries no amount, detail or hint, and never says nothing was saved', () => {
    const raises = [definition(migration, STEP), definition(recovery, STEP)].flatMap(body => body.match(/RAISE EXCEPTION[^;]*;/g) ?? []);
    expect(raises).toHaveLength(5);
    expect([...new Set(raises)]).toEqual([
      "RAISE EXCEPTION 'QUICK_DELIVERY_PRICE_CHANGED: the figures are not the ones that were confirmed. Check them and confirm again.';",
    ]);
  });

  it('keeps the line-price comparison in the recovery file, for both screens', () => {
    const body = definition(recovery, STEP);
    expect(body).toContain("c.line->'unit_price_cents'");
    expect(body).toContain("sent.item->'price_cents'");
    expect(recovery.match(/CREATE OR REPLACE FUNCTION/g)).toHaveLength(1);
    expect(recovery).not.toMatch(/^\s*(GRANT|REVOKE|ALTER|DROP)\b/m);
  });

  it('pins every definition as written', () => {
    const wrapper = pin(migration, WRAPPER, { definer: true, grantees: ['authenticated', 'postgres', 'service_role'] });
    const preview = pin(migration, PREVIEW, { volatility: 's', grantees: ['authenticated', 'postgres'] });
    const step = pin(migration, STEP);
    const saved = pin(migration, SAVED, { volatility: 's' });
    const recovered = pin(recovery, STEP);
    const create = migration.indexOf('CREATE OR REPLACE FUNCTION');
    const before = migration.slice(0, create);
    const after = migration.slice(migration.indexOf('DO $postflight$'));
    for (const md5 of [wrapper, preview, saved, recovered]) expect(before).toContain(`'${md5}'`);
    for (const md5 of [wrapper, preview, saved, step]) expect(after).toContain(`'${md5}'`);
    for (const md5 of [wrapper, preview, saved, step, recovered]) expect(recovery).toContain(`'${md5}'`);
    expect(before).not.toContain(step);
  });

  it('grants the two public functions and nothing else', () => {
    expect(migration.match(/^GRANT .*$/gm)).toEqual([
      'GRANT EXECUTE ON FUNCTION public.preview_quick_delivery(uuid, jsonb, boolean) TO authenticated;',
      'GRANT EXECUTE ON FUNCTION public.create_quick_delivery(uuid, jsonb, uuid, date, text, uuid, text, boolean, jsonb) TO authenticated, service_role;',
    ]);
    expect(migration.match(/^REVOKE ALL ON FUNCTION .* FROM PUBLIC, anon, authenticated, service_role;$/gm)).toHaveLength(4);
  });
});
