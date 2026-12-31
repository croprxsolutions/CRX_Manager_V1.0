// testParts: every block runs exactly once, and a failing or misnumbered part fails the whole file.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tempDir } from './test-temp-dir.mjs';

const dir = tempDir('crx-test-parts-');
const helper = new URL('./test-parts.mjs', import.meta.url).href;
const run = (name, body) => {
  const file = path.join(dir, `${name}.mjs`);
  writeFileSync(file, `import { testParts } from ${JSON.stringify(helper)};\nimport { appendFileSync } from 'node:fs';\n`
    + `const ran = (x) => appendFileSync(${JSON.stringify(path.join(dir, `${name}.log`))}, x + '\\n');\n`
    + `const part = await testParts(import.meta.url, 3);\n${body}\nconsole.log('file pass line');\n`);
  const result = spawnSync(process.execPath, [file], { encoding: 'utf8' });
  let log = [];
  try { log = readFileSync(path.join(dir, `${name}.log`), 'utf8').trim().split('\n').sort(); } catch { /* nothing ran */ }
  return { status: result.status, out: `${result.stdout}${result.stderr}`, log };
};
const blocks = "if (part(1)) ran('a'); if (part(2)) ran('b'); if (part(3)) ran('c'); if (part(3)) ran('d');";

const good = run('good', `${blocks} ran('unnumbered');`);
assert.equal(good.status, 0, good.out);
assert.deepEqual(good.log, ['a', 'b', 'c', 'd', 'unnumbered', 'unnumbered', 'unnumbered'], 'numbered blocks run once, unnumbered ones in every part');
assert.match(good.out, /all 3 parts passed/);

const bad = run('bad', `${blocks} if (part(2)) throw new Error('broken on purpose');`);
assert.equal(bad.status, 1, bad.out);
assert.match(bad.out, /part 2 of 3 FAILED[\s\S]*broken on purpose[\s\S]*FAILED part\(s\) 2 of 3/);
assert.deepEqual(bad.log, ['a', 'b', 'c', 'd'], 'the other parts still run');
assert.equal(bad.out.match(/file pass line/g).length, 2, 'only the two passing parts print the pass line, never the first process');

const misnumbered = run('misnumbered', "if (part(4)) ran('never');");
assert.equal(misnumbered.status, 1, 'a block no part would run fails the file');
assert.match(misnumbered.out, /Test block names part 4 of 3/);
assert.deepEqual(misnumbered.log, []);

console.log('test-parts tests passed');
