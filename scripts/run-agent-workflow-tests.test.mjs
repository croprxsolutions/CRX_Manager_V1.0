import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { suiteConcurrency } from './run-agent-workflow-tests.mjs';
import { guardCommands } from './run-correction-guards.mjs';

const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
// CI runs `run-correction-guards.mjs test:agent-workflows`, so what it reads from that script must be the full list.
assert.equal(scripts['test:agent-workflows'], 'node scripts/run-agent-workflow-tests.mjs');
const suites = guardCommands(scripts['test:agent-workflows']);
assert.deepEqual(suites, scripts['test:agent-workflows:suites'].split(' && '), 'CI and local runs read the same list');
assert(suites.length >= 37, `test:agent-workflows lists ${suites.length} suites`);
assert.equal(new Set(suites).size, suites.length, 'no suite is listed twice');
assert.equal(suites.includes(scripts['test:agent-workflows']), false, 'the launcher is not one of its own suites');

assert.equal(suiteConcurrency({ CI: 'true' }, 24), 1, 'CI keeps one suite at a time');
assert.equal(suiteConcurrency({}, 24), 4, 'locally, four at once');
assert.equal(suiteConcurrency({}, 2), 2, 'never more than the cores');
console.log('run-agent-workflow-tests tests passed');
