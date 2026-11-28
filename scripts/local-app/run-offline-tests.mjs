#!/usr/bin/env node
// Offline half of target.test.mjs, as a plain `node path.mjs` so run-correction-guards.mjs accepts it in CI.
// The skipped block checks refusal paths and needs a running Docker and free app port.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const tests = ['target.test.mjs', 'walkthrough-proof.test.mjs'].map((name) => fileURLToPath(new URL(name, import.meta.url)));
const { status } = spawnSync(process.execPath, ['--test', '--test-skip-pattern=every command refuses before it changes anything', ...tests], { stdio: 'inherit' });
process.exit(status ?? 1);
