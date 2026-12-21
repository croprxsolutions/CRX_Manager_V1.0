import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  COMMAND, GEMINI_LOGIN, LABEL, LABEL_WORKFLOW_REF, MAIN_WORKFLOW_REF, READ_ATTEMPTS, REPO,
  contextProblem, ineligible, makeGh, marker, requestBody, requestState, run,
} from './gemini-staging.mjs';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const ready = (n, over = {}) => ({ number: n, state: 'OPEN', isDraft: false, baseRefName: 'staging', headRefName: `feat/${n}`, headRefOid: A, isCrossRepository: false, title: `PR ${n}`, ...over });
const asked = (n, head = A) => ({ body: requestBody(n, head), created_at: '2026-12-15T12:00:00Z', user: { login: 'github-actions[bot]' } });
const typed = (at) => ({ body: COMMAND, created_at: at, user: { login: 'a-person' } });

// A fake GitHub. prs[n] is the PR, or a function of how many times it was read (to move it mid-run).
// fail(args) may throw to simulate an outage. Posted comments land in comments[n] like real ones.
function fakeGitHub({ prs = {}, commits = { [A]: '2026-12-15T10:00:00Z', [B]: '2026-12-15T11:00:00Z' }, comments = {}, reviews = {}, fail = () => {}, afterPost } = {}) {
  const reads = {};
  const posts = [];
  let calls = 0;
  const runGh = (args) => {
    calls++;
    fail(args);
    const [a0, a1, a2] = args;
    if (a0 === 'pr' && a1 === 'view') {
      const n = Number(a2);
      reads[n] = (reads[n] ?? 0) + 1;
      const pr = typeof prs[n] === 'function' ? prs[n](reads[n]) : prs[n];
      if (!pr) throw new Error('HTTP 404');
      return JSON.stringify(pr);
    }
    if (a0 === 'pr') throw new Error(`unexpected gh ${args.join(' ')}`);
    const path = args.find((x) => String(x).startsWith(`repos/${REPO}/`));
    if (args.includes('POST')) {
      assert.ok(!args.includes('--paginate'));
      const n = Number(path.match(/issues\/(\d+)\//)[1]);
      const body = args[args.indexOf('-f') + 1].replace(/^body=/, '');
      posts.push({ n, body });
      (comments[n] ??= []).push({ body, created_at: '2026-12-15T12:00:00Z', user: { login: 'github-actions[bot]' } });
      afterPost?.();
      return '{}';
    }
    let m;
    if ((m = path.match(/git\/commits\/(\w+)$/))) return JSON.stringify({ committer: { date: commits[m[1]] } });
    if ((m = path.match(/issues\/(\d+)\/comments/))) return JSON.stringify([comments[m[1]] ?? []]);
    if ((m = path.match(/pulls\/(\d+)\/reviews/))) return JSON.stringify([reviews[m[1]] ?? []]);
    throw new Error(`unexpected gh ${args.join(' ')}`);
  };
  return { gh: makeGh(runGh, () => {}), posts, comments, calls: () => calls };
}
// The environment GitHub Actions sets for a manual run (from main) and for a label run (from staging).
const MAIN = { GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: REPO, GITHUB_REF: 'refs/heads/main', GITHUB_WORKFLOW_REF: MAIN_WORKFLOW_REF };
const LABELLED = (n, label = LABEL) => ({ GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: REPO, GITHUB_REF: 'refs/heads/staging', GITHUB_WORKFLOW_REF: LABEL_WORKFLOW_REF, LABEL_NAME: label, LABEL_PR: String(n) });
const quiet = () => {};

test('eligibility: only open, ready, same-repo PRs into staging without a hold', () => {
  assert.equal(ineligible(ready(1)), null);
  assert.match(ineligible(ready(1, { isDraft: true })), /draft/);
  assert.match(ineligible(ready(1, { isDraft: undefined })), /draft/);
  assert.match(ineligible(ready(1, { baseRefName: 'main' })), /base is main/);
  assert.match(ineligible(ready(1, { state: 'MERGED' })), /not open/);
  assert.match(ineligible(ready(1, { isCrossRepository: true })), /not in this repository/);
  assert.match(ineligible(ready(1, { headRefName: 'main' })), /back-merge/);
  assert.match(ineligible(ready(1, { title: '[HOLD FOR MASON] fix' })), /owner hold/);
  assert.match(ineligible(ready(1, { title: undefined })), /owner hold/);
  assert.match(ineligible(ready(1, { headRefOid: 'nope' })), /head commit unreadable/);
  assert.match(ineligible(ready(1), { expectedHead: B }), /head moved/);
  assert.match(ineligible(null), /unreadable/);
});

test('context: writes need the workflow on main in this repository; local dry runs are allowed', () => {
  assert.equal(contextProblem(MAIN, false), null);
  assert.equal(contextProblem({}, true), null, 'local dry run');
  assert.match(contextProblem({}, false), /writes need/, 'missing repository');
  assert.match(contextProblem({ GITHUB_REPOSITORY: 'someone/fork' }, true), /wrong repository/);
  assert.match(contextProblem({ ...MAIN, GITHUB_REPOSITORY: 'someone/fork' }, false), /wrong repository/);
  assert.match(contextProblem({ ...MAIN, GITHUB_REF: 'refs/heads/feat' }, false), /writes need/);
  assert.match(contextProblem({ ...MAIN, GITHUB_WORKFLOW_REF: `${REPO}/.github/workflows/gemini-staging.yml@refs/heads/feat` }, false), /writes need/);
  assert.match(contextProblem({ ...MAIN, GITHUB_WORKFLOW_REF: `${REPO}/.github/workflows/other.yml@refs/heads/main` }, false), /writes need/);
  assert.match(contextProblem({ ...MAIN, GITHUB_ACTIONS: undefined }, false), /writes need/);
});

test('a real run outside the main workflow reads and writes nothing', () => {
  const f = fakeGitHub({ prs: { 7: ready(7) } });
  for (const env of [{}, { ...MAIN, GITHUB_REF: 'refs/heads/feat' }, { ...MAIN, GITHUB_REPOSITORY: 'someone/fork' }]) {
    assert.deepEqual(run('one', '7', { env, gh: f.gh, log: quiet }), { posted: 0, failed: 1 });
  }
  assert.equal(f.calls(), 0);
});

test('request body: the fixed command, then the exact PR and head marker on line 2', () => {
  assert.equal(requestBody(12, A.toUpperCase()), `/gemini review\n<!-- crx-gemini-request pr=12 sha=${A} -->`);
});

test('request state: exact marker dedupes; Gemini review of the head dedupes; reads stay lazy', () => {
  const never = () => { throw new Error('should not be read'); };
  const base = { n: 4, head: A, comments: [], reviews: () => [], headDate: never };
  assert.deepEqual(requestState(base), {});
  assert.ok(requestState({ ...base, comments: [asked(4)], reviews: never }).done, 'marker for this PR and head');
  assert.ok(requestState({ ...base, comments: [{ body: `${COMMAND}\r\n${marker(4, A)}` }], reviews: never }).done);
  assert.deepEqual(requestState({ ...base, comments: [asked(4, B)] }), {}, 'marker for an older head');
  assert.ok(requestState({ ...base, reviews: () => [{ user: { login: GEMINI_LOGIN }, commit_id: A }] }).done);
  assert.deepEqual(requestState({ ...base, reviews: () => [{ user: { login: GEMINI_LOGIN }, commit_id: B }] }), {}, 'a late review of an older head does not count');
  assert.deepEqual(requestState({ ...base, comments: [{ body: 'please /gemini review', created_at: '2026-12-15T12:00:00Z' }] }), {});
});

test('request state: unmarked requests are conservative; incomplete data is skipped', () => {
  const base = { n: 4, head: A, comments: [], reviews: () => [], headDate: () => '2026-12-15T10:00:00Z' };
  assert.ok(requestState({ ...base, comments: [typed('2026-12-15T10:05:00Z')] }).done, 'typed after the head was committed');
  assert.ok(requestState({ ...base, comments: [typed('2026-12-15T10:00:00Z')] }).done, 'same second');
  assert.deepEqual(requestState({ ...base, comments: [typed('2026-12-15T09:00:00Z')] }), {}, 'typed before this head existed');
  assert.ok(requestState({ ...base, comments: [asked(99)] }).done, "another PR's marker is treated as unmarked");
  assert.ok(requestState({ ...base, comments: [{ body: `${COMMAND}\n<!-- crx-gemini-request pr=4 sha=xyz -->`, created_at: '2026-12-15T11:00:00Z' }] }).done, 'malformed marker');
  assert.ok(requestState({ ...base, comments: [typed(undefined)] }).incomplete);
  assert.ok(requestState({ ...base, comments: [typed('2026-12-15T11:00:00Z')], headDate: () => undefined }).incomplete);
  assert.ok(requestState({ ...base, comments: [{ created_at: '2026-12-15T11:00:00Z' }] }).incomplete);
  assert.ok(requestState({ ...base, comments: null }).incomplete);
  assert.ok(requestState({ ...base, reviews: () => [{ commit_id: A }] }).incomplete);
  assert.ok(requestState({ ...base, reviews: () => [{ user: { login: GEMINI_LOGIN } }] }).incomplete);
});

test('manual trial posts the marked comment once; a repeated run dedupes', () => {
  const f = fakeGitHub({ prs: { 7: ready(7) } });
  assert.deepEqual(run('one', '7', { env: MAIN, gh: f.gh, log: quiet }), { posted: 1, failed: 0 });
  assert.deepEqual(f.posts, [{ n: 7, body: requestBody(7, A) }]);
  assert.deepEqual(run('one', '7', { env: MAIN, gh: f.gh, log: quiet }), { posted: 0, failed: 0 });
  assert.equal(f.posts.length, 1);
});

test('manual trial works while automation is off; drafts, wrong bases and holds are never asked', () => {
  for (const pr of [ready(8, { isDraft: true }), ready(8, { baseRefName: 'main' }), ready(8, { title: '[HOLD FOR MASON] x' })]) {
    const f = fakeGitHub({ prs: { 8: pr } });
    assert.deepEqual(run('one', '8', { env: MAIN, gh: f.gh, log: quiet }), { posted: 0, failed: 0 });
    assert.equal(f.posts.length, 0);
  }
  const f = fakeGitHub();
  assert.equal(run('one', 'abc', { env: MAIN, gh: f.gh, log: quiet }).failed, 1);
});

test('rapid pushes: a head that moves between the checks and the post gets no comment; the new head is asked later', () => {
  const f = fakeGitHub({ prs: { 5: (reads) => ready(5, { headRefOid: reads === 1 ? A : B }) } });
  assert.deepEqual(run('one', '5', { env: MAIN, gh: f.gh, log: quiet }), { posted: 0, failed: 0 });
  assert.equal(f.posts.length, 0);
  assert.deepEqual(run('one', '5', { env: MAIN, gh: f.gh, log: quiet }), { posted: 1, failed: 0 });
  assert.equal(f.posts[0].body, requestBody(5, B));
  const g = fakeGitHub({ prs: { 6: (reads) => ready(6, { isDraft: reads > 1 }) } });
  assert.deepEqual(run('one', '6', { env: MAIN, gh: g.gh, log: quiet }), { posted: 0, failed: 0 }, 'turned back to draft mid-run');
});

test('a new head after an earlier marked request is asked again; an unmarked request after the head is respected', () => {
  const f = fakeGitHub({ prs: { 4: ready(4, { headRefOid: B }) }, comments: { 4: [asked(4, A)] } });
  assert.deepEqual(run('one', '4', { env: MAIN, gh: f.gh, log: quiet }), { posted: 1, failed: 0 });
  const g = fakeGitHub({ prs: { 4: ready(4, { headRefOid: B }) }, comments: { 4: [typed('2026-12-15T10:30:00Z')] } });
  assert.deepEqual(run('one', '4', { env: MAIN, gh: g.gh, log: quiet }), { posted: 1, failed: 0 }, 'typed before head B was committed');
  const h = fakeGitHub({ prs: { 4: ready(4, { headRefOid: B }) }, comments: { 4: [typed('2026-12-15T11:30:00Z')] } });
  assert.deepEqual(run('one', '4', { env: MAIN, gh: h.gh, log: quiet }), { posted: 0, failed: 0 }, 'typed after head B was committed');
  const i = fakeGitHub({ prs: { 4: ready(4) }, comments: { 4: [{ body: 42 }] } });
  assert.deepEqual(run('one', '4', { env: MAIN, gh: i.gh, log: quiet }), { posted: 0, failed: 0 }, 'incomplete comment data is skipped');
});

test('outages fail closed with bounded reads and never post', () => {
  let calls = 0;
  const down = fakeGitHub({ prs: { 9: ready(9) }, fail: () => { calls++; throw new Error('HTTP 502'); } });
  assert.deepEqual(run('one', '9', { env: MAIN, gh: down.gh, log: quiet }), { posted: 0, failed: 1 });
  assert.equal(calls, READ_ATTEMPTS);
  calls = 0;
  assert.equal(run('label', undefined, { env: LABELLED(9), gh: down.gh, log: quiet }).failed, 1);
  assert.equal(calls, READ_ATTEMPTS, 'a label run reads the same bounded number of times');
  assert.equal(down.posts.length, 0);

  calls = 0;
  const flaky = fakeGitHub({ prs: { 9: ready(9) }, fail: (args) => { if (args.some((a) => String(a).includes('/comments')) && calls++ < 1) throw new Error('HTTP 502'); } });
  assert.deepEqual(run('one', '9', { env: MAIN, gh: flaky.gh, log: quiet }), { posted: 1, failed: 0 }, 'one blip is retried');
});

test('GitHub refusing the comment with these permissions fails closed: tried once, nothing widened', () => {
  let tries = 0;
  const logs = [];
  const f = fakeGitHub({ prs: { 1: ready(1) }, fail: (args) => { if (args.includes('POST')) { tries++; throw new Error('Resource not accessible by integration (HTTP 403)'); } } });
  assert.deepEqual(run('label', undefined, { env: LABELLED(1), gh: f.gh, log: (l) => logs.push(l) }), { posted: 0, failed: 1 });
  assert.equal(tries, 1, 'no retry');
  assert.ok(logs.some((l) => /refused the comment with issues: write and pull-requests: read/.test(l)));
});

test('a late or lost reply after GitHub saved the comment is not retried; the next run sees the marker', () => {
  let late = true;
  const f = fakeGitHub({ prs: { 7: ready(7) }, afterPost: () => { if (late) { late = false; throw new Error('context deadline exceeded'); } } });
  assert.deepEqual(run('one', '7', { env: MAIN, gh: f.gh, log: quiet }), { posted: 0, failed: 1 });
  assert.equal(f.posts.length, 1);
  assert.deepEqual(run('one', '7', { env: MAIN, gh: f.gh, log: quiet }), { posted: 0, failed: 0 });
  assert.equal(f.posts.length, 1, 'never posted twice');
});

test('dry run reads but never writes, locally or in the workflow', () => {
  for (const env of [{}, MAIN]) {
    const f = fakeGitHub({ prs: { 7: ready(7) } });
    assert.deepEqual(run('one', '7', { env, gh: f.gh, dry: true, log: quiet }), { posted: 1, failed: 0 });
    assert.equal(f.posts.length, 0);
  }
});

test('workflow: opt-in only; token is issues write, everything else read', () => {
  const yml = readFileSync(new URL('../workflows/gemini-staging.yml', import.meta.url), 'utf8');
  assert.match(yml, /^permissions: \{\}$/m);
  const grants = [...yml.matchAll(/^\s+([a-z-]+): (read|write)\b/gm)].map((m) => `${m[1]}: ${m[2]}`);
  assert.deepEqual(grants.filter((g) => g.endsWith('write')), ['issues: write'], 'no other write permission anywhere');
  const request = yml.slice(yml.indexOf('\n  request:'));
  const block = request.match(/\n {4}permissions:\n((?: {6}.*\n)+)/)[1].trim().split('\n').map((l) => l.replace(/#.*/, '').trim());
  assert.deepEqual(block, ['contents: read', 'issues: write', 'pull-requests: read']);
  const on = yml.slice(yml.indexOf('\non:'), yml.indexOf('\npermissions:'));
  const triggers = [...on.matchAll(/^ {2}([a-z_]+):/gm)].map((m) => m[1]);
  assert.deepEqual(triggers, ['workflow_dispatch', 'pull_request_target', 'pull_request'], 'no schedule, no workflow_run');
  assert.match(on, /pull_request_target:\n {4}types: \[labeled\]/, 'only the labeled event');
  assert.ok(!/schedule|workflow_run|GEMINI_STAGING_AUTO|vars\./.test(yml.replace(/^\s*#.*$/gm, '')), 'no automatic trigger or on/off switch left');
  assert.match(request, /github\.event\.label\.name == 'needs-gemini'/);
  assert.match(request, /github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main'/);
  assert.match(request, /github\.event_name == 'pull_request_target' && github\.ref == 'refs\/heads\/staging'/);
  assert.ok(!/ref: /.test(yml), 'never checks out PR code');
});

test('context: a label run needs the workflow on staging; a manual run needs main', () => {
  assert.equal(contextProblem(LABELLED(3), false, 'label'), null);
  assert.match(contextProblem(MAIN, false, 'label'), /writes need/, 'a main-run context cannot make label requests');
  assert.match(contextProblem(LABELLED(3), false, 'one'), /writes need/, 'a label-run context cannot make manual requests');
  assert.match(contextProblem({ ...LABELLED(3), GITHUB_REF: 'refs/pull/3/merge' }, false, 'label'), /writes need/);
  assert.equal(contextProblem({}, true, 'label'), null, 'local dry run');
});

test('label run: only the needs-gemini label asks, once per head; pushes alone never ask', () => {
  const f = fakeGitHub({ prs: { 3: ready(3) } });
  assert.deepEqual(run('label', undefined, { env: LABELLED(3), gh: f.gh, log: quiet }), { posted: 1, failed: 0 });
  assert.deepEqual(f.posts, [{ n: 3, body: requestBody(3, A) }]);
  assert.deepEqual(run('label', undefined, { env: LABELLED(3), gh: f.gh, log: quiet }), { posted: 0, failed: 0 }, 'label added again on the same head');
  assert.equal(f.posts.length, 1);
  // Nothing triggers on a push; the label added again after a push asks for the new head only.
  const g = fakeGitHub({ prs: { 3: ready(3, { headRefOid: B }) }, comments: { 3: [asked(3, A)] } });
  assert.deepEqual(run('label', undefined, { env: LABELLED(3), gh: g.gh, log: quiet }), { posted: 1, failed: 0 });
  assert.equal(g.posts[0].body, requestBody(3, B));
  // Any other label does nothing and reads nothing.
  const h = fakeGitHub({ prs: { 3: ready(3) } });
  for (const label of ['ready-for-taha', 'needs-gemini-later', 'NEEDS-GEMINI', '']) {
    assert.deepEqual(run('label', undefined, { env: LABELLED(3, label), gh: h.gh, log: quiet }), { posted: 0, failed: 0 }, label);
  }
  assert.equal(h.calls(), 0);
});

test('label run: drafts, other bases, forks, holds, closed PRs and an already reviewed head get nothing', () => {
  const cases = [ready(3, { isDraft: true }), ready(3, { baseRefName: 'main' }), ready(3, { isCrossRepository: true }), ready(3, { headRefName: 'main' }),
    ready(3, { title: '[HOLD FOR MASON] x' }), ready(3, { state: 'CLOSED' }), ready(3, { state: 'MERGED' })];
  for (const pr of cases) {
    const f = fakeGitHub({ prs: { 3: pr } });
    assert.deepEqual(run('label', undefined, { env: LABELLED(3), gh: f.gh, log: quiet }), { posted: 0, failed: 0 }, JSON.stringify(pr));
    assert.equal(f.posts.length, 0);
  }
  const reviewed = fakeGitHub({ prs: { 3: ready(3) }, reviews: { 3: [{ user: { login: GEMINI_LOGIN }, commit_id: A }] } });
  assert.deepEqual(run('label', undefined, { env: LABELLED(3), gh: reviewed.gh, log: quiet }), { posted: 0, failed: 0 });
  assert.equal(reviewed.posts.length, 0);
});

test('label run: a missing or odd PR number fails closed; outside staging nothing is read or written', () => {
  const f = fakeGitHub({ prs: { 3: ready(3) } });
  for (const bad of ['', 'abc', '0', '-3', '3; echo']) {
    assert.deepEqual(run('label', undefined, { env: { ...LABELLED(3), LABEL_PR: bad }, gh: f.gh, log: quiet }), { posted: 0, failed: 1 }, bad);
  }
  assert.deepEqual(run('label', undefined, { env: { ...LABELLED(3), GITHUB_REF: 'refs/heads/main' }, gh: f.gh, log: quiet }), { posted: 0, failed: 1 });
  assert.deepEqual(run('nope', undefined, { env: LABELLED(3), gh: f.gh, log: quiet }), { posted: 0, failed: 1 });
  assert.equal(f.calls(), 0);
});

test('the removed automatic modes no longer exist', () => {
  const f = fakeGitHub({ prs: { 1: ready(1) } });
  for (const mode of ['event', 'catch-up']) {
    assert.deepEqual(run(mode, undefined, { env: { ...MAIN, GEMINI_STAGING_AUTO: 'on' }, gh: f.gh, log: quiet }), { posted: 0, failed: 1 }, mode);
  }
  assert.equal(f.calls(), 0);
  assert.equal(f.posts.length, 0);
});
