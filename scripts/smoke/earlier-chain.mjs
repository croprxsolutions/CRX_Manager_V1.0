// Some older proofs stop their database at their own migration. The #4500 repair moved many smoke chains onto today's
// schema, so those proofs run the chain as it stood just before the repair, read from git at the commit below.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BEFORE_REPAIR = 'd850af030a287d3e9c85434344717ad4991f38ad';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** `at`: an older commit, for a proof whose database is older than the chain's own last change before the repair. */
export function earlierChain(file, at = BEFORE_REPAIR) {
  const r = spawnSync('git', ['show', `${at}:scripts/smoke/${file}`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
  if (r.error) throw new Error(`could not run git: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`cannot read ${file} at ${at} (a shallow clone lacks it): ${r.stderr}`);
  return r.stdout.replaceAll('\r\n', '\n');
}
