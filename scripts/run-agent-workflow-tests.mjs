#!/usr/bin/env node
// `npm run test:agent-workflows`: runs the suites in package.json's `test:agent-workflows:suites` side by
// side on a developer computer. CI reads the same list through scripts/run-correction-guards.mjs, one suite at a time.
import { readFileSync, existsSync, realpathSync } from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { guardCommands, runAll } from './run-correction-guards.mjs';

// Other sessions share a developer computer, so not one per core. The suites build their own repositories and
// each gets its own temp folder, so none depends on another or on the written order; the list is ordered
// longest first only so the slow ones start together.
const LOCAL_CONCURRENCY = 4;

export function suiteConcurrency(env = process.env, cores = os.availableParallelism()) {
  return env.CI ? 1 : Math.min(LOCAL_CONCURRENCY, cores);
}

// Node 24 says whether this file is the command; an older Node does not, so there the real paths are compared.
const isCommand = import.meta.main ?? Boolean(process.argv[1] && existsSync(process.argv[1]) && realpathSync.native(fileURLToPath(import.meta.url)) === realpathSync.native(process.argv[1]));
if (isCommand) {
  const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const commands = guardCommands(scripts['test:agent-workflows']);
  const failures = await runAll(commands, { concurrency: suiteConcurrency() });
  console.log(`${commands.length - failures.length} of ${commands.length} guard suites passed`);
  // Named again at the end: side by side, a failure's own output can be far above.
  for (const command of failures) console.log(`FAILED: ${command}`);
  if (failures.length > 0) process.exitCode = 1;
}
