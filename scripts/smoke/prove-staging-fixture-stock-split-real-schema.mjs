import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stagingStockSplitMigration, wrapperSql } from '../../.github/scripts/db-apply.mjs';
import { buildContainer, psql, removeContainer, scalar, seedUsers } from './undo-paths/harness.mjs';

const stem = '20270406120000_staging_fixture_stock_split';
const migration = stem + '.sql';
const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
const sql = read('../../supabase/migrations/' + migration).replace(/\r\n/g, '\n');
const targetRef = 'fsnjredpmakbmhwowjjt';
const marker = "SET LOCAL crx.product_setup_split_staging_project = '" + targetRef + "';";
const fresh = "SELECT set_config('crx.apply_tx', txid_current()::text, true);";
const functions = "FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('preview_staging_fixture_stock_split', 'split_staging_fixture_stock')";
const ledger = "SELECT count(*) FROM supabase_migrations.schema_migrations WHERE name = '" + stem + "'";

try {
  buildContainer({ stopBefore: migration });
  seedUsers();
  // The database-only image omits this Auth helper. Match the staging catalog body.
  if (scalar("SELECT to_regprocedure('auth.jwt()') IS NULL") === 't') {
    psql(`CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $jwt$
      SELECT coalesce(nullif(current_setting('request.jwt.claim', true), ''),
        nullif(current_setting('request.jwt.claims', true), ''))::jsonb
    $jwt$;
    GRANT EXECUTE ON FUNCTION auth.jwt() TO authenticated;`, { user: 'supabase_admin' });
  }
  const weight = scalar('SELECT public.liquid_density_review_open()');
  for (const context of ['', marker, marker + " SET LOCAL crx.apply_tx = '0';"]) {
    psql('BEGIN;\n' + context + '\n' + sql + '\nCOMMIT;');
    assert.equal(scalar('SELECT count(*) ' + functions), '0');
  }
  for (const context of [fresh, fresh + " SET LOCAL crx.product_setup_split_staging_project = 'wrong';"]) {
    const refusal = psql('BEGIN;\n' + context + '\n' + sql + '\nCOMMIT;', { allowFailure: true });
    assert.equal(refusal.status, 3, refusal.stderr + refusal.stdout);
    assert.match(refusal.stderr, /STAGING_SPLIT_RUNNER_CONTEXT_REQUIRED/);
    assert.equal(scalar('SELECT count(*) ' + functions), '0');
  }
  const { replayContext } = stagingStockSplitMigration([stem], () => sql);
  assert.equal(scalar('BEGIN;\n' + replayContext + '\n' + sql + '\nSELECT count(*) ' + functions + ';\nROLLBACK;'), '2');
  assert.equal(scalar('SELECT count(*) ' + functions), '0');
  assert.equal(scalar(ledger), '0');
  const sha = createHash('sha256').update(sql).digest('hex');
  psql(wrapperSql({ stem, text: sql, run: true, sha, targetRef }));
  assert.equal(scalar(ledger), '1');
  assert.equal(scalar('SELECT count(*) ' + functions + `
    AND NOT prosecdef AND has_function_privilege('authenticated', oid, 'EXECUTE')
    AND NOT has_function_privilege('anon', oid, 'EXECUTE')
    AND NOT has_function_privilege('service_role', oid, 'EXECUTE')
    AND proconfig @> ARRAY['search_path=public, pg_temp']`), '2');
  assert.equal(scalar('SELECT public.liquid_density_review_open()'), weight);

  const smoke = psql(read('./smoke-staging-fixture-stock-split.sql'), { allowFailure: true });
  assert.equal(smoke.status, 3, smoke.stderr + smoke.stdout);
  assert.match(smoke.stderr, /^ERROR:\s+SMOKE_PASS_ROLLBACK\r?$/m);
  console.log('STAGING_FIXTURE_STOCK_SPLIT_PROOF_PASS');
} finally {
  removeContainer();
}
