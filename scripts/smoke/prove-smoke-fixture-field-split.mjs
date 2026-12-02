// Local Docker proof for the five #2488 fixture chains.
// Run from the repo root: node scripts/smoke/prove-smoke-fixture-field-split.mjs [--stop-before=<migration file prefix>] [chain.sql ...]
// --stop-before replays an older schema, the way the historical real-schema provers run these chains.
import { readFileSync } from 'node:fs';
import { buildContainer, psql, removeContainer, seedUsers } from './undo-paths/harness.mjs';

const args = process.argv.slice(2);
const stopBefore = args.find((a) => a.startsWith('--stop-before='))?.slice('--stop-before='.length);
const picked = args.filter((a) => !a.startsWith('--'));
const allChains = [
  'smoke-billed-job-immutability.sql',
  'smoke-field-invoice-loop.sql',
  'smoke-transfer-invoice-to-job.sql',
  'smoke-transfer_job_invoice_column_fixes.sql',
  'smoke-transfer_job_invoice_machine_fee.sql',
];
const chains = picked.length ? allChains.filter((c) => picked.includes(c)) : allChains;
if (picked.length && chains.length !== picked.length) throw new Error(`unknown chain in ${picked.join(', ')}`);

try {
  buildContainer({ stopBefore });
  seedUsers();

  let passed = 0;
  for (const chain of chains) {
    const sql = readFileSync(new URL(chain, import.meta.url), 'utf8');
    const result = psql(`BEGIN;\n${sql}\nROLLBACK;\n`, { allowFailure: true });
    if (result.status === 3 && /^ERROR:\s+SMOKE_PASS_ROLLBACK\s*$/m.test(result.stderr)) {
      console.log(`PASS ${chain}`);
      passed++;
    } else {
      console.error(`FAIL ${chain} (psql status ${result.status})\n${result.stdout}${result.stderr}`);
    }
  }

  console.log(`${passed} passed, ${chains.length - passed} failed`);
  if (passed !== chains.length) process.exitCode = 1;
} finally {
  removeContainer();
}
