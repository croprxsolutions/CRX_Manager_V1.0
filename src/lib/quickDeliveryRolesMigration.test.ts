import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const lf = (path: string) => readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
const migrations = 'supabase/migrations';
const name = readdirSync(migrations).find(file => file.endsWith('_quick_delivery_roles.sql'));
if (!name) throw new Error('Quick delivery roles migration is missing');
const migration = lf(join(migrations, name));
const reverse = lf('scripts/smoke/quick-delivery-roles-reverse.sql');
const prior = lf(join(migrations, '20270405130000_m8_office_role.sql'));

const WRAPPER = 'create_quick_delivery';
const IMPL = '_create_quick_delivery_intent_impl_20260802';

/** The whole CREATE statement of one function, from its head to the end of its body. */
function definition(sql: string, fn: string): string {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${fn}(`);
  const open = sql.indexOf('AS $function$', start);
  const end = sql.indexOf('$function$;', open + 13);
  if (start < 0 || open < 0 || end < 0) throw new Error(`${fn} is missing`);
  return sql.slice(start, end);
}

/** The lines one text drops (-) and adds (+) against another, in order. */
function changedLines(before: string, after: string): string[] {
  const a = before.split('\n');
  const b = after.split('\n');
  const common = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) {
    common[i][j] = a[i] === b[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
  }
  const out: string[] = [];
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    if (i < a.length && j < b.length && a[i] === b[j]) { i++; j++; }
    else if (i < a.length && (j === b.length || common[i + 1][j] >= common[i][j + 1])) out.push(`-${a[i++]}`);
    else out.push(`+${b[j++]}`);
  }
  return out;
}

/** The pin the migration compares: the body plus the attributes, arguments and grants it expects. */
function pin(sql: string, fn: string, grantees: string[]): string {
  const text = definition(sql, fn);
  const args = text.slice(text.indexOf('(') + 1, text.indexOf(')\n RETURNS'));
  const grants = grantees.map(role => `${role}:EXECUTE:false:postgres`).join('\x1f');
  const body = text.slice(text.indexOf('AS $function$') + 13);
  return createHash('md5').update(`${body}|true|false|v|false|postgres|search_path=public, pg_temp|${args}|${grants}`).digest('hex');
}

describe('quick delivery roles migration', () => {
  // Text checks only; scripts/smoke/prove-quick-delivery-roles-real-schema.mjs runs the cases on the real schema.
  it('admits the same roles as the Quick Delivery button, in both functions', () => {
    const page = lf('src/pages/Deliveries.tsx');
    const button = /const canQuickDeliver = ([^;]+);/.exec(page)?.[1] ?? '';
    const onScreen = [...button.matchAll(/role === '([a-z_]+)'/g)].map(m => m[1]).sort();
    expect(onScreen).toEqual(['admin', 'office', 'sales_rep']);

    for (const [fn, list] of [[WRAPPER, /AND role IN \(([^)]+)\);/], [IMPL, /v_actor_role NOT IN \(([^)]+)\) THEN/]] as const) {
      const roles = list.exec(definition(migration, fn))?.[1] ?? '';
      expect([...roles.matchAll(/'([a-z_]+)'/g)].map(m => m[1]).sort()).toEqual(onScreen);
    }
  });

  it('checks the role before it reads a saved receipt', () => {
    const body = definition(migration, WRAPPER);
    const role = body.indexOf("RAISE EXCEPTION 'INSUFFICIENT_ROLE'");
    expect(role).toBeGreaterThan(-1);
    expect(role).toBeLessThan(body.indexOf('public.idempotency_keys\n'));
    expect(role).toBeLessThan(body.indexOf('pg_advisory_xact_lock'));
  });

  it('changes only the role rule and its message; the reverse file restores the prior definitions exactly', () => {
    for (const fn of [WRAPPER, IMPL]) expect(definition(reverse, fn)).toBe(definition(prior, fn));

    const before = definition(prior, IMPL).split('\n');
    const after = definition(migration, IMPL).split('\n');
    expect(after).toHaveLength(before.length);
    expect(after.filter((line, i) => line !== before[i])).toEqual([
      "  IF v_actor_role IS NULL OR v_actor_role NOT IN ('admin', 'sales_rep', 'office') THEN",
      "    RAISE EXCEPTION 'INSUFFICIENT_ROLE: only admins, office staff and sales reps can create quick deliveries';",
    ]);

    const receiptCheck = [
      '-      SELECT customer_id, assigned_driver',
      '-        INTO v_cached_customer_id, v_cached_driver_id',
      '+      SELECT customer_id',
      '+        INTO v_cached_customer_id',
      "-      IF (v_actor_role = 'sales_rep' AND NOT EXISTS (",
      "+      IF v_actor_role = 'sales_rep' AND NOT EXISTS (",
      '-          ))',
      "-         OR (v_actor_role = 'driver' AND v_cached_driver_id IS DISTINCT FROM v_actor) THEN",
      '+          ) THEN',
    ];
    expect(changedLines(definition(prior, WRAPPER), definition(migration, WRAPPER))).toEqual([
      '-  v_cached_driver_id uuid;',
      "-       AND role IN ('admin', 'sales_rep', 'driver', 'office');",
      "+       AND role IN ('admin', 'sales_rep', 'office');",
      ...receiptCheck,
      ...receiptCheck,
    ]);
  });

  it('pins the reviewed definitions before and after, and leaves grants alone', () => {
    const create = migration.indexOf('CREATE OR REPLACE FUNCTION');
    const postflight = migration.indexOf('DO $postflight$');
    for (const [fn, grantees, before, after] of [
      [WRAPPER, ['authenticated', 'postgres', 'service_role'], 'ae1b22492b2d49c74012d063dbf300c8', '8b65b4cd8053cc0a6fae6086d05d6ae2'],
      [IMPL, ['postgres'], '5c6543322aa9de7fb04e837f60b2f99f', '4cd865a6a3b49cff3518b58666932066'],
    ] as const) {
      expect(pin(prior, fn, [...grantees])).toBe(before);
      expect(pin(migration, fn, [...grantees])).toBe(after);
      expect(migration.indexOf(before)).toBeGreaterThan(-1);
      expect(migration.indexOf(before)).toBeLessThan(create);
      expect(migration.indexOf(after)).toBeGreaterThan(postflight);
    }
    expect(migration).not.toMatch(/^\s*(GRANT|REVOKE|ALTER|DROP)\b/m);
  });
});
