// Local Docker proof for the five #2488 fixture chains.
// Run from the repo root: node scripts/smoke/prove-smoke-fixture-field-split.mjs
import { readFileSync } from 'node:fs';
import { buildContainer, psql, removeContainer, seedUsers } from './undo-paths/harness.mjs';

const chains = [
  'smoke-billed-job-immutability.sql',
  'smoke-field-invoice-loop.sql',
  'smoke-transfer-invoice-to-job.sql',
  'smoke-transfer_job_invoice_column_fixes.sql',
  'smoke-transfer_job_invoice_machine_fee.sql',
];

try {
  buildContainer();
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
