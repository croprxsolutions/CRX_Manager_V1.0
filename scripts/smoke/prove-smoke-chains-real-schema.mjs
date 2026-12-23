#!/usr/bin/env node
/**
 * Runs the smoke chains on a freshly built database; the "Database smoke chains" GitHub job runs this every night.
 * Every chain in smoke-specs.json and every smoke-*.sql file here runs, except those listed with a reason in
 * smoke-chains-not-run.json, so a new chain is covered without registering it anywhere else.
 * Builds the real schema through undo-paths/harness.mjs (production baseline, then this checkout's migrations except the
 * few that file lists as skipped) in a container with no network, adds invented starter data, then runs each chain in
 * its own rolled-back transaction. Removes only the container it made.
 * Run: node scripts/smoke/prove-smoke-chains-real-schema.mjs   (needs Docker). Prints SMOKE_CHAINS_PROOF_PASS.
 * Name chain files to run only those, listed as not run or not: ... prove-smoke-chains-real-schema.mjs smoke-quote-line-math.sql
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { interpretResult } from './interpret-result.mjs';

process.env.UNDO_PATHS_CONTAINER ||= `crx-smoke-chains-${process.pid}-${Date.now().toString(36)}`;
const { buildContainer, psql, removeContainer, seedUsers } = await import('./undo-paths/harness.mjs');

const here = (file) => new URL(`./${file}`, import.meta.url);
const read = (file) => readFileSync(here(file), 'utf8').replaceAll('\r\n', '\n');
const all = [...new Set([
  ...Object.values(JSON.parse(read('smoke-specs.json')).specs).map((s) => s.chain),
  ...readdirSync(here('')).filter((f) => /^smoke-.*\.sql$/.test(f)),
])].sort();
const missing = all.filter((f) => !existsSync(here(f)));
if (missing.length > 0) throw new Error(`smoke-specs.json names chains that do not exist: ${missing.join(', ')}`);
const { chains: notRun } = JSON.parse(read('smoke-chains-not-run.json'));
const gone = Object.keys(notRun).filter((f) => !all.includes(f));
if (gone.length > 0) throw new Error(`smoke-chains-not-run.json names chains that no longer exist: ${gone.join(', ')}`);

const asked = process.argv.slice(2);
const unknown = asked.filter((f) => !all.includes(f));
if (unknown.length > 0) throw new Error(`no such smoke chain: ${unknown.join(', ')}`);
const chains = asked.length > 0 ? asked : all.filter((f) => !Object.hasOwn(notRun, f));
if (chains.length < all.length) console.log(`NOT RUN ${all.length - chains.length} of ${all.length} chains; smoke-chains-not-run.json gives the reasons`);

try {
  buildContainer();
  seedUsers();
  psql(read('fixtures/smoke-chains-starter-data.sql'), { user: 'supabase_admin' });
  const failed = chains.filter((chain) => {
    const sql = read(chain);
    // One transaction per chain: psql stops at the first error and disconnects, which rolls everything back.
    // A chain that opens its own transaction is sent as it is.
    const r = psql(`SET statement_timeout = '120s';\n${/^BEGIN(?: (?:TRANSACTION|ISOLATION)[^;]*)?;/im.test(sql) ? '' : 'BEGIN;\n'}${sql}`, { allowFailure: true });
    // Most chains close by raising SMOKE_PASS_ROLLBACK. A few roll back and then print a ..._PASS line, which psql reaches only
    // if nothing before it failed.
    const { pass, message } = interpretResult(r.stderr);
    const passed = r.status === 0 ? /^\s*[A-Z0-9_]+_PASS(?:_ROLLBACK)?\s*$/m.test(r.stdout) : pass;
    console.log(passed ? `PASS ${chain}` : `FAIL ${chain} :: ${r.status === 0 ? 'finished without its pass message' : message}`);
    if (!passed) console.log(r.stderr.trimEnd());
    return !passed;
  });
  if (failed.length > 0) {
    console.error(`${failed.length} of ${chains.length} chains failed. Each one checks a money, stock, quote or permission rule. If a`
      + ' change on purpose moved the rule, update the chain. If a new chain needs its own starter data, list it with the reason in'
      + ' scripts/smoke/smoke-chains-not-run.json.');
    process.exitCode = 1;
  } else {
    console.log(`SMOKE_CHAINS_PROOF_PASS ${chains.length} chains`);
  }
} finally {
  removeContainer();
}
