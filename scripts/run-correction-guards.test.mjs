import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { chainConcurrency, chainScript, guardCommands, runAll } from './run-correction-guards.mjs';
import { tempDir } from './lib/test-temp-dir.mjs';

const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const chain = scripts['test:correction-guards'];
assert.equal(guardCommands(chain).length, chain.split('&&').length, 'every chained suite is kept');
assert.deepEqual(guardCommands('node a.mjs &&node b.mjs&& node c.mjs'), ['node a.mjs', 'node b.mjs', 'node c.mjs']);
for (const unsupported of ['npm run other', 'node a.mjs || node b.mjs', 'node a.mjs --flag', '']) {
  assert.throws(() => guardCommands(unsupported), /Unsupported guard command/, unsupported);
}

// test:agent-workflows calls the runner, so its list lives under `:suites` and must never lose a suite silently.
assert.equal(scripts['test:agent-workflows'], 'node scripts/run-correction-guards.mjs test:agent-workflows');
const agentSuites = guardCommands(chainScript(scripts, 'test:agent-workflows'));
assert(agentSuites.length >= 36, `test:agent-workflows lists ${agentSuites.length} suites`);
assert.equal(new Set(agentSuites).size, agentSuites.length, 'no suite is listed twice');
assert.equal(chainScript(scripts, 'test:correction-guards'), chain, 'a chain without a :suites list is read directly');
assert.equal(chainConcurrency('test:agent-workflows', { CI: 'true' }, 4), 1, 'CI keeps one agent-workflow suite at a time');
assert.equal(chainConcurrency('test:agent-workflows', {}, 24), 4, 'locally, four at once');
assert.equal(chainConcurrency('test:agent-workflows', {}, 2), 2, 'never more than the cores');
assert.equal(chainConcurrency(undefined, {}, 24), 2, 'the correction guards keep their setting');
assert.equal(chainConcurrency('test:correction-guards', {}, 24), 2, 'also when they are named');
assert.equal(chainConcurrency('test:correction-guards', { CI: 'true' }, 4), 2, 'and in CI');

const temp = tempDir('run-correction-guards-');
try {
  writeFileSync(path.join(temp, 'pass.mjs'), "console.log('notice on success');\n");
  writeFileSync(path.join(temp, 'fail.mjs'), "console.error('fail detail'); process.exit(3);\n");
  const lines = [];
  const failures = await runAll(['node fail.mjs', 'node pass.mjs', 'node pass.mjs'], { cwd: temp, concurrency: 2, log: (line) => lines.push(line) });
  assert.deepEqual(failures, ['node fail.mjs'], 'a failure is reported and the rest still run');
  assert.equal(lines.filter((line) => line.startsWith('ok ')).length, 2);
  assert(lines.some((line) => line.startsWith('FAIL') && line.includes('fail detail')), 'a failure shows its output');
  assert(lines.some((line) => line.startsWith('ok ') && line.includes('notice on success')), 'a pass shows its output');
  assert.deepEqual(await runAll(['node missing.mjs'], { cwd: temp, log: () => {} }), ['node missing.mjs'], 'a missing suite fails');

  writeFileSync(path.join(temp, 'leak.mjs'), "import { mkdtempSync } from 'node:fs'; import os from 'node:os'; import path from 'node:path'; mkdtempSync(path.join(os.tmpdir(), 'crx-leak-'));\n");
  writeFileSync(path.join(temp, 'tidy.mjs'), "import { tempDir } from " + JSON.stringify(new URL('./lib/test-temp-dir.mjs', import.meta.url).href) + "; tempDir('crx-tidy-');\n");
  const leakLines = [];
  assert.deepEqual(await runAll(['node leak.mjs', 'node tidy.mjs'], { cwd: temp, log: (line) => leakLines.push(line) }), ['node leak.mjs'],
    'a passing suite that leaves a temp folder behind fails; one that cleans up passes');
  assert(leakLines.some((line) => line.includes('left 1 temp folder(s) behind: crx-leak-')), 'the leftover is named');
} finally {
  rmSync(temp, { recursive: true, force: true });
}
console.log('run-correction-guards tests passed');
