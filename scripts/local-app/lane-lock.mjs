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
export async function runWalkthroughCommand(marker, name, command, stackIsRunning) {
  if (name === 'stop') {
    try {
      await command();
    } catch (error) {
      if (existsSync(marker)) {
        // If the probe fails too, keep the reservation and report the original shutdown error.
        let stopped = false;
        try { stopped = (await stackIsRunning()) === false; } catch { /* The stack state is unknown. */ }
        if (stopped) rmSync(marker, { force: true });
      }
      throw error;
    }
    rmSync(marker, { force: true });
    return;
  }

  let manual = existsSync(marker);
  if (manual && (await stackIsRunning()) === false) {
    rmSync(marker, { force: true });
    console.log('Cleared a stale manual walkthrough reservation because its stack is stopped.');
    manual = false;
  }
  if (manual && ['seed', 'test', 'rebuild'].includes(name)) {
    let reservation;
    try {
      reservation = readFileSync(marker, 'utf8').trim().replace(/, PID (\d+)$/, ', start command PID $1');
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      manual = false;
    }
    if (manual) throw new Refused(`A manual walkthrough has this lane reserved (${reservation}). When the walkthrough is finished, run node scripts/local-app/walkthrough.mjs stop and retry.`);
  }
  const startedAt = name === 'start' ? new Date().toISOString() : null;
  await command();
  if (startedAt && !manual) writeFileSync(marker, `started ${startedAt}, PID ${process.pid}\n`, { flag: 'wx', mode: 0o600 });
}
