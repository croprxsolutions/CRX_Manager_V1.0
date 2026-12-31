#!/usr/bin/env node
// Pre-push skips the app type check and build only when no app file changed, and builds on any doubt.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { allDeletes, edgeSourceTests, needsAppBuild, needsFreshnessCheck, needsMapCheck, needsPinCheck, needsRegistryCheck } from './prepush-needs-build.mjs';
import { scratchHookEnvironment } from '../.claude/hooks/git-test-env.mjs';
import { tempDir } from './lib/test-temp-dir.mjs';

assert.equal(needsAppBuild(['scripts/a.mjs', 'docs/x.md', 'supabase/migrations/1_x.sql']), false);
for (const file of ['src/App.tsx', 'public/sw.js', 'index.html', 'vite.config.ts', 'tsconfig.app.json', 'package-lock.json', 'vercel.json']) {
  assert.equal(needsAppBuild([file]), true, `${file} must trigger the build`);
}

assert.equal(needsMapCheck(['scripts/a.mjs', 'docs/x.md', 'public/sw.js', 'package.json']), false);
for (const file of ['src/pages/Jobs.tsx', 'docs/app-workflow-map.html', 'docs/reference/rpc-functions.md', 'scripts/generate-workflow-map.mjs']) {
  assert.equal(needsMapCheck([file]), true, `${file} must trigger the map check`);
}

assert.equal(needsPinCheck(['src/App.tsx', 'docs/reference/migrations.d/README.txt', 'supabase/migrations/x/y.sql', 'docs/changelog.d/a.md']), false);
for (const file of ['supabase/migrations/20261201000000_x.sql', 'docs/reference/migrations.d/20261201000000_x.md', 'docs/reference/migration-history.md']) {
  assert.equal(needsPinCheck([file]), true, `${file} must trigger the pin check`);
}

assert.equal(needsFreshnessCheck(['src/App.tsx', 'docs/reference/migrations.d/20261201000000_x.md', 'docs/manual/CURRENT_STATE.md', 'supabase/migrations/x/y.sql']), false,
  'only migration SQL triggers the stamp check');
assert.equal(needsFreshnessCheck(['supabase/migrations/20261201000000_x.sql']), true);

assert.equal(needsRegistryCheck(['src/App.tsx', 'supabase/migrations/1_x.sql', '.claude/settings.json', 'docs/reference/migrations.d/x/y.md']), false);
for (const file of ['.claude/schema-registry.json', 'docs/reference/migrations.d/20261204120000_x.md']) {
  assert.equal(needsRegistryCheck([file]), true, `${file} must trigger the contract tests`);
}

// Edge Function source tests: pick tests that name a changed function folder, by path or by join() segments.
const edgeTests = [
  { path: 'src/a.test.ts', text: "readFileSync('supabase/functions/send-email/index.ts')" },
  { path: 'src/b.test.ts', text: "join(root, 'supabase', 'functions', 'send-email', 'index.ts')" },
  { path: 'src/c.test.ts', text: "path.join(root, 'supabase\\\\functions\\\\_shared\\\\x.ts')" },
  { path: 'src/d.test.ts', text: 'supabase/functions/send-email-other/index.ts' },
  { path: 'src/e.test.ts', text: 'unrelated' },
];
assert.deepEqual(edgeSourceTests(['supabase/functions/send-email/index.ts'], edgeTests), ['src/a.test.ts', 'src/b.test.ts']);
assert.deepEqual(edgeSourceTests(['supabase/functions/_shared/x.ts'], edgeTests), ['src/c.test.ts']);
assert.deepEqual(edgeSourceTests(null, edgeTests), ['src/a.test.ts', 'src/b.test.ts', 'src/c.test.ts', 'src/d.test.ts']);
assert.deepEqual(edgeSourceTests(['src/App.tsx', 'supabase/migrations/1_x.sql', 'supabase/functions/README.md'], edgeTests), []);

// Outside a repository the test files cannot be listed: that must fail, not look like "nothing to run".
const unlisted = tempDir('crx-prepush-unlisted-');
assert.notEqual(spawnSync(process.execPath, [path.resolve('scripts/prepush-needs-build.mjs'), '--edge-tests'],
  { cwd: unlisted, env: scratchHookEnvironment(unlisted), input: 'refs/heads/x abc refs/heads/x def\n', encoding: 'utf8' }).status, 0, 'an unlistable test tree must fail');

const verdict = (stdin) => spawnSync(process.execPath, ['scripts/prepush-needs-build.mjs'], { input: stdin, encoding: 'utf8' }).stdout.trim();
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const zero = '0'.repeat(40);
const appCommit = git('log', '--format=%H', '-1', 'HEAD', '--', 'src/');
const docsCommit = git('rev-parse', 'da3e82840'); // PR #1338: scripts, provers and docs only

assert.equal(verdict(`refs/heads/x ${appCommit} refs/heads/x ${git('rev-parse', `${appCommit}^`)}\n`), 'build');
assert.equal(verdict(`refs/heads/x ${docsCommit} refs/heads/x ${git('rev-parse', `${docsCommit}^`)}\n`), 'skip');
assert.equal(verdict(`refs/heads/x ${zero} refs/heads/x ${appCommit}\n`), 'skip', 'a branch delete has nothing to build');
assert.equal(verdict(''), 'build', 'no refs: build');
assert.equal(verdict('garbage line here\n'), 'build', 'an unreadable ref line must build');

// Only a push where every ref is a delete may skip the content checks; any doubt runs them.
const sha = 'a'.repeat(40);
const del = (ref) => `(delete) ${zero} ${ref} ${sha}`;
const push = `refs/heads/y ${sha} refs/heads/y ${zero}`;
assert.equal(allDeletes(`${del('refs/heads/x')}\n`), true);
assert.equal(allDeletes(`${del('refs/heads/x')}\n${del('refs/tags/v1')}\n`), true, 'several deletes');
assert.equal(allDeletes(`${del('refs/heads/x')}\n${push}\n`), false, 'a delete plus a real push');
assert.equal(allDeletes(`${push}\n`), false, 'a new branch is not a delete');
assert.equal(allDeletes(''), false, 'no refs');
assert.equal(allDeletes(`${zero} refs/heads/x ${sha}\n`), false, 'a short line');
assert.equal(allDeletes(`(delete) 0000 refs/heads/x ${sha}\n`), false, 'a truncated zero sha');
const deletesVerdict = (stdin) => spawnSync(process.execPath, ['scripts/prepush-needs-build.mjs', '--all-deletes'], { input: stdin, encoding: 'utf8' }).stdout.trim();
assert.equal(deletesVerdict(`${del('refs/heads/x')}\n`), 'deletes');
assert.equal(deletesVerdict(`${push}\n`), 'push');
assert.equal(deletesVerdict(''), 'push');

// A new branch (no remote sha) is compared with the base it forked from last: staging for a staging
// branch, main for a hotfix. A main-only base made a docs-only staging branch rebuild (2026-11-21 retro).
const forks = tempDir('crx-prepush-base-');
try {
  const inRepo = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: forks, encoding: 'utf8' }).trim();
  const add = (file, msg) => { mkdirSync(path.dirname(path.join(forks, file)), { recursive: true }); writeFileSync(path.join(forks, file), `${msg}\n`); inRepo('add', '.'); inRepo('commit', '-qm', msg); return inRepo('rev-parse', 'HEAD'); };
  const run = (tip, flag) => spawnSync(process.execPath, [path.resolve('scripts/prepush-needs-build.mjs'), ...(flag ? [flag] : [])],
    { cwd: forks, input: `refs/heads/n ${tip} refs/heads/n ${zero}\n`, encoding: 'utf8' }).stdout.trim();
  inRepo('init', '-q', '-b', 'main');
  const mainTip = add('README.md', 'base');
  inRepo('update-ref', 'refs/remotes/origin/main', mainTip);
  add('src/app.ts', 'staging app'); add('supabase/migrations/20261203000000_base.sql', 'staging migration'); const stagingTip = add('.claude/schema-registry.json', 'staging registry');
  inRepo('update-ref', 'refs/remotes/origin/staging', stagingTip);
  const docsOnStaging = add('docs/plan.md', 'docs on staging');
  assert.equal(run(docsOnStaging), 'skip', 'a docs-only staging branch must not rebuild the app');
  assert.equal(run(docsOnStaging, '--registry'), 'skip', 'nor re-run the contract tests');
  const mineOnStaging = add('supabase/migrations/20991231000000_mine.sql', 'branch migration');
  assert.equal(run(mineOnStaging, '--freshness-files'), 'supabase/migrations/20991231000000_mine.sql',
    "--freshness-files lists only the branch's own migrations, never the base's (2026-12-03 retro)");
  const appOnStaging = add('src/more.ts', 'app on staging');
  assert.equal(run(appOnStaging), 'build', 'an app change on a staging branch still builds');
  inRepo('checkout', '-q', '-b', 'dev', stagingTip);
  const devTip = add('src/dev.ts', 'Dev app');
  inRepo('update-ref', 'refs/remotes/origin/Dev', devTip);
  assert.equal(run(add('docs/dev.md', 'docs on Dev')), 'skip', 'a docs-only branch cut from Dev must not rebuild for the work waiting in Dev');
  assert.equal(run(add('src/dev-more.ts', 'app on Dev')), 'build', 'an app change on a Dev branch still builds');
  assert.equal(run(appOnStaging), 'build', 'a staging branch is unchanged by Dev');
  const sameName = add('src/dev-again.ts', 'app on Dev again');
  inRepo('update-ref', 'refs/heads/origin/Dev', sameName);
  assert.equal(run(sameName), 'build', 'a local branch named origin/Dev never stands in for the base');
  inRepo('update-ref', '-d', 'refs/heads/origin/Dev');
  inRepo('checkout', '-q', '-b', 'hotfix', mainTip);
  assert.equal(run(add('docs/hotfix.md', 'hotfix docs')), 'skip', 'a docs-only hotfix from main skips');
  assert.equal(run(add('src/fix.ts', 'hotfix app')), 'build', 'an app hotfix from main builds');
} finally {
  rmSync(forks, { recursive: true, force: true });
}

// A move out of src/ must still build: rename detection would report only the new path.
const repo = tempDir('crx-prepush-move-');
try {
  const inRepo = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, encoding: 'utf8' }).trim();
  inRepo('init', '-q');
  mkdirSync(path.join(repo, 'src')); mkdirSync(path.join(repo, 'scripts'));
  writeFileSync(path.join(repo, 'src/value.ts'), 'export const value = 1;\n');
  inRepo('add', '.'); inRepo('commit', '-qm', 'base');
  const before = inRepo('rev-parse', 'HEAD');
  inRepo('mv', 'src/value.ts', 'scripts/value.ts'); inRepo('commit', '-qm', 'move');
  const moved = spawnSync(process.execPath, [path.resolve('scripts/prepush-needs-build.mjs')],
    { cwd: repo, input: `refs/heads/x ${inRepo('rev-parse', 'HEAD')} refs/heads/x ${before}\n`, encoding: 'utf8' }).stdout.trim();
  assert.equal(moved, 'build', 'moving a file out of src/ must build');
} finally {
  rmSync(repo, { recursive: true, force: true });
}

// The containment test drives .husky/pre-push with node and npm stubbed, and its Windows CI job has no
// node_modules: a plain folder test there failed CI on PR #2112. Hook checks must ask through node.
const prePushHook = readFileSync('.husky/pre-push', 'utf8');
assert.doesNotMatch(prePushHook, /\[\s*!?\s*-[defs]\s+["']?node_modules/,
  'pre-push must check packages through node, not a [ -d node_modules/... ] test');

// The slow checks run side by side (2026-12-22 retro). Drive the real hook with every check stubbed: they
// must overlap, the build must wait for the scan, and each one alone must block the push. Runs under sh, as
// git runs the hook (dash on the Linux CI machines, Git Bash on Windows).
const shell = process.platform === 'win32' ? 'C:\\Program Files\\Git\\bin\\sh.exe' : 'sh';
if (process.platform === 'win32' && !existsSync(shell)) {
  console.log('SKIP - Git for Windows is not in its usual folder, so the hook itself was not run.');
} else {
  // Each stub marks its start, waits up to 20 seconds for the other three, then passes or fails.
  const stubs = `
check() {
  touch "$MARKS/$1.start"
  tries=0
  while [ "$(ls "$MARKS" | grep -c start)" -lt "$OVERLAP" ]; do
    tries=$((tries + 1)); [ "$tries" -gt 200 ] && { echo "$1 ran alone"; return 1; }
    sleep 0.1
  done
  case " $FAIL " in *" $1 "*) echo "$1 broke"; return 42 ;; esac
  touch "$MARKS/$1.done"
}
git() { return 0; }
tar() { return 1; }
node() {
  case "$*" in
    *--map) echo "$MAP" ;;
    *--pins) if [ -n "$PINS_REPO" ]; then (cd "$PINS_REPO" && command node "$PINS_SCRIPT" --pins); else echo "$PINS"; fi ;;
    *--freshness) env | grep -E '^GIT_(NO_REPLACE_OBJECTS|GRAFT_FILE|ADVICE)=' | sort > "$MARKS/settings"; echo "$FRESHNESS" ;;
    *--registry) echo "$REGISTRY" ;;
    *--edge-tests) [ "$FAIL" != edge-list ] ;;
    *private-artifacts.mjs*) check containment ;;
    "scripts/prepush-needs-build.mjs") [ "$APP" = no ] && echo skip; return 0 ;;
    *) return 0 ;;
  esac
}
npx() { check list; }
npm() {
  case "$2" in
    build) touch "$MARKS/build"; [ -f "$MARKS/containment.done" ] || { echo "build ran before the scan passed"; return 1; }; [ "$FAIL" != build ] ;;
    check:code-health) check code-health ;;
    *) check "$2" ;;
  esac
}
. .husky/pre-push`;
  // Every hook run has its own marks and log folders, so they all run at once, a few at a time.
  const runHook = async ({ fail = 'none', app = 'yes', overlap = '4', map = 'skip', pins = 'skip', freshness = 'skip', registry = 'skip', pinsRepo = '', refs = 'refs/heads/x abc refs/heads/x def' } = {}) => {
    const marks = tempDir('crx-prepush-marks-');
    const logs = tempDir('crx-prepush-logs-');
    try {
      const run = await new Promise((resolve, reject) => {
        const child = spawn(shell, ['-c', stubs, '.husky/pre-push', 'origin', 'https://example.invalid/r.git'], {
          env: { ...process.env, MARKS: marks.replaceAll('\\', '/'), TMPDIR: logs.replaceAll('\\', '/'), FAIL: fail, APP: app, OVERLAP: overlap, MAP: map,
            PINS: pins, FRESHNESS: freshness, REGISTRY: registry, PINS_REPO: pinsRepo.replaceAll('\\', '/'),
            PINS_SCRIPT: path.resolve('scripts/prepush-needs-build.mjs').replaceAll('\\', '/'), GIT_NO_REPLACE_OBJECTS: undefined, GIT_GRAFT_FILE: undefined, GIT_ADVICE: undefined },
        });
        let out = '';
        child.stdout.setEncoding('utf8').on('data', (chunk) => { out += chunk; });
        child.stderr.setEncoding('utf8').on('data', (chunk) => { out += chunk; });
        child.on('error', reject);
        child.on('close', (status) => resolve({ status, out }));
        child.stdin.end(`${refs}\n`);
      });
      const settings = path.join(marks, 'settings');
      return { ...run, marks: readdirSync(marks), leftovers: readdirSync(logs), settings: existsSync(settings) ? readFileSync(settings, 'utf8') : '' };
    } finally {
      rmSync(marks, { recursive: true, force: true });
      rmSync(logs, { recursive: true, force: true });
    }
  };
  // The checks must judge the commit as it is stored, whatever this computer shows in its place.
  const storedRepo = tempDir('crx-prepush-stored-');
  const inStored = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: storedRepo, env: scratchHookEnvironment(storedRepo), encoding: 'utf8' }).trim();
  inStored('init', '-q');
  inStored('commit', '-qm', 'base', '--allow-empty');
  const storedBase = inStored('rev-parse', 'HEAD');
  mkdirSync(path.join(storedRepo, 'supabase/migrations'), { recursive: true });
  writeFileSync(path.join(storedRepo, 'supabase/migrations/20260102000000_made_up.sql'), 'select 1;\n');
  inStored('add', '.'); inStored('commit', '-qm', 'migration');
  const storedTip = inStored('rev-parse', 'HEAD');
  inStored('replace', storedTip, storedBase);
  const messages = {
    containment: 'PRIVATE ARTIFACT CONTAINMENT FAILED', list: 'WHOLE-APP LIST TESTS FAILED', typecheck: 'TYPE CHECK FAILED',
    'code-health': 'CODE-HEALTH CHECK FAILED', build: 'BUILD FAILED',
  };
  const cases = {
    good: {},
    ...Object.fromEntries(Object.keys(messages).map((fail) => [fail, { fail }])),
    two: { fail: 'list code-health' },
    early: { map: 'check', overlap: '1', fail: 'containment' },
    docs: { app: 'no', overlap: '1' },
    docsBadScan: { app: 'no', overlap: '1', fail: 'containment' },
    blankMap: { app: 'no', overlap: '1', map: '' },
    blankPins: { app: 'no', overlap: '1', pins: '' },
    blankFreshness: { app: 'no', overlap: '1', freshness: '' },
    blankRegistry: { app: 'no', overlap: '1', registry: '', fail: 'list' },
    noEdgeList: { app: 'no', overlap: '1', fail: 'edge-list' },
    stored: { app: 'no', overlap: '1', pinsRepo: storedRepo, refs: `refs/heads/x ${storedTip} refs/heads/x ${storedBase}` },
  };
  const queue = Object.entries(cases);
  const results = {};
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) results[next[0]] = await runHook(next[1]);
  }));
  assert.equal(Object.keys(results).length, Object.keys(cases).length, 'every hook case ran');
  const { good, two, early } = results;
  assert.equal(good.status, 0, `all checks passing must allow the push, and they must overlap: ${good.out}`);
  assert.equal(good.settings, 'GIT_ADVICE=0\nGIT_GRAFT_FILE=/dev/null\nGIT_NO_REPLACE_OBJECTS=1\n', 'the settings every check in the hook receives');
  assert(good.marks.includes('build'), 'an app push must build');
  assert.deepEqual(good.leftovers, [], 'the hook must remove its log folder');
  for (const [fail, message] of Object.entries(messages)) {
    const bad = results[fail];
    assert.equal(bad.status, 1, `a failing ${fail} check must block the push: ${bad.out}`);
    assert(bad.out.includes(message), `a failing ${fail} check must say so: ${bad.out}`);
    assert.deepEqual(bad.leftovers, [], `the hook must remove its log folder after a failing ${fail} check`);
  }
  assert(!results.containment.marks.includes('build'), 'a failed scan must stop the build');
  assert.equal(two.status, 1);
  assert(two.out.includes(messages.list) && two.out.includes(messages['code-health']), `one push must report every failed check: ${two.out}`);
  // A quick check that fails while the scan is still running must not hide the scan's own failure.
  assert.equal(early.status, 1);
  assert(early.out.includes('WORKFLOW MAP OUT OF DATE') && early.out.includes('containment broke') && early.out.includes(messages.containment),
    `an early stop must still show the scan's result: ${early.out}`);
  assert(!early.marks.includes('typecheck.start'), 'a failed quick check must stop before the slow app checks');
  // Only the answer "skip" skips a check; the stubbed archive makes each check that runs fail.
  for (const [name, message] of Object.entries({
    blankMap: 'WORKFLOW MAP OUT OF DATE', blankPins: 'MIGRATION SQL SHA256 PIN WRONG', blankFreshness: 'LIVE-STATE DOC STAMP STALE',
    blankRegistry: 'CONTRACT TESTS FAILED', noEdgeList: 'COULD NOT LIST THE EDGE FUNCTION SOURCE TESTS', stored: 'MIGRATION SQL SHA256 PIN WRONG',
  })) {
    assert.equal(results[name].status, 1, `${name} must run its check: ${results[name].out}`);
    assert(results[name].out.includes(message), `${name} must run its check: ${results[name].out}`);
  }
  // A push with no app files runs only the scan, and the scan must still block it.
  assert.equal(results.docs.status, 0, 'a clean docs push must pass');
  assert.equal(results.docsBadScan.status, 1, 'a failed scan must block a docs push');
}

console.log('PASS - pre-push skips the build and the map check only when none of their inputs changed, and its slow checks overlap and each one blocks.');
