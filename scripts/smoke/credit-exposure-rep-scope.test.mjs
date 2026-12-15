import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
const stem = '20270430150000_credit_exposure_rep_scope';
const read = (path) => readFileSync(path, 'utf8').replaceAll('\r', '');
const candidate = read(`supabase/migrations/${stem}.sql`);
const reverse = read(`scripts/smoke/reverse-${stem}.sql`);
const definition = (sql) => sql.match(/CREATE OR REPLACE FUNCTION public.customer_credit_exposure\([\s\S]*?\$function\$;/)[0];
const body = (sql) => definition(sql).split('$function$')[1];
const md5 = (sql) => createHash('md5').update(body(sql)).digest('hex');
const old = read('supabase/migrations/20270405130000_m8_office_role.sql');
test('prior definition comes from the newest pre-candidate migration', () => {
  const definitions = readdirSync('supabase/migrations').filter((f) => f < `${stem}.sql` && f.endsWith('.sql')
    && /CREATE (?:OR REPLACE )?FUNCTION public.customer_credit_exposure\(/.test(read(`supabase/migrations/${f}`))).sort();
  assert.equal(definitions.at(-1), '20270405130000_m8_office_role.sql');
});
test('body hashes match pins in candidate and reverse', () => {
  assert.equal(md5(old), '687c1b9655ce7b7c0cd91ae3a302ebc4');
  assert.equal(md5(candidate), '6bb1d234a158eb13a31360f5aeeb22a5');
  for (const sql of [candidate, reverse]) {
    assert.ok(sql.includes(md5(old)));
    assert.ok(sql.includes(md5(candidate)));
    assert.match(sql, /ON COMMIT DROP/);
    assert.match(sql, /CREDIT_REP_SCOPE_TRANSACTION_REQUIRED/);
    assert.match(sql, /CREDIT_REP_SCOPE_METADATA_CHANGED/);
  }
});
test('only added body block changes; reverse restores exact original definition', () => {
  const start = body(candidate).indexOf('  IF public.is_sales_rep()');
  const end = body(candidate).indexOf('  RETURN jsonb_build_object(', start + 1);
  // The first RETURN belongs to the added branch: locate its closing END IF instead.
  assert.ok(end > start);
  const addedEnd = body(candidate).indexOf('  END IF;\n\n', start) + '  END IF;\n\n'.length;
  assert.equal(body(candidate).slice(0, start) + body(candidate).slice(addedEnd), body(old));
  assert.equal(definition(reverse), definition(old));
});

const namedDefinition = (sql, name) => sql.match(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${name}\\([\\s\\S]*?\\$function\\$;`))[0];
test('second credit RPC pins newest body and reverses it exactly', () => {
  const name = 'check_customer_credit_limit';
  const definitions = readdirSync('supabase/migrations').filter((f) => f < `${stem}.sql` && f.endsWith('.sql')
    && read(`supabase/migrations/${f}`).includes(`CREATE OR REPLACE FUNCTION public.${name}(`)).sort();
  assert.equal(definitions.at(-1), '20270405130000_m8_office_role.sql');
  const hash = (sql) => createHash('md5').update(namedDefinition(sql, name).split('$function$')[1]).digest('hex');
  assert.equal(hash(old), 'f48899a65f5f9b53c28339dd1020403c');
  assert.equal(hash(candidate), '9eadc9775bf03bd6a80c1262069e682b');
  for (const sql of [candidate, reverse]) {
    assert.ok(sql.includes(hash(old)));
    assert.ok(sql.includes(hash(candidate)));
  }
  assert.equal(namedDefinition(reverse, name), namedDefinition(old, name));
  assert.match(namedDefinition(candidate, name), /'credit_limit', NULL, 'outstanding_ar', NULL, 'available_credit', NULL/);
});
test('projected overload compares proposed cents on server and locks down grants', () => {
  assert.match(candidate, /p_customer_id uuid, p_proposed_cents bigint/);
  const projected = candidate.match(/CREATE OR REPLACE FUNCTION public.customer_credit_exposure\(p_customer_id uuid, p_proposed_cents bigint\)[\s\S]*?\$function\$;/)[0];
  const projectedHash = createHash('md5').update(projected.split('$function$')[1]).digest('hex');
  assert.equal(projectedHash, 'b1101bc787021b1712a06ecdd6369d30');
  for (const sql of [candidate, reverse]) assert.ok(sql.includes(projectedHash));
  assert.match(candidate, /v_exposure_cents::numeric \+ COALESCE\(p_proposed_cents, 0\)::numeric > v_credit_limit_cents/);
  assert.match(candidate, /REVOKE ALL ON FUNCTION public.customer_credit_exposure\(uuid,bigint\) FROM PUBLIC, anon/);
  assert.match(reverse, /DROP FUNCTION public.customer_credit_exposure\(uuid,bigint\)/);
});
