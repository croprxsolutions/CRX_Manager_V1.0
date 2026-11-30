import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { stagingStockSplitMigration, wrapperSql } from '../../.github/scripts/db-apply.mjs';
import { buildContainer, psql, removeContainer, scalar } from './undo-paths/harness.mjs';

const stem = '20990101000000_staging_fixture_stock_split';
const targetRef = 'fsnjredpmakbmhwowjjt';
const preview = 'public.preview_staging_fixture_stock_split(uuid)';
const split = 'public.split_staging_fixture_stock(uuid,uuid,uuid,numeric,text)';
const install = `
CREATE FUNCTION ${preview} RETURNS jsonb LANGUAGE sql STABLE
  SET search_path = public, pg_temp AS 'SELECT NULL::jsonb';
CREATE FUNCTION ${split} RETURNS jsonb LANGUAGE sql VOLATILE
  SET search_path = public, pg_temp AS 'SELECT NULL::jsonb';
REVOKE ALL ON FUNCTION ${preview}, ${split} FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION ${preview}, ${split} TO authenticated;
`;
const ledger = `SELECT count(*) FROM supabase_migrations.schema_migrations WHERE name = '${stem}'`;
const functions = `SELECT count(*) FROM pg_catalog.pg_proc
  WHERE pronamespace = 'public'::regnamespace
  AND proname IN ('preview_staging_fixture_stock_split', 'split_staging_fixture_stock')`;

function wrap(text) {
  const sha = createHash('sha256').update(text).digest('hex');
  return wrapperSql({ stem, text, run: true, targetRef, sha });
}

try {
  // Only the baseline is needed for the roles, default grants and ledger.
  buildContainer({ stopBefore: '00000000000000' });
  const refused = [
    'SELECT 1;',
    install + 'CREATE FUNCTION public.preview_staging_fixture_stock_split() RETURNS integer LANGUAGE sql AS \'SELECT 1\';',
    ...['PUBLIC', 'anon', 'service_role', 'authenticated WITH GRANT OPTION']
      .map((role) => install + `GRANT EXECUTE ON FUNCTION ${preview} TO ${role};`),
    install + `REVOKE ALL ON FUNCTION ${preview} FROM authenticated;`,
    install + `ALTER FUNCTION ${preview} SET search_path = public;`,
    install + `ALTER FUNCTION ${preview} SET statement_timeout = '2s';`,
    install + `ALTER FUNCTION ${preview} SECURITY DEFINER;`,
  ];
  for (const sql of refused) {
    const result = psql(wrap(sql), { allowFailure: true });
    assert.equal(result.status, 3, result.stderr + result.stdout);
    assert.match(result.stderr, /STAGING_STOCK_SPLIT_INSTALL_INCOMPLETE/);
    assert.equal(scalar(ledger), '0');
    assert.equal(scalar(functions), '0');
  }

  const { replayContext } = stagingStockSplitMigration([stem], () => install);
  assert.equal(scalar(`BEGIN; ${replayContext} ${install} ${functions}; ROLLBACK;`), '2');
  assert.equal(scalar(functions), '0');

  psql(wrap(install));
  assert.equal(scalar(ledger), '1');
  assert.equal(scalar(functions), '2');
  console.log('STAGING_STOCK_SPLIT_WRAPPER_PROOF_PASS');
} finally {
  removeContainer();
}
