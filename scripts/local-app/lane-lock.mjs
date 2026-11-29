import { existsSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { Refused } from './target.mjs';

function processIsRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== 'ESRCH';
  }
}

/** Acquire an exclusive per-lane lock; stale locks are preserved for explicit recovery. */
export function acquireLaneLock(lockPath, pid = process.pid) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      writeFileSync(lockPath, `${pid}\n`, { flag: 'wx', mode: 0o600 });
      return () => {
        try {
          if (readFileSync(lockPath, 'utf8').trim() === String(pid)) unlinkSync(lockPath);
        } catch (error) {
          if (error?.code !== 'ENOENT') throw error;
        }
      };
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
    }
    let ownerText;
    try {
      ownerText = readFileSync(lockPath, 'utf8').trim();
    } catch (error) {
      if (error?.code === 'ENOENT') continue; // released between our two looks; try again
      throw error;
    }
    const owner = /^\d+$/.test(ownerText) ? Number(ownerText) : NaN;
    if (!Number.isSafeInteger(owner) || owner < 1) {
      throw new Refused(`The lane lock at ${lockPath} is unreadable. Preserve it and follow the interrupted-command recovery in scripts/local-app/README.md.`);
    }
    if (processIsRunning(owner)) throw new Refused(`Another local walkthrough command (process ${owner}) owns this lane. Wait for it to finish. If the process number was reused, follow the interrupted-command recovery in scripts/local-app/README.md.`);
    throw new Refused(`The lane lock records process ${owner}, which is no longer running. Nothing was changed. A subprocess may still be active. Follow the interrupted-command recovery in scripts/local-app/README.md or use a different uniquely named checkout.`);
  }
  throw new Refused(`Could not acquire the walkthrough lane lock at ${lockPath}; another command may be starting.`);
}

/** Called under the command lock. A manual browser session outlives its start process. */
export async function runWalkthroughCommand(marker, name, command) {
  const manual = existsSync(marker);
  if (manual && ['seed', 'test', 'rebuild'].includes(name)) {
    throw new Refused('A manual walkthrough has this lane reserved. If you started it, run walkthrough.mjs stop and retry. Otherwise, ask its owner to stop it.');
  }
  await command();
  if (name === 'start' && !manual) writeFileSync(marker, 'manual walkthrough\n', { flag: 'wx', mode: 0o600 });
  if (name === 'stop') rmSync(marker, { force: true });
}
