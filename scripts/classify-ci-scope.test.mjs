#!/usr/bin/env node

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tempDir } from './lib/test-temp-dir.mjs';
import {
  applyDraftWindowsHold,
  applyPriorFullProof,
  classifyCiScope,
  classifyPathList,
  classifyPullRequestEvent,
  draftProofArtifactName,
  fullProofArtifactName,
  parseProofWaitMs,
  isDraftPullRequest,
  isFastDocumentationPath,
  parseChangedEntries,
  parseChangedPaths,
  runClassifier,
  verifyPriorFullCiProof,
} from './classify-ci-scope.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let assertions = 0;
function equal(actual, expected, message) {
  assert.equal(actual, expected, message);
  assertions += 1;
}

function throws(callback, message) {
  assert.throws(callback, undefined, message);
  assertions += 1;
}

function git(root, args) {
  const result = spawnSync('git', ['-C', root, ...args], {
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout.trim();
}

function write(root, relativePath, contents) {
  const absolutePath = path.join(root, ...relativePath.split('/'));
  mkdirSync(path.dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, contents, 'utf8');
}

function markdownFilesUnder(relativeRoot) {
  const absoluteRoot = path.join(REPO_ROOT, ...relativeRoot.split('/'));
  if (!existsSync(absoluteRoot)) return [];
  const found = [];
  const visit = (absoluteDirectory, relativeDirectory) => {
    for (const entry of readdirSync(absoluteDirectory, { withFileTypes: true })) {
      const absolute = path.join(absoluteDirectory, entry.name);
      const relative = `${relativeDirectory}/${entry.name}`;
      if (entry.isDirectory()) visit(absolute, relative);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) found.push(relative);
    }
  };
  visit(absoluteRoot, relativeRoot);
  return found;
}

function commitAll(root, message) {
  git(root, ['add', '-A']);
  git(root, ['commit', '-m', message]);
  return git(root, ['rev-parse', 'HEAD']);
}

function createRepo() {
  const root = tempDir('crx-ci-scope-');
  git(root, ['init', '--initial-branch=main', '--template=']);
  const isolatedHooks = path.join(root, '.git', 'test-hooks');
  mkdirSync(isolatedHooks, { recursive: true });
  git(root, ['config', '--local', 'core.hooksPath', isolatedHooks]);
  git(root, ['config', '--local', 'commit.gpgSign', 'false']);
  git(root, ['config', '--local', 'tag.gpgSign', 'false']);
  git(root, ['config', '--local', 'user.email', 'ci-scope@example.invalid']);
  git(root, ['config', '--local', 'user.name', 'CI Scope Test']);
  write(root, 'README.md', '# project\n');
  write(root, 'docs/audits/evidence.md', '# baseline\n');
  write(root, 'docs/CHANGELOG.md', '# changelog\n');
  write(root, 'docs/manual/KNOWN_ISSUES.md', '# known issues\n');
  write(root, 'src/example.ts', 'export const value = 1;\n');
  const base = commitAll(root, 'baseline');
  return { root, base };
}

const safePaths = [
  'README.md',
  'docs/CHANGELOG.md',
  'docs/changelog.d/2026-08-26-docs-fast-lane.md',
];
for (const candidate of safePaths) equal(isFastDocumentationPath(candidate), true, candidate);

const protectedPaths = [
  'AGENTS.md',
  'CLAUDE.md',
  '.coderabbit.yaml',
  '.claude/skills/example/SKILL.md',
  '.codex/hooks/example.mjs',
  '.github/workflows/ci.yml',
  '.husky/pre-push',
  'package.json',
  'scripts/classify-ci-scope.mjs',
  'supabase/migrations/20260826000000_example.sql',
  'src/App.tsx',
  'docs/app-workflow-map.html',
  'docs/changelog.d/README.md',
  'docs/changelog.d/2026-13-26-impossible-date.md',
  'docs/changelog.d/2026-08-26-Bad-Slug.md',
  'docs/manual/DECISION_LOG.md',
  'docs/manual/AGENT_ONBOARDING.md',
  'docs/manual/KNOWN_ISSUES.md',
  'docs/archive/2026/report.md',
  'docs/audits/2026/report.md',
  'docs/handoffs/next.md',
  'docs/loops/review.md',
  'docs/plans/build.md',
  'docs/reference/migration-history.md',
  'docs/workflows/SAFE_DEVELOPMENT_RULES.md',
  'docs/audits/report.MD',
  'docs/audits/AGENTS.md',
  'docs/audits/AGENTS.override.md',
  'docs/audits/agents.OVERRIDE.md',
  'docs/audits/nested/AgEnTs.OvErRiDe.md',
  'docs/handoffs/agents.md',
  'docs/plans/ClAuDe.md',
  'docs/loops/CLAUDE.local.md',
  'docs/loops/claude.review.override.md',
  'docs/archive/GEMINI.md',
  'docs/archive/SKILL.md',
  'docs/audits/copilot-instructions.md',
  'docs/audits/.claude/instructions.md',
  'docs/audits/.CoDeX/instructions.md',
  'docs/handoffs/.agents/skills/reviewer.md',
  'docs/plans/.github/pull_request_template.md',
  'docs/loops/.HUSKY/instructions.md',
  'docs/audits/../plans/report.md',
  'docs\\audits\\report.md',
  '/docs/audits/report.md',
];
for (const candidate of protectedPaths) equal(isFastDocumentationPath(candidate), false, candidate);

const agentConsumedDocs = [
  'docs/archive',
  'docs/audits',
  'docs/build-loops',
  'docs/handoffs',
  'docs/loops',
  'docs/plans',
].flatMap(markdownFilesUnder);
equal(agentConsumedDocs.length > 0, true, 'agent-consumed documentation inventory must not be empty');
for (const candidate of agentConsumedDocs) {
  equal(isFastDocumentationPath(candidate), false, `agent-consumed document must run full CI: ${candidate}`);
}

equal(classifyPathList([]).fullCi, true, 'empty diff must run full CI');
equal(classifyPathList(['README.md', 'docs/CHANGELOG.md']).docsOnly, true, 'ordinary passive records');
equal(classifyPathList(['README.md', 'src/App.tsx']).fullCi, true, 'mixed changes');
equal(classifyPathList(Array.from({ length: 5001 }, () => 'README.md')).reason, 'changed-path-limit', 'path limit');
throws(() => parseChangedPaths(Buffer.from('M\0docs/audits/a.md')), 'unterminated git output');
throws(
  () => parseChangedPaths(Buffer.from([0x4d, 0x00, 0x64, 0x6f, 0x63, 0x73, 0x2f, 0xff, 0x00])),
  'non-UTF-8 git path',
);
equal(
  parseChangedEntries(Buffer.from('A\0docs/changelog.d/2026-08-26-new.md\0'))[0].status,
  'A',
  'status parser must preserve additions',
);

const readyPr = { action: 'opened', pull_request: { draft: false } };
const draftPr = { action: 'opened', pull_request: { draft: true } };
equal(classifyPullRequestEvent('push', {}).route, 'code', 'pushes use code routing');
equal(classifyPullRequestEvent('pull_request', readyPr).route, 'code', 'ready opened PR uses code routing');
equal(classifyPullRequestEvent('pull_request', draftPr).route, 'code', 'opened draft still requires code proof');
equal(
  classifyPullRequestEvent('pull_request', { action: 'synchronize', pull_request: { draft: true } }).route,
  'code',
  'draft synchronize still requires code proof',
);
equal(
  classifyPullRequestEvent('pull_request', { action: 'ready_for_review', pull_request: { draft: false } }).route,
  'force-full',
  'ready-for-review forces full proof',
);
for (const changes of [{ title: { from: 'old' } }, { body: { from: 'old' } }, { title: { from: 'old' }, body: { from: 'old' } }]) {
  equal(
    classifyPullRequestEvent('pull_request', { action: 'edited', changes, pull_request: { draft: false } }).route,
    'metadata',
    'title/body-only edits are metadata candidates',
  );
}
for (const changes of [{ base: { ref: { from: 'release' } } }, {}, { labels: { from: [] } }, null]) {
  equal(
    classifyPullRequestEvent('pull_request', { action: 'edited', changes, pull_request: { draft: false } }).route,
    'force-full',
    'base or ambiguous edits force full proof',
  );
}
equal(
  classifyPullRequestEvent('pull_request', { action: 'edited', changes: { base: { ref: { from: 'release' } } }, pull_request: { draft: true } }).route,
  'force-full',
  'base edits force full proof even while draft',
);

const proofBase = 'a'.repeat(40);
const proofHead = 'b'.repeat(40);
const proofName = fullProofArtifactName(proofBase, proofHead);
equal(proofName, `crx-full-ci-proof-${proofBase}-${proofHead}`, 'full proof artifact binds base and head');
const artifactListing = runId => ({
  total_count: 1,
  artifacts: [{
    name: proofName,
    expired: false,
    created_at: '2026-08-27T00:00:00Z',
    workflow_run: { id: runId, head_sha: proofHead },
  }],
});
const workflowRun = (runId, overrides = {}) => ({
  id: runId,
  status: 'completed',
  conclusion: 'success',
  event: 'pull_request',
  path: '.github/workflows/ci.yml',
  head_sha: proofHead,
  created_at: `2026-08-27T${String(runId % 24).padStart(2, '0')}:00:00Z`,
  pull_requests: [{ base: { sha: proofBase }, head: { sha: proofHead } }],
  ...overrides,
});
const workflowRunListing = runs => ({ total_count: runs.length, workflow_runs: runs });
const response = (payload, ok = true, status = 200) => ({ ok, status, json: async () => payload });
equal(
  await verifyPriorFullCiProof({
    repository: 'masonwells1/CRX_Manager_V1.0',
    baseSha: proofBase,
    headSha: proofHead,
    currentRunId: '999',
    fetchImpl: async url => url.includes('/actions/workflows/')
      ? response(workflowRunListing([workflowRun(321)]))
      : response(artifactListing(321)),
  }),
  true,
  'successful prior full workflow proof is accepted',
);
equal(
  await verifyPriorFullCiProof({
    repository: 'masonwells1/CRX_Manager_V1.0',
    baseSha: proofBase,
    headSha: proofHead,
    currentRunId: '321',
    fetchImpl: async url => url.includes('/actions/workflows/')
      ? response(workflowRunListing([workflowRun(321)]))
      : response(artifactListing(321)),
  }),
  false,
  'current workflow cannot attest itself',
);
equal(
  await verifyPriorFullCiProof({
    repository: 'masonwells1/CRX_Manager_V1.0',
    baseSha: proofBase,
    headSha: proofHead,
    currentRunId: '999',
    fetchImpl: async url => url.includes('/actions/workflows/')
      ? response(workflowRunListing([workflowRun(321, { conclusion: 'failure' })]))
      : response(artifactListing(321)),
  }),
  false,
  'failed prior workflow is not accepted',
);
{
  let artifactRequests = 0;
  equal(
    await verifyPriorFullCiProof({
      repository: 'masonwells1/CRX_Manager_V1.0',
      baseSha: proofBase,
      headSha: proofHead,
      currentRunId: '999',
      fetchImpl: async url => {
        if (url.includes('/actions/workflows/')) {
          return response(workflowRunListing([
            workflowRun(321, { created_at: '2026-08-27T00:00:00Z' }),
            workflowRun(654, { created_at: '2026-08-27T01:00:00Z', conclusion: 'failure' }),
          ]));
        }
        artifactRequests += 1;
        return response(artifactListing(321));
      },
    }),
    false,
    'newest failed full run blocks an older success',
  );
  equal(artifactRequests, 0, 'a newest failed run blocks proof before artifact lookup');
}
{
  equal(
    await verifyPriorFullCiProof({
      repository: 'masonwells1/CRX_Manager_V1.0',
      baseSha: proofBase,
      headSha: proofHead,
      currentRunId: '999',
      fetchImpl: async url => {
        if (url.includes('/actions/workflows/')) {
          return response(workflowRunListing([
            workflowRun(321, { created_at: '2026-08-27T00:00:00Z' }),
            workflowRun(654, { created_at: '2026-08-27T01:00:00Z' }),
          ]));
        }
        return response(artifactListing(321));
      },
    }),
    true,
    'a newer green edit run without its own proof does not hide the older full proof',
  );
}
equal(
  applyPriorFullProof({ docsOnly: false, fullCi: true, reason: 'code', changedPaths: ['src/App.tsx'] }, 'metadata', true).fullCi,
  false,
  'metadata routing becomes cheap only with prior full proof',
);
equal(
  applyPriorFullProof({ docsOnly: false, fullCi: true, reason: 'code', changedPaths: ['src/App.tsx'] }, 'metadata', false).fullCi,
  true,
  'metadata routing without prior proof preserves full CI',
);
equal(
  applyPriorFullProof({ docsOnly: false, fullCi: true, reason: 'code', changedPaths: ['src/App.tsx'] }, 'code', true).fullCi,
  true,
  'prior artifact cannot cheap-route a code event',
);
equal(
  await verifyPriorFullCiProof({
    repository: 'masonwells1/CRX_Manager_V1.0',
    baseSha: proofBase,
    headSha: proofHead,
    currentRunId: '999',
    fetchImpl: async url => url.includes('/actions/workflows/')
      ? response(workflowRunListing([workflowRun(321)]))
      : response({ ...artifactListing(321), artifacts: [{ ...artifactListing(321).artifacts[0], expired: true }] }),
  }),
  false,
  'expired proof artifacts are rejected',
);
await assert.rejects(
  verifyPriorFullCiProof({
    repository: 'masonwells1/CRX_Manager_V1.0',
    baseSha: proofBase,
    headSha: proofHead,
    currentRunId: '999',
    fetchImpl: async () => response({}, false, 403),
  }),
  /workflow-run lookup failed/,
);
assertions += 1;

// Reuse on real event orders. `polls` is what the run listing says at each successive lookup.
{
  const draftName = draftProofArtifactName(proofBase, proofHead);
  equal(draftName, `crx-draft-ci-proof-${proofBase}-${proofHead}`, 'draft proof has its own name');
  const prove = async ({ polls, proofs = { [proofName]: 100 }, jobs = {}, ...options }) => {
    let clock = 0;
    let poll = 0;
    const seen = { sleeps: 0, tokens: new Set() };
    const verdict = await verifyPriorFullCiProof({
      repository: 'masonwells1/CRX_Manager_V1.0',
      baseSha: proofBase,
      headSha: proofHead,
      currentRunId: '500',
      now: () => clock,
      sleep: async ms => { clock += ms; seen.sleeps += 1; },
      fetchImpl: async (url, { headers }) => {
        seen.tokens.add(headers.Authorization);
        if (url.includes('/actions/workflows/')) {
          const listed = polls[Math.min(poll, polls.length - 1)];
          poll += 1;
          if (listed instanceof Error) throw listed;
          return response(workflowRunListing(listed));
        }
        const jobsOf = url.match(/\/actions\/runs\/(\d+)\/jobs/);
        if (jobsOf) return response({ total_count: jobs[jobsOf[1]] });
        const name = decodeURIComponent(new URL(url).searchParams.get('name'));
        const artifacts = name in proofs
          ? [{ name, expired: false, workflow_run: { id: proofs[name], head_sha: proofHead } }]
          : [];
        return response({ total_count: artifacts.length, artifacts });
      },
      ...options,
    });
    return { verdict, ...seen };
  };
  const running = id => workflowRun(id, { status: 'in_progress', conclusion: null });
  const cancelled = id => workflowRun(id, { conclusion: 'cancelled' });
  const wait = { waitMs: 1200000 };

  equal((await prove({ polls: [[running(600), running(500), workflowRun(100)]] })).verdict, true, 'a newer edit queued behind this one does not block reuse');
  equal((await prove({ polls: [[workflowRun(600), running(500)]], proofs: { [proofName]: 600 } })).verdict, false, 'a later run cannot vouch for an earlier one');

  const waited = await prove({ polls: [[running(100)], [running(100)], [workflowRun(100)]], ...wait, token: 'abc' });
  equal([waited.verdict, waited.sleeps].join(), 'true,2', 'an edit waits for the run in progress and reuses its pass');
  equal([...waited.tokens].join(), 'Bearer abc', 'every lookup carries the read-only token');
  equal((await prove({ polls: [[running(100)], [workflowRun(100, { conclusion: 'failure' })]], ...wait })).verdict, false, 'an edit never reuses a run that ends in failure');
  const hopeless = await prove({ polls: [[running(200), workflowRun(100, { conclusion: 'failure' })]], ...wait });
  equal([hopeless.verdict, hopeless.sleeps].join(), 'false,0', 'an older failure ends the wait at once');
  equal([...(await prove({ polls: [[workflowRun(100)]] })).tokens].join(), '', 'no token, no authorization header');
  const noWait = await prove({ polls: [[running(100)], [workflowRun(100)]] });
  equal([noWait.verdict, noWait.sleeps].join(), 'false,0', 'without a wait setting an unfinished run means full CI at once');
  const tooLong = await prove({ polls: [[running(100)]], ...wait });
  equal([tooLong.verdict, tooLong.sleeps].join(), 'false,40', 'the wait ends after its limit and falls back to full CI');

  equal((await prove({ polls: [[cancelled(200), workflowRun(100)]], jobs: { 200: 0 } })).verdict, true, 'an edit run replaced before it started is ignored');
  equal((await prove({ polls: [[cancelled(200), workflowRun(100)]], jobs: { 200: 13 } })).verdict, false, 'a run cancelled partway blocks reuse');
  equal((await prove({ polls: [[cancelled(200), workflowRun(100)]] })).verdict, false, 'an unknown job count blocks reuse');
  equal((await prove({ polls: [[cancelled(200)]], jobs: { 200: 0 } })).verdict, false, 'a replaced edit run alone proves nothing');
  equal((await prove({ polls: [[workflowRun(300), workflowRun(200, { conclusion: 'failure' }), workflowRun(100)]] })).verdict, false, 'an older failure still blocks an even older pass');
  for (const conclusion of ['timed_out', 'skipped', 'neutral', 'action_required', 'stale', null]) {
    equal((await prove({ polls: [[workflowRun(200, { conclusion }), workflowRun(100)]] })).verdict, false, `a run that ended ${conclusion} blocks reuse`);
  }
  equal((await prove({ polls: [[workflowRun(100, { head_sha: 'c'.repeat(40) })]] })).verdict, false, 'a run on another commit is ignored');
  equal((await prove({ polls: [[workflowRun(100)]], baseSha: 'd'.repeat(40) })).verdict, false, 'a pass against another base is not reused');
  equal((await prove({ polls: [[workflowRun(100, { pull_requests: [] })]] })).verdict, true, 'the proof name binds the base when GitHub lists no pull request');

  const draftProofs = { [draftName]: 100 };
  equal((await prove({ polls: [[workflowRun(100)]], proofs: draftProofs, draft: true })).verdict, true, 'an edit to a draft reuses the draft pass');
  equal((await prove({ polls: [[workflowRun(100)]], proofs: draftProofs, draft: false })).verdict, false, 'an edit to a ready PR never reuses a draft pass');
  equal((await prove({ polls: [[workflowRun(100)]], proofs: draftProofs })).verdict, false, 'draft reuse is off unless asked for');

  const blip = new Error('network blip');
  equal((await prove({ polls: [[running(100)], blip, blip, [workflowRun(100)]], ...wait })).verdict, true, 'two failed lookups while waiting are retried');
  await assert.rejects(prove({ polls: [[running(100)], blip, blip, blip], ...wait }), /network blip/);
  await assert.rejects(prove({ polls: [blip] }), /network blip/);
  await assert.rejects(prove({ polls: [[]], waitMs: 1500001 }), /invalid proof wait/);
  assertions += 3;

  equal([undefined, '', '0', '1200'].map(parseProofWaitMs).join(), '0,0,0,1200000', 'wait setting is seconds and optional');
  for (const value of ['-1', '1501', '12s', '1e3', ' 5']) throws(() => parseProofWaitMs(value), `wait setting ${value} is refused`);
}

equal(isDraftPullRequest('pull_request', { action: 'synchronize', pull_request: { draft: true } }), true, 'explicit draft PR is a draft');
equal(isDraftPullRequest('pull_request', { action: 'ready_for_review', pull_request: { draft: false } }), false, 'a PR marked ready is not a draft');
equal(isDraftPullRequest('pull_request', { action: 'synchronize', pull_request: {} }), false, 'missing draft flag runs Windows');
equal(isDraftPullRequest('pull_request', { action: 'synchronize', pull_request: { draft: 'true' } }), false, 'only a boolean draft flag counts');
equal(isDraftPullRequest('pull_request', null), false, 'invalid payload runs Windows');
equal(isDraftPullRequest('push', { pull_request: { draft: true } }), false, 'a push to main is never a draft');
equal(applyDraftWindowsHold({ fullCi: true }, false).windowsCi, true, 'full lane on a ready PR runs Windows');
equal(applyDraftWindowsHold({ fullCi: true }, true).windowsCi, false, 'full lane on a draft PR skips Windows');
equal(applyDraftWindowsHold({ fullCi: false }, false).windowsCi, false, 'documentation-only lane never runs Windows');
equal(applyDraftWindowsHold({ fullCi: true }, true).fullCi, true, 'a draft still gets the Linux full lane');

const workflow = readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
// Dev only: the check that staging and main require goes red on a PR that carries Dev's history there.
const requiredJob = workflow.slice(workflow.indexOf('\n  lint-typecheck-test:'));
const devLock = requiredJob.slice(requiredJob.indexOf('- name: Dev work stays in Dev'), requiredJob.indexOf('- name: Bind all prerequisite results'));
equal(devLock.includes("if: ${{ github.event_name == 'pull_request' && github.base_ref != 'Dev' }}"), true, 'the Dev lock runs on every PR whose base is not Dev');
equal(devLock.includes('exit 1'), true, 'the Dev lock fails the required check');
for (const requiredFragment of [
  'types: [opened, reopened, synchronize, ready_for_review, edited]',
  'name: Classify CI scope',
  'GITHUB_TOKEN: ${{ github.token }}',
  '--event-path "$GITHUB_EVENT_PATH"',
  'name: Publish exact full-CI proof',
  'crx-full-ci-proof-${{ github.event.pull_request.base.sha }}-${{ github.event.pull_request.head.sha }}',
  "github.event.action == 'edited' && 'edited' || 'code'",
  'code:false|force-full:false|error:false|metadata:false|metadata:true',
  'if ! git -C "$GITHUB_WORKSPACE" cat-file -e "${compare_base}^{commit}" 2>/dev/null; then',
  'git -C "$GITHUB_WORKSPACE" worktree add --detach "$trusted_root" "$compare_base"',
  '--github-output "$classifier_output"; then',
  'cat "$classifier_output" >> "$GITHUB_OUTPUT"',
  'needs: [phase3-private-artifact-containment, ci-scope]',
  'needs: [phase3-private-artifact-containment, ci-scope, sql-validation, lint-typecheck-build, unit-tests, regression-tests, packet-tests, phase3c-containment-windows, guard-hooks-windows, guard-hooks-windows-2]',
  'WINDOWS_PACKET_RESULT: ${{ needs.phase3c-containment-windows.result }}',
  'WINDOWS_GUARD_RESULT: ${{ needs.guard-hooks-windows.result }}',
  'CI_SCOPE_RESULT: ${{ needs.ci-scope.result }}',
  'LINT_BUILD_RESULT: ${{ needs.lint-typecheck-build.result }}',
  'UNIT_TESTS_RESULT: ${{ needs.unit-tests.result }}',
  'REGRESSION_TESTS_RESULT: ${{ needs.regression-tests.result }}',
  'test "$LINT_BUILD_RESULT" = "success"',
  'true) expected_tests="success" ;;',
  'false) expected_tests="skipped" ;;',
  '*) echo "Trusted full_ci output is invalid: $FULL_CI" >&2; exit 1 ;;',
  'test "$UNIT_TESTS_RESULT" = "$expected_tests"',
  'test "$REGRESSION_TESTS_RESULT" = "$expected_tests"',
  'test "$PACKET_TESTS_RESULT" = "$expected_tests"',
  'if: ${{ needs.ci-scope.outputs.full_ci == \'true\' }}',
  'windows_ci: ${{ steps.scope.outputs.windows_ci }}',
  'WINDOWS_CI: ${{ needs.ci-scope.outputs.windows_ci }}',
  'true:true) expected_windows="success" ;;',
  'true:false|false:false|false:true) expected_windows="skipped" ;;',
  '*) echo "Trusted windows_ci output is invalid: full_ci=$FULL_CI windows_ci=$WINDOWS_CI" >&2; exit 1 ;;',
  'test "$WINDOWS_PACKET_RESULT" = "$expected_windows"',
  'test "$WINDOWS_GUARD_RESULT" = "$expected_windows"',
  'test "$WINDOWS_GUARD_2_RESULT" = "$expected_windows"',
]) {
  equal(workflow.includes(requiredFragment), true, `workflow contract: ${requiredFragment}`);
}
equal(
  /^  lint-typecheck-test:\r?\n    name: Lint, Type Check, Test, Build\r?\n    runs-on: ubuntu-latest\r?\n    needs: \[phase3-private-artifact-containment, ci-scope, sql-validation, lint-typecheck-build, unit-tests, regression-tests, packet-tests, phase3c-containment-windows, guard-hooks-windows, guard-hooks-windows-2\]\r?\n(?:    #.*\r?\n){2}    if: \$\{\{ always\(\) \}\}/m.test(workflow),
  true,
  'required lint job must execute even after a failed dependency',
);
// The required check is a gate over parallel parts; only it may publish the
// full-CI proof, and only after binding every part's result.
{
  const jobSlice = (id) => {
    const start = workflow.indexOf(`\n  ${id}:\n`);
    equal(start >= 0, true, `workflow job ${id} exists`);
    const next = workflow.slice(start + 1).search(/\n  [a-z0-9-]+:\r?\n/);
    return next < 0 ? workflow.slice(start) : workflow.slice(start, start + 1 + next);
  };
  const gate = jobSlice('lint-typecheck-test');
  equal(gate.indexOf('Bind all prerequisite results') < gate.indexOf('Write exact full-CI proof'), true, 'gate binds part results before writing the proof');
  equal(workflow.split('name: Publish exact full-CI proof').length, 2, 'exactly one job publishes the full-CI proof');
  equal(gate.includes('name: Publish exact full-CI proof'), true, 'the required gate publishes the full-CI proof');
  for (const id of ['unit-test-shard-1', 'unit-test-shard-2', 'unit-test-shard-3', 'unit-test-shard-4', 'unit-tests', 'regression-tests', 'packet-tests']) {
    equal(
      jobSlice(id).includes("if: ${{ needs.phase3-private-artifact-containment.result == 'success' && needs.ci-scope.result == 'success' && needs.ci-scope.outputs.full_ci == 'true' }}"),
      true,
      `${id} skips only on the trusted documentation-only route`,
    );
  }
  // Draft pull requests also skip the Windows parts (Mason 2026-10-27); marking ready runs them.
  for (const id of ['phase3c-containment-windows', 'guard-hooks-windows', 'guard-hooks-windows-2']) {
    equal(
      jobSlice(id).includes("if: ${{ needs.phase3-private-artifact-containment.result == 'success' && needs.ci-scope.result == 'success' && needs.ci-scope.outputs.full_ci == 'true' && needs.ci-scope.outputs.windows_ci == 'true' }}"),
      true,
      `${id} skips only on the documentation-only route or a draft pull request`,
    );
  }
  // Only a run that included the Windows parts may publish the full-CI proof a later
  // title/body edit reuses, so a draft run is never mistaken for full proof.
  equal(
    gate.split("if: ${{ needs.ci-scope.outputs.full_ci == 'true' && needs.ci-scope.outputs.windows_ci == 'true' && github.event_name == 'pull_request' }}").length,
    3,
    'full-CI proof is written and published only after the Windows parts ran',
  );
  equal(
    gate.split("if: ${{ needs.ci-scope.outputs.full_ci == 'true' && needs.ci-scope.outputs.windows_ci == 'false' && github.event_name == 'pull_request' }}").length,
    3,
    'draft proof is written and published only by a full run that skipped Windows',
  );
  equal(gate.indexOf('Bind all prerequisite results') < gate.indexOf('Write draft CI proof'), true, 'gate binds part results before writing the draft proof');
  equal(workflow.split('name: crx-draft-ci-proof-${{ github.event.pull_request.base.sha }}-${{ github.event.pull_request.head.sha }}').length, 2, 'only the gate publishes the draft proof, under its own name');
  // The wait must end well before the job limit, or a slow run turns the required check red.
  const scopeJob = jobSlice('ci-scope');
  const waitSeconds = Number(scopeJob.match(/CI_PROOF_WAIT_SECONDS: '(\d+)'/)?.[1]);
  equal(parseProofWaitMs(String(waitSeconds)), waitSeconds * 1000, 'the workflow wait is a value the classifier accepts');
  equal(Number(scopeJob.match(/timeout-minutes: (\d+)/)?.[1]) * 60 >= waitSeconds + 300, true, 'the scope job outlasts its wait by five minutes');
  equal(/\n    permissions:\r?\n      contents: read\r?\n      actions: read\r?\n    outputs:/.test(scopeJob), true, 'the scope job token is read-only');
  // An older trusted-base classifier emits no windows_ci; both fallbacks run Windows.
  equal(workflow.split("echo 'windows_ci=true'").length, 3, 'bootstrap and pre-seeded routes run Windows');
  equal(jobSlice('lint-typecheck-build').includes("if: ${{ needs.phase3-private-artifact-containment.result == 'success' && needs.ci-scope.result == 'success' }}"), true, 'lint/build part runs in both lanes');
  equal(jobSlice('unit-tests').includes('needs: [phase3-private-artifact-containment, ci-scope, unit-test-shard-1, unit-test-shard-2, unit-test-shard-3, unit-test-shard-4]'), true, 'unit-tests cannot pass unless every shard passed');
  for (const shard of [1, 2, 3, 4]) {
    equal(jobSlice(`unit-test-shard-${shard}`).includes(`VITEST_SHARD: ${shard}`), true, `shard ${shard} runs its own share of the files`);
    equal(jobSlice(`unit-test-shard-${shard}`).includes(`name: Unit Tests (Vitest shard ${shard} of 4)`), true, `shard ${shard} has a fixed check name`);
  }
  equal(jobSlice('unit-test-shard-1').includes('--shard=${{ env.VITEST_SHARD }}/4'), true, 'the shared steps run the shard that job names');
  // A matrix job cancelled before it expands reports a check named with the raw
  // expression. No later run replaces that name, so the merge gates stay red.
  equal(workflow.includes('matrix'.concat('.')), false, 'no job name depends on a matrix expansion');
  equal(jobSlice('unit-tests').includes('npx vitest run --merge-reports --coverage'), true, 'merged Vitest coverage runs in the unit-tests part');
  equal(jobSlice('unit-tests').includes('find .vitest/blob -type f | wc -l)" -eq 4'), true, 'the merge requires all four shards');
  equal(/--coverage\.thresholds\./.test(jobSlice('unit-tests')), false, 'the real coverage ratchet applies to the merged total');
  equal(jobSlice('regression-tests').includes('run: node scripts/run-correction-guards.mjs'), true, 'guard regressions run on Ubuntu');
  equal(jobSlice('guard-hooks-windows').includes('run: node scripts/run-correction-guards.mjs "--shard=$env:GUARD_SHARD"'), true, 'guard regressions run on Windows');
  // Both halves must run, each with its own number, or some suites run nowhere on Windows.
  equal(jobSlice('guard-hooks-windows').includes('GUARD_SHARD: 1/2'), true, 'the first Windows guard job runs half 1');
  equal(jobSlice('guard-hooks-windows-2').includes('GUARD_SHARD: 2/2'), true, 'the second Windows guard job runs half 2');
  equal(jobSlice('guard-hooks-windows-2').includes('steps: *windows-guard-steps'), true, 'both Windows guard jobs run the same steps');
  equal(jobSlice('phase3c-containment-windows').includes('run: node scripts/supplier-pricing-phase3-private-artifacts.test.mjs'), true, 'packet regressions run on Windows');

  // Behavior: run the ACTUAL "Bind all prerequisite results" shell from ci.yml under Bash.
  const bindStep = gate.slice(gate.indexOf('Bind all prerequisite results'));
  const bindRun = bindStep.slice(bindStep.indexOf('        run: |') + '        run: |'.length).split(/\r?\n      - name:/)[0];
  const bindScript = bindRun.split(/\r?\n/).map((line) => line.replace(/^ {10}/, '')).join('\n');
  equal(bindScript.includes('case "$FULL_CI:$WINDOWS_CI" in'), true, 'extracted the real required-check shell');
  const bindBash = process.platform === 'win32'
    ? ['C:\\Program Files\\Git\\bin\\bash.exe'].find((candidate) => existsSync(candidate))
    : 'bash';
  if (bindBash) {
    const bindGate = (fullCi, windowsCi, windowsResult, testsResult, packetResult = testsResult, windowsGuard2Result = windowsResult) => spawnSync(bindBash, ['-c', bindScript], {
      encoding: 'utf8',
      windowsHide: true,
      env: {
        ...process.env,
        CONTAINMENT_RESULT: 'success',
        CI_SCOPE_RESULT: 'success',
        SQL_VALIDATION_RESULT: 'success',
        LINT_BUILD_RESULT: 'success',
        UNIT_TESTS_RESULT: testsResult,
        REGRESSION_TESTS_RESULT: testsResult,
        PACKET_TESTS_RESULT: packetResult,
        WINDOWS_PACKET_RESULT: windowsResult,
        WINDOWS_GUARD_RESULT: windowsResult,
        WINDOWS_GUARD_2_RESULT: windowsGuard2Result,
        FULL_CI: fullCi,
        WINDOWS_CI: windowsCi,
      },
    });
    const bindCases = [
      // [full_ci, windows_ci, tests result, windows result, passes]
      ['true', 'true', 'success', 'success', true],
      ['true', 'true', 'success', 'skipped', false],
      ['true', 'false', 'success', 'skipped', true],
      ['true', 'false', 'success', 'success', false],
      ['false', 'false', 'skipped', 'skipped', true],
      ['false', 'true', 'skipped', 'skipped', true], // older classifier, docs-only: pre-seeded windows_ci=true
      ['false', 'true', 'skipped', 'success', false],
      ['true', '', 'success', 'success', false],
      ['true', 'maybe', 'success', 'success', false],
      ['', 'true', 'skipped', 'skipped', false],
      ['yes', 'false', 'skipped', 'skipped', false],
    ];
    for (const [fullCi, windowsCi, testsResult, windowsResult, passes] of bindCases) {
      const result = bindGate(fullCi, windowsCi, windowsResult, testsResult);
      equal(result.error, undefined, `bash ran for full_ci=${fullCi} windows_ci=${windowsCi}`);
      equal(
        result.status === 0,
        passes,
        `required check full_ci=${fullCi} windows_ci=${windowsCi} tests=${testsResult} windows=${windowsResult}: ${result.stderr}`,
      );
    }
    // One new part failing alone must turn the required check red.
    equal(bindGate('true', 'true', 'success', 'success').status, 0, 'every part green passes');
    equal(bindGate('true', 'true', 'success', 'success', 'failure').status === 0, false, 'a failed packet job is red');
    equal(bindGate('true', 'true', 'success', 'success', 'success', 'failure').status === 0, false, 'a failed second Windows guard job is red');
    equal(bindGate('true', 'true', 'success', 'success', 'success', 'cancelled').status === 0, false, 'a cancelled second Windows guard job is red');
  }
  for (const run of ['npm run lint', 'npm run typecheck', 'npm run build', 'node scripts/npm-audit-gate.test.mjs && node scripts/npm-audit-gate.mjs', 'npm run test:ci-scope', 'npm run check:docs']) {
    equal(jobSlice('lint-typecheck-build').includes(`run: ${run}`), true, `lint/build part runs ${run}`);
  }
  equal(jobSlice('packet-tests').includes('run: npm run test:supplier-pricing-phase3c-packet'), true, 'packet regressions run on Ubuntu');
  for (const run of ['npm run check:pricing-phase2-live-smoke', 'npm run check:smoke-product-inserts', 'npm run check:smoke-not-null-inserts', 'node scripts/run-correction-guards.mjs test:agent-workflows', 'npm run test:contracts']) {
    equal(jobSlice('regression-tests').includes(`run: ${run}`), true, `regression part runs ${run}`);
  }
}
equal(
  /name: Documentation consistency\r?\n(?:\s+env:\r?\n\s+DOCS_FRESHNESS_BASE: [^\r\n]+\r?\n)?\s+run: npm run check:docs/.test(workflow),
  true,
  'documentation consistency must run in both lanes',
);
equal(
  /- name: Phase 3C private-artifact regression tests\r?\n\s+if: \$\{\{ needs\.ci-scope\.outputs\.full_ci == 'true' \}\}\r?\n\s+run: npm run test:supplier-pricing-phase3c-packet/.test(workflow),
  true,
  'Phase 3C packet regressions must remain explicit in the trusted full lane',
);

const disposables = [];
try {
  {
    const { root, base } = createRepo();
    disposables.push(root);
    write(root, 'README.md', '# changed\n');
    const head = commitAll(root, 'ordinary docs');
    const result = classifyCiScope({ repoRoot: root, eventName: 'pull_request', baseSha: base, headSha: head });
    equal(result.docsOnly, true, 'real docs diff must use fast lane');
    equal(result.changedPaths.length, 1, 'real docs diff path count');
  }

  {
    const { root, base } = createRepo();
    disposables.push(root);
    write(root, 'src/example.ts', 'export const value = 2;\n');
    const head = commitAll(root, 'code change');
    equal(
      classifyCiScope({ repoRoot: root, eventName: 'pull_request', baseSha: base, headSha: head, eventRoute: 'code' }).fullCi,
      true,
      'draft status cannot bypass code-path proof',
    );
    equal(
      classifyCiScope({ repoRoot: root, eventName: 'pull_request', baseSha: base, headSha: head, eventRoute: 'force-full' }).fullCi,
      true,
      'forced event routing overrides path-based shortcuts',
    );
  }

  {
    const { root, base } = createRepo();
    disposables.push(root);
    write(root, 'src/example.ts', 'export const value = 3;\n');
    const head = commitAll(root, 'base-edit integration fixture');
    const eventPath = path.join(root, 'base-edit-event.json');
    const outputPath = path.join(root, 'base-edit-output.txt');
    writeFileSync(eventPath, JSON.stringify({
      action: 'edited',
      changes: { base: { ref: { from: 'release' } } },
      pull_request: { draft: false },
    }), 'utf8');
    const result = await runClassifier({
      repoRoot: root,
      eventName: 'pull_request',
      baseSha: base,
      headSha: head,
      githubOutput: outputPath,
      eventPath,
      repository: 'masonwells1/CRX_Manager_V1.0',
      currentRunId: '999',
    });
    equal(result.fullCi, true, 'CLI wiring forces full proof for a base edit');
    equal(readFileSync(outputPath, 'utf8').includes('event_route=force-full'), true, 'CLI output records forced base-edit routing');
  }

  {
    const { root, base } = createRepo();
    disposables.push(root);
    write(root, 'src/example.ts', 'export const value = 31;\n');
    const head = commitAll(root, 'malformed-event integration fixture');
    const eventPath = path.join(root, 'malformed-event.json');
    const outputPath = path.join(root, 'malformed-event-output.txt');
    writeFileSync(eventPath, '{not valid json', 'utf8');
    const result = await runClassifier({
      repoRoot: root,
      eventName: 'pull_request',
      baseSha: base,
      headSha: head,
      githubOutput: outputPath,
      eventPath,
      repository: 'masonwells1/CRX_Manager_V1.0',
      currentRunId: '999',
    });
    equal(result.fullCi, true, 'malformed event payload wiring preserves full CI');
    equal(result.eventRoute, 'error', 'malformed event payload emits the accepted error route');
    equal(readFileSync(outputPath, 'utf8').includes('event_route=error'), true, 'CLI output records the fail-closed error route');
    equal(readFileSync(outputPath, 'utf8').includes('windows_ci=true'), true, 'malformed event payload still runs Windows');
  }

  for (const [draft, action, expectedWindows] of [[true, 'synchronize', false], [false, 'synchronize', true], [false, 'ready_for_review', true]]) {
    const { root, base } = createRepo();
    disposables.push(root);
    write(root, 'src/example.ts', `export const value = ${expectedWindows ? 41 : 42};\n`);
    const head = commitAll(root, `draft=${draft} ${action} integration fixture`);
    const eventPath = path.join(root, 'draft-event.json');
    const outputPath = path.join(root, 'draft-output.txt');
    writeFileSync(eventPath, JSON.stringify({ action, pull_request: { draft } }), 'utf8');
    const result = await runClassifier({
      repoRoot: root,
      eventName: 'pull_request',
      baseSha: base,
      headSha: head,
      githubOutput: outputPath,
      eventPath,
      repository: 'masonwells1/CRX_Manager_V1.0',
      currentRunId: '999',
    });
    equal(result.fullCi, true, `code change on draft=${draft} ${action} keeps the Linux full lane`);
    equal(result.windowsCi, expectedWindows, `draft=${draft} ${action} windows_ci`);
    equal(readFileSync(outputPath, 'utf8').includes(`windows_ci=${expectedWindows}`), true, `CLI output records windows_ci=${expectedWindows}`);
  }

  {
    const { root, base } = createRepo();
    disposables.push(root);
    write(root, 'src/example.ts', 'export const value = 4;\n');
    const head = commitAll(root, 'metadata integration fixture');
    const eventPath = path.join(root, 'metadata-event.json');
    const outputPath = path.join(root, 'metadata-output.txt');
    writeFileSync(eventPath, JSON.stringify({
      action: 'edited',
      changes: { title: { from: 'old title' } },
      pull_request: { draft: false },
    }), 'utf8');
    let sawAbortSignal = false;
    const artifactName = fullProofArtifactName(base, head);
    const result = await runClassifier({
      repoRoot: root,
      eventName: 'pull_request',
      baseSha: base,
      headSha: head,
      githubOutput: outputPath,
      eventPath,
      repository: 'masonwells1/CRX_Manager_V1.0',
      currentRunId: '999',
    }, {
      fetchImpl: async (url, options) => {
        sawAbortSignal = options.signal instanceof AbortSignal;
        if (url.includes('/actions/workflows/')) {
          return response({
            total_count: 1,
            workflow_runs: [{
              id: 777,
              status: 'completed',
              conclusion: 'success',
              event: 'pull_request',
              path: '.github/workflows/ci.yml',
              head_sha: head,
              created_at: '2026-08-27T02:00:00Z',
              pull_requests: [{ base: { sha: base }, head: { sha: head } }],
            }],
          });
        }
        if (url.includes('/actions/artifacts')) {
          return response({
            total_count: 1,
            artifacts: [{
              name: artifactName,
              expired: false,
              created_at: '2026-08-27T02:00:00Z',
              workflow_run: { id: 777, head_sha: head },
            }],
          });
        }
        throw new Error(`unexpected proof URL: ${url}`);
      },
    });
    equal(sawAbortSignal, true, 'CLI wiring bounds GitHub API requests with an abort signal');
    equal(result.fullCi, false, 'CLI wiring applies exact successful metadata proof');
    equal(readFileSync(outputPath, 'utf8').includes('prior_full_proof=true'), true, 'CLI output records accepted exact proof');
  }

  {
    const { root, base } = createRepo();
    disposables.push(root);
    write(root, 'src/example.ts', 'export const value = 5;\n');
    const head = commitAll(root, 'metadata timeout fixture');
    const eventPath = path.join(root, 'metadata-timeout-event.json');
    const outputPath = path.join(root, 'metadata-timeout-output.txt');
    writeFileSync(eventPath, JSON.stringify({
      action: 'edited',
      changes: { body: { from: 'old body' } },
      pull_request: { draft: false },
    }), 'utf8');
    const result = await runClassifier({
      repoRoot: root,
      eventName: 'pull_request',
      baseSha: base,
      headSha: head,
      githubOutput: outputPath,
      eventPath,
      repository: 'masonwells1/CRX_Manager_V1.0',
      currentRunId: '999',
    }, {
      fetchImpl: async () => { throw new Error('simulated API timeout'); },
    });
    equal(result.fullCi, true, 'CLI wiring fails closed when proof lookup times out');
    // The environment settings reach the lookup, and a bad wait value means full CI.
    for (const [waitSeconds, expectedFull] of [['1200', false], ['', true], ['soon', true]]) {
      let lookups = 0;
      let clock = 0;
      const waited = await runClassifier({
        repoRoot: root,
        eventName: 'pull_request',
        baseSha: base,
        headSha: head,
        githubOutput: outputPath,
        eventPath,
        repository: 'masonwells1/CRX_Manager_V1.0',
        currentRunId: '999',
      }, {
        env: { CI_PROOF_WAIT_SECONDS: waitSeconds, GITHUB_TOKEN: 'abc' },
        now: () => clock,
        sleep: async ms => { clock += ms; },
        fetchImpl: async (url, { headers }) => {
          equal(headers.Authorization, 'Bearer abc', 'CLI wiring passes the token');
          if (url.includes('/actions/workflows/')) {
            lookups += 1;
            return response(workflowRunListing([workflowRun(777, {
              head_sha: head,
              ...(lookups === 1 ? { status: 'in_progress', conclusion: null } : {}),
            })]));
          }
          const name = fullProofArtifactName(base, head);
          return response({ total_count: 1, artifacts: [{ name, expired: false, workflow_run: { id: 777, head_sha: head } }] });
        },
      });
      equal(waited.fullCi, expectedFull, `edit during a running CI with wait "${waitSeconds}"`);
    }
    equal(readFileSync(outputPath, 'utf8').includes('prior_full_proof=false'), true, 'CLI output records timeout fallback');
  }

  {
    const { root, base } = createRepo();
    disposables.push(root);
    write(
      root,
      'docs/changelog.d/2026-08-26-docs-fast-lane.md',
      '## 2026-08-26 - docs fast lane\n\nThe trusted classifier accepts this record.\n',
    );
    const head = commitAll(root, 'valid changelog fragment');
    equal(
      classifyCiScope({ repoRoot: root, eventName: 'pull_request', baseSha: base, headSha: head }).docsOnly,
      true,
      'valid changelog fragment must use fast lane',
    );
  }

  {
    const { root, base } = createRepo();
    disposables.push(root);
    write(
      root,
      'docs/changelog.d/2026-08-26-empty-record.md',
      '## 2026-08-26 - empty record\n',
    );
    const head = commitAll(root, 'invalid changelog fragment');
    const result = classifyCiScope({ repoRoot: root, eventName: 'pull_request', baseSha: base, headSha: head });
    equal(result.fullCi, true, 'invalid changelog content must run full CI');
    equal(result.reason, 'invalid-changelog-entry', 'invalid changelog reason');
  }

  for (const operation of ['modify', 'delete', 'rename']) {
    const { root } = createRepo();
    disposables.push(root);
    const original = 'docs/changelog.d/2026-08-25-existing-record.md';
    write(
      root,
      original,
      '## 2026-08-25 - existing record\n\nThis record belongs to an earlier change.\n',
    );
    const base = commitAll(root, 'existing changelog record');
    if (operation === 'modify') {
      write(
        root,
        original,
        '## 2026-08-25 - edited old record\n\nThis must not stand in for a new record.\n',
      );
    } else if (operation === 'delete') {
      rmSync(path.join(root, ...original.split('/')));
    } else {
      git(root, ['mv', original, 'docs/changelog.d/2026-08-26-renamed-old-record.md']);
    }
    const head = commitAll(root, `${operation} existing changelog record`);
    const result = classifyCiScope({ repoRoot: root, eventName: 'pull_request', baseSha: base, headSha: head });
    equal(result.fullCi, true, `${operation} of existing changelog record must run full CI`);
    equal(result.reason, 'non-added-changelog-entry', `${operation} changelog status reason`);
  }

  {
    const { root, base } = createRepo();
    disposables.push(root);
    git(root, ['checkout', '-b', 'docs-branch']);
    write(root, 'README.md', '# branch docs\n');
    const head = commitAll(root, 'branch docs');
    git(root, ['checkout', 'main']);
    write(root, 'src/main-only.ts', 'export const mainOnly = true;\n');
    const advancedBase = commitAll(root, 'advance base');
    git(root, ['checkout', 'docs-branch']);
    equal(
      classifyCiScope({ repoRoot: root, eventName: 'pull_request', baseSha: advancedBase, headSha: head }).docsOnly,
      true,
      'pull requests must use the three-dot merge-base change set',
    );
    equal(base.length, 40, 'fixture base is an exact SHA');
  }

  {
    const { root, base } = createRepo();
    disposables.push(root);
    write(root, 'README.md', '# changed\n');
    write(root, 'src/example.ts', 'export const value = 2;\n');
    const head = commitAll(root, 'mixed');
    equal(
      classifyCiScope({ repoRoot: root, eventName: 'pull_request', baseSha: base, headSha: head }).fullCi,
      true,
      'real mixed diff must run full CI',
    );
  }

  {
    const { root, base } = createRepo();
    disposables.push(root);
    mkdirSync(path.join(root, 'docs', 'plans'), { recursive: true });
    git(root, ['mv', 'docs/audits/evidence.md', 'docs/plans/evidence.md']);
    const head = commitAll(root, 'agent-control docs rename');
    equal(
      classifyCiScope({ repoRoot: root, eventName: 'pull_request', baseSha: base, headSha: head }).fullCi,
      true,
      'rename between agent-consumed document folders must run full CI',
    );
  }

  {
    const { root, base } = createRepo();
    disposables.push(root);
    git(root, ['mv', 'src/example.ts', 'docs/audits/example.md']);
    const head = commitAll(root, 'unsafe rename');
    equal(
      classifyCiScope({ repoRoot: root, eventName: 'pull_request', baseSha: base, headSha: head }).fullCi,
      true,
      'unsafe-to-safe rename must run full CI',
    );
  }

  {
    const { root, base } = createRepo();
    disposables.push(root);
    rmSync(path.join(root, 'README.md'));
    const head = commitAll(root, 'passive record deletion');
    equal(
      classifyCiScope({ repoRoot: root, eventName: 'push', baseSha: base, headSha: head }).docsOnly,
      true,
      'passive exact-record deletion must use fast lane',
    );
  }

  {
    const { root, base } = createRepo();
    disposables.push(root);
    equal(
      classifyCiScope({ repoRoot: root, eventName: 'push', baseSha: base, headSha: base }).fullCi,
      true,
      'empty commit range must run full CI',
    );
    equal(
      classifyCiScope({ repoRoot: root, eventName: 'push', baseSha: '0'.repeat(40), headSha: base }).fullCi,
      true,
      'unknown push base must run full CI',
    );
  }

  {
    const { root, base } = createRepo();
    disposables.push(root);
    const blob = git(root, ['hash-object', '-w', '--stdin']);
    git(root, ['update-index', '--add', '--cacheinfo', `120000,${blob},docs/CHANGELOG.md`]);
    git(root, ['commit', '-m', 'symlink-shaped docs entry']);
    const head = git(root, ['rev-parse', 'HEAD']);
    equal(
      classifyCiScope({ repoRoot: root, eventName: 'push', baseSha: base, headSha: head }).fullCi,
      true,
      'symlink-shaped docs entry must run full CI',
    );
  }

  equal(
    classifyCiScope({ repoRoot: 'Z:\\missing-ci-scope-repo', eventName: 'push', baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40) }).fullCi,
    true,
    'missing repository must run full CI',
  );
} finally {
  for (const root of disposables) rmSync(root, { recursive: true, force: true });
}

console.log(`classify-ci-scope: ${assertions} assertions passed`);
