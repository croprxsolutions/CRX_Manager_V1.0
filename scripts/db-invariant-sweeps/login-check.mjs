#!/usr/bin/env node
/**
 * Before the unattended health checks run, prove the login they use is the right one:
 * read-only, and able to see every row. A login that row rules hold back sees empty tables, and
 * the money and stock checks would then "pass" on no data at all.
 *
 * Refuses (exit 1) when the login:
 *   - is a superuser, or can INSERT/UPDATE/DELETE/TRUNCATE any public table, or CREATE in `public`;
 *   - is not in a read-only transaction (the role setting, and the workflow's PGOPTIONS as a backup);
 *   - cannot SELECT some public table, or meets row rules without BYPASSRLS;
 *   - sees no rows in any core business table (CORE_TABLES).
 *
 * Prints numbers only (row counts per core table, table counts per finding), never a row, so the
 * output is safe for the public GitHub log. Exit: 0 ok, 1 refused, 2 could not run.
 * Usage: SUPABASE_DB_URL=... node scripts/db-invariant-sweeps/login-check.mjs
 */
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { quietError } from './quiet.mjs';

/** The tables the money and stock checks read most. Each must hold rows on live and on staging. */
export const CORE_TABLES = ['customers', 'orders', 'invoices', 'payments', 'products', 'inventory',
  'inventory_transactions', 'purchase_orders', 'profiles'];

const TABLE_KINDS = "('r','p','v','m','f')";

export const LOGIN_CHECK_SQL = `SELECT json_build_object(
  'superuser', (SELECT rolsuper FROM pg_roles WHERE rolname = current_user),
  'bypassrls', (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user),
  'read_only_transaction', current_setting('transaction_read_only'),
  'can_create_in_public', has_schema_privilege('public', 'CREATE'),
  'writable_tables', (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ${TABLE_KINDS}
       AND has_table_privilege(c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE')),
  'unreadable_tables', (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ${TABLE_KINDS}
       AND NOT has_table_privilege(c.oid, 'SELECT')),
  'row_rule_tables', (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND c.relrowsecurity),
  'core_rows', json_build_object(${CORE_TABLES.map((t) => `'${t}', (SELECT count(*) FROM public.${t})`).join(', ')})
) AS login_check;`;

/** Every reason the login must not be used, from the parsed login_check packet. Empty means ok. */
export function loginProblems(check) {
  const problems = [];
  if (check.superuser !== false) problems.push('the login is a superuser (or its role was not found)');
  if (check.read_only_transaction !== 'on') problems.push('the session is not read-only (ALTER ROLE ... SET default_transaction_read_only = on, or PGOPTIONS)');
  if (check.can_create_in_public !== false) problems.push('the login can create objects in the public schema');
  if (check.writable_tables !== 0) problems.push(`the login can write ${check.writable_tables} public table(s)`);
  if (check.unreadable_tables !== 0) problems.push(`the login cannot read ${check.unreadable_tables} public table(s)`);
  if (check.bypassrls !== true && check.row_rule_tables !== 0) {
    problems.push(`${check.row_rule_tables} public table(s) have row rules and the login lacks BYPASSRLS, so it may see only some rows`);
  }
  for (const table of CORE_TABLES) {
    const rows = check.core_rows?.[table];
    if (!Number.isInteger(rows) || rows <= 0) problems.push(`core table ${table} shows no rows`);
  }
  return problems;
}

function main() {
  if (!process.env.SUPABASE_DB_URL) {
    console.error('login-check: SUPABASE_DB_URL is not set.');
    return 2;
  }
  const res = spawnSync('psql', [process.env.SUPABASE_DB_URL, '-tAX', '--no-psqlrc', '-v', 'ON_ERROR_STOP=1',
    '-v', 'VERBOSITY=sqlstate', '-c', LOGIN_CHECK_SQL], { encoding: 'utf8' });
  if (res.error || res.status !== 0) {
    console.error(`login-check: ${res.error ? 'psql could not start' : quietError(res.status, res.stderr)}`);
    return 2;
  }
  let check;
  try { check = JSON.parse(res.stdout.trim()); } catch {
    console.error('login-check: could not read the result.');
    return 2;
  }
  console.log('Rows the login can see (numbers only):');
  for (const table of CORE_TABLES) console.log(`  ${table.padEnd(24)} ${check.core_rows?.[table]}`);
  console.log(`Public tables with row rules: ${check.row_rule_tables}; login bypasses row rules: ${check.bypassrls}`);
  const problems = loginProblems(check);
  if (problems.length === 0) {
    console.log('Login check passed: read-only, sees every row.');
    return 0;
  }
  console.error(`Login check refused the login:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main();
}
