#!/usr/bin/env node
// Runs every command in package.json's `test:correction-guards` chain side by
// side, so CI gets the same suite without a second list that can drift from it.
// `--shard=1/2` runs one of two halves, for CI jobs on separate runners. Every
// suite is in exactly one half, whether or not it is listed below.
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, existsSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { removeTree } from './lib/test-temp-dir.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Half a 4-core runner. Several suites assert their own wall-clock speed to catch
// catastrophic backtracking; at 4 at once, guards.test.mjs missed its 3s limit in CI.
const DEFAULT_CONCURRENCY = 2;

export function guardCommands(script) {
  // `npm run test:agent-workflows` starts a launcher; the suites it runs are listed beside it in package.json.
  if (script === 'node scripts/run-agent-workflow-tests.mjs') {
    script = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')).scripts['test:agent-workflows:suites'];
  }
  const commands = script.split('&&').map((command) => command.trim());
  for (const command of commands) {
    // Refuses anything the split cannot run faithfully, rather than dropping a suite.
    if (!/^node [\w./-]+\.mjs$/.test(command)) throw new Error(`Unsupported guard command: ${command}`);
  }
  return commands;
}

// Seconds on a Windows runner, for the slowest suites only. They keep the halves
// even and start first; a stale number costs balance, never coverage.
const SLOW_SUITE_SECONDS = {
  '.claude/hooks/worktree-awareness-lib.test.mjs': 90,
  '.claude/hooks/stop-wrap-ledger.test.mjs': 82,
  '.claude/hooks/review-proof-guard.test.mjs': 51,
  'scripts/write-apply-proofs.test.mjs': 44,
  '.claude/hooks/guards.test.mjs': 34,
  'scripts/check-migration-stamp-collision.test.mjs': 27,
  '.claude/hooks/codex-push-lib.test.mjs': 27,
  '.claude/hooks/migration-apply-lib.test.mjs': 22,
  'scripts/backup-claude-memory.test.mjs': 16,
  '.claude/hooks/migration-apply-guard.test.mjs': 16,
  '.claude/hooks/merge-guard-launcher.test.mjs': 15,
  '.claude/hooks/applied-source-containment.test.mjs': 13,
  '.claude/hooks/pr-merge-guard.test.mjs': 12,
  '.claude/hooks/session-staleness.test.mjs': 10,
};
const secondsFor = (command) => SLOW_SUITE_SECONDS[command.slice('node '.length)] ?? 2;

/** The commands of one shard (1-based), slowest first. `1/1` is every command. */
export function shardCommands(commands, shard = '1/1') {
  const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(shard);
  const [index, total] = match ? [Number(match[1]), Number(match[2])] : [0, 0];
  if (!match || index > total) throw new Error(`Invalid shard: ${shard}`);
  const loads = Array.from({ length: total }, () => ({ seconds: 0, commands: [] }));
  for (const command of [...commands].sort((a, b) => secondsFor(b) - secondsFor(a))) {
    const lightest = loads.reduce((least, load) => (load.seconds < least.seconds ? load : least));
    lightest.seconds += secondsFor(command);
    lightest.commands.push(command);
  }
  return loads[index - 1].commands;
}

export async function runAll(commands, { cwd = REPO_ROOT, concurrency = DEFAULT_CONCURRENCY, log = console.log } = {}) {
  const queue = [...commands];
  const failures = [];
  const worker = async () => {
    for (let command = queue.shift(); command; command = queue.shift()) {
      const started = Date.now();
      // Each suite gets its own temp folder, so anything it fails to clean up is caught here.
      const temp = mkdtempSync(path.join(os.tmpdir(), 'crx-guard-suite-'));
      const env = { ...process.env, TMP: temp, TEMP: temp, TMPDIR: temp };
      let { code, output } = await new Promise((resolve) => {
        const child = spawn(process.execPath, [command.slice('node '.length)], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
        let output = '';
        child.stdout.on('data', (chunk) => { output += chunk; });
        child.stderr.on('data', (chunk) => { output += chunk; });
        child.on('error', (error) => resolve({ code: 1, output: `${output}${error.message}\n` }));
        child.on('close', (code) => resolve({ code, output }));
      });
      const leftovers = readdirSync(temp);
      removeTree(temp);
      if (leftovers.length > 0) {
        code ||= 1;
        output += `left ${leftovers.length} temp folder(s) behind: ${leftovers.slice(0, 10).join(', ')}\n`;
      }
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      if (code === 0) {
        // A passing suite can still warn, e.g. "no 8.3 aliases on this volume" on Windows.
        log(`ok   ${seconds}s ${command}\n${output}`);
      } else {
        failures.push(command);
        log(`FAIL ${seconds}s ${command}\n${output}`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
  return failures;
}

// Node 24 says whether this file is the command; an older Node does not, so there the real paths are compared.
const isCommand = import.meta.main ?? Boolean(process.argv[1] && existsSync(process.argv[1]) && realpathSync.native(fileURLToPath(import.meta.url)) === realpathSync.native(process.argv[1]));
if (isCommand) {
  const { scripts } = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const [argument, ...extra] = process.argv.slice(2);
  if (extra.length > 0) throw new Error(`Unexpected arguments: ${extra.join(' ')}`);
  const shard = argument?.startsWith('--shard=') ? argument.slice('--shard='.length) : undefined;
  // Another chain (e.g. test:agent-workflows) runs one suite at a time, in its written order.
  const chain = shard === undefined ? argument : undefined;
  const chained = guardCommands(scripts[chain || 'test:correction-guards']);
  const commands = chain ? chained : shardCommands(chained, shard);
  const failures = await runAll(commands, chain ? { concurrency: 1 } : {});
  console.log(`${commands.length - failures.length} of ${commands.length} guard suites passed`);
  if (failures.length > 0) process.exitCode = 1;
}
