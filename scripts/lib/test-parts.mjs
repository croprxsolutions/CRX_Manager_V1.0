// Splits one long test file into parts that run side by side, each in its own process, so a
// file of independent blocks takes as long as its slowest part. `node file.test.mjs` still runs
// every block: the first process only starts one child per part and reports them.
//
//   const part = await testParts(import.meta.url, 3);
//   if (part(2)) { ...independent block... }
//
// A block with no `if (part(n))` runs in every part, so it is never skipped.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const FLAG = '--part=';

export async function testParts(testUrl, count) {
  const own = process.argv.slice(2).find((arg) => arg.startsWith(FLAG));
  if (own) {
    const mine = Number(own.slice(FLAG.length));
    if (!(Number.isInteger(mine) && mine >= 1 && mine <= count)) throw new Error(`No such test part: ${own} of ${count}`);
    return (n) => {
      // A number no process would ever match must fail, not skip its block.
      if (!(Number.isInteger(n) && n >= 1 && n <= count)) throw new Error(`Test block names part ${n} of ${count}`);
      return n === mine;
    };
  }
  const results = await Promise.all(Array.from({ length: count }, (_, index) => new Promise((done) => {
    const started = Date.now();
    const resolve = (result) => done({ ...result, seconds: ((Date.now() - started) / 1000).toFixed(1) });
    const child = spawn(process.execPath, [fileURLToPath(testUrl), `${FLAG}${index + 1}`], { stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = [];
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.stderr.on('data', (chunk) => chunks.push(chunk));
    child.on('error', (error) => resolve({ code: 1, output: `${error.message}\n` }));
    child.on('close', (code) => resolve({ code: code ?? 1, output: Buffer.concat(chunks).toString('utf8') }));
  })));
  const failed = results.flatMap((result, index) => (result.code === 0 ? [] : [index + 1]));
  results.forEach((result, index) => process.stdout.write(`--- part ${index + 1} of ${count}${result.code === 0 ? '' : ' FAILED'} (${result.seconds}s)\n${result.output}`));
  const summary = failed.length > 0 ? `FAILED part(s) ${failed.join(', ')} of ${count}\n` : `all ${count} parts passed\n`;
  // The first process stops here (after stdout drains), so it never prints the file's own pass line.
  return new Promise(() => { process.stdout.write(summary, () => process.exit(failed.length > 0 ? 1 : 0)); });
}
