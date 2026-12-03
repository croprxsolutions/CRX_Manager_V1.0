#!/usr/bin/env node
// WARN-ONLY commit-time preview of the code-health size ratchet (2026-12-03 retro). It lints only
// the staged copies of src/ files with the same rules and baseline as scripts/check-code-health.mjs,
// so an oversized or tangled function is flagged at commit instead of hours later at pre-push.
// It never blocks: every outcome, a crash included, exits 0. Pre-push and CI stay the enforcing checks.

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const SOURCE_FILE = /\.(?:js|jsx|ts|tsx)$/;

try {
  const { isCheckedSourceFile, findRegressions, sizeLintOptions, summarizeSizeResults } =
    await import('./check-code-health-lib.mjs');
  const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const files = git('diff', '--cached', '--no-renames', '--name-only', '--diff-filter=ACMR', '-z')
    .split('\0')
    .filter((file) => SOURCE_FILE.test(file) && isCheckedSourceFile(file));
  if (files.length) {
    // Loaded only when needed so commits without src/ files stay instant.
    const { ESLint } = await import('eslint');
    const { default: tseslint } = await import('typescript-eslint');
    const eslint = new ESLint(sizeLintOptions(ROOT));
    const sources = new Map();
    const results = [];
    for (const file of files) {
      const filePath = path.join(ROOT, file);
      const text = git('show', `:${file}`);
      sources.set(filePath, text);
      results.push(...(await eslint.lintText(text, { filePath, warnIgnored: false })));
    }
    const parse = (filePath) =>
      tseslint.parser.parseForESLint(sources.get(filePath), { jsx: /\.[jt]sx$/.test(filePath), loc: true, range: true }).ast;
    const size = summarizeSizeResults(ROOT, results, parse);
    // The staged baseline, so code and baseline come from the same version of the commit.
    const baseline = JSON.parse(git('show', ':scripts/code-health-baseline.json'));
    for (const line of findRegressions(baseline, { size, unused: {} })) {
      console.log(`⚠️  code-health: ${line} — pre-push will block this; split the function now`);
    }
  }
} catch (error) {
  console.log(`⚠️  code-health preview could not run (${error?.message?.split('\n')[0]}); pre-push still checks.`);
}
process.exit(0);
