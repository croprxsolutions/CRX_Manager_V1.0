// Gemini staging review requests (Mason, 2026-12-15). Advisory only: posts the fixed comment `/gemini review`,
// with a second-line HTML marker naming the PR and head, at most once per PR head, on open, ready PRs into
// staging in this repository. It never waits for, or assumes, Gemini's answer. Anything it cannot read means
// no comment for that PR and a red run (fail closed); incomplete data means that PR is skipped.
// Unverified until the live manual trial: that Gemini still acts on the command when the marker line follows it.
// Modes (workflow: .github/workflows/gemini-staging.yml):
//   one <n>   manual trial for one PR; always allowed.
//   event     the PRs of the CI run that triggered this run, when it starts (early) and again when it
//             completes (fallback; the marker dedupes); only when GEMINI_STAGING_AUTO=on.
//   catch-up  every open PR into staging; only when GEMINI_STAGING_AUTO=on.
// Usage: node .github/scripts/gemini-staging.mjs <one <n>|event|catch-up> [--dry-run]
// A real (non-dry) run only works inside this repository's workflow running from main; locally use --dry-run.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ownerHoldProblem } from '../../.claude/hooks/pr-owner-hold-lib.mjs';

export const REPO = 'croprxsolutions/CRX_Manager_V1.0';
export const BASE = 'staging';
export const COMMAND = '/gemini review';
export const GEMINI_LOGIN = 'gemini-code-assist[bot]';
export const MAIN_WORKFLOW_REF = `${REPO}/.github/workflows/gemini-staging.yml@refs/heads/main`;
// Turning automation on must not flood every open PR at once; the next run picks up the rest.
export const MAX_REQUESTS_PER_RUN = 5;
export const READ_ATTEMPTS = 3;
const GH_TIMEOUT_MS = 60_000;

const SHA_RE = /^[0-9a-f]{40}$/i;
const sameSha = (a, b) => SHA_RE.test(a ?? '') && String(a).toLowerCase() === String(b ?? '').toLowerCase();
const isCommand = (body) => /^\/gemini\s+review\b/i.test(String(body ?? '').trim());
const MARKER_RE = /^<!-- crx-gemini-request pr=(\d+) sha=([0-9a-f]{40}) -->$/;
export const marker = (n, head) => `<!-- crx-gemini-request pr=${n} sha=${String(head).toLowerCase()} -->`;
export const requestBody = (n, head) => `${COMMAND}\n${marker(n, head)}`;
const lines = (body) => body.split(/\r?\n/).map((l) => l.trim());

// Why this run may not proceed, or null. Writes need this repository's workflow running from main;
// a dry run may also run locally (no repository set) but never against another repository.
export function contextProblem(env, dry) {
  if (env.GITHUB_REPOSITORY && env.GITHUB_REPOSITORY !== REPO) return `wrong repository ${env.GITHUB_REPOSITORY}`;
  if (dry) return null;
  if (env.GITHUB_ACTIONS !== 'true' || env.GITHUB_REPOSITORY !== REPO || env.GITHUB_REF !== 'refs/heads/main' || env.GITHUB_WORKFLOW_REF !== MAIN_WORKFLOW_REF) {
    return `writes need ${MAIN_WORKFLOW_REF} in GitHub Actions; use --dry-run elsewhere`;
  }
  return null;
}

// Why this PR must not get a request, or null. Unknown values fail closed.
export function ineligible(pr, { expectedHead } = {}) {
  if (!pr || typeof pr !== 'object') return 'pull request unreadable';
  if (pr.state !== 'OPEN') return `not open (${pr.state})`;
  if (pr.isDraft !== false) return 'draft, or draft state unreadable';
  if (pr.baseRefName !== BASE) return `base is ${pr.baseRefName}, not ${BASE}`;
  if (pr.isCrossRepository !== false) return 'head branch is not in this repository';
  if (pr.headRefName === 'main') return 'release back-merge (head is main)';
  if (!SHA_RE.test(pr.headRefOid ?? '')) return 'head commit unreadable';
  if (expectedHead && !sameSha(pr.headRefOid, expectedHead)) return 'head moved since the run started; the newer head gets its own run';
  if (ownerHoldProblem({ title: pr.title })) return 'owner hold ([HOLD FOR MASON]) or title unreadable';
  return null;
}

// One request per head: { done }, { incomplete }, or {} (ask). reviews() and headDate() are read only when needed.
// 1. A comment `/gemini review` + this PR's marker for this exact head, from anyone, means already asked.
// 2. A Gemini review of this exact head means already reviewed (a late review of an older head does not count).
// 3. An unmarked `/gemini review` (typed by a person, or posted before markers) counts as asked unless it is
//    older than the head commit's committer date; that date is never later than the push, so this errs toward no comment.
export function requestState({ n, head, comments, reviews, headDate }) {
  if (!Array.isArray(comments) || comments.some((c) => typeof c?.body !== 'string')) return { incomplete: 'a comment body is unreadable' };
  if (comments.some((c) => { const [l0, l1] = lines(c.body); return l0 === COMMAND && l1 === marker(n, head); })) {
    return { done: 'already requested for this head' };
  }
  const revs = reviews();
  if (!Array.isArray(revs) || revs.some((r) => typeof r?.user?.login !== 'string')) return { incomplete: 'a review author is unreadable' };
  const gemini = revs.filter((r) => r.user.login === GEMINI_LOGIN);
  if (gemini.some((r) => !SHA_RE.test(r.commit_id ?? ''))) return { incomplete: "a Gemini review's commit is unreadable" };
  if (gemini.some((r) => sameSha(r.commit_id, head))) return { done: 'Gemini already reviewed this head' };
  const unmarked = comments.filter((c) => isCommand(c.body) && !(MARKER_RE.exec(lines(c.body)[1] ?? '')?.[1] === String(n)));
  if (!unmarked.length) return {};
  const committed = Date.parse(headDate());
  if (!Number.isFinite(committed)) return { incomplete: 'head commit date unreadable' };
  for (const c of unmarked) {
    const at = Date.parse(c.created_at);
    if (!Number.isFinite(at)) return { incomplete: 'an unmarked request has no readable time' };
    if (at >= committed) return { done: 'an unmarked request since this head was committed may already cover it' };
  }
  return {};
}

function ghOnce(args) {
  const run = spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: GH_TIMEOUT_MS });
  if (run.error || run.status !== 0) throw new Error((run.error?.message || run.stderr || run.stdout || 'gh failed').trim());
  return run.stdout;
}
const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Reads retry a bounded number of times. The one write is never retried in-run: a reply lost or late after
// GitHub saved the comment would post it twice; the next run reads the marker and dedupes instead.
export function makeGh(run = ghOnce, sleep = sleepMs) {
  return {
    read(args) {
      for (let i = 1; ; i++) {
        try { return run(args); } catch (e) { if (i >= READ_ATTEMPTS) throw e; sleep(2000 * 2 ** (i - 1)); }
      }
    },
    write: (args) => run(args),
  };
}

const PR_FIELDS = 'number,state,isDraft,baseRefName,headRefName,headRefOid,isCrossRepository,title';
const readPr = (gh, n) => JSON.parse(gh.read(['pr', 'view', String(n), '--repo', REPO, '--json', PR_FIELDS]));
// REST listing, every page. Anything but a list of pages is unreadable.
const pages = (gh, path) => {
  const all = JSON.parse(gh.read(['api', '--paginate', '--slurp', path]));
  if (!Array.isArray(all) || !all.every(Array.isArray)) throw new Error(`unexpected listing from ${path.split('?')[0]}`);
  return all.flat();
};
const readFacts = (gh, n, head) => ({
  n,
  head,
  comments: pages(gh, `repos/${REPO}/issues/${n}/comments?per_page=100`),
  reviews: () => pages(gh, `repos/${REPO}/pulls/${n}/reviews?per_page=100`),
  headDate: () => JSON.parse(gh.read(['api', `repos/${REPO}/git/commits/${head}`]))?.committer?.date,
});
const firstLine = (e) => String(e?.message ?? e).split(/\r?\n/)[0];
const refused = (e) => /HTTP 403|Resource not accessible/i.test(String(e?.message ?? e));

// Returns 'posted' | 'would-post' | 'skipped' | 'failed'.
export function requestOne(gh, n, { expectedHead, dry = false, log = console.log } = {}) {
  const skip = (why) => (log(`#${n} skip: ${why}`), 'skipped');
  const fail = (why) => (log(`::error::#${n} not requested: ${why}`), 'failed');
  let pr;
  try { pr = readPr(gh, n); } catch (e) { return fail(`could not read the PR (${firstLine(e)})`); }
  const why = ineligible(pr, { expectedHead });
  if (why) return skip(why);
  let state;
  try { state = requestState(readFacts(gh, n, pr.headRefOid)); } catch (e) { return fail(`could not read its history (${firstLine(e)})`); }
  if (state.incomplete) return skip(`incomplete data: ${state.incomplete}`);
  if (state.done) return skip(state.done);
  // Fresh look right before posting: a push, draft flip, retarget, close or hold since the reads above means no comment.
  let fresh;
  try { fresh = readPr(gh, n); } catch (e) { return fail(`could not re-read the PR (${firstLine(e)})`); }
  const changed = ineligible(fresh, { expectedHead: pr.headRefOid });
  if (changed) return skip(`changed while checking: ${changed}`);
  if (dry) return (log(`#${n} WOULD request on ${pr.headRefOid.slice(0, 12)}`), 'would-post');
  try {
    gh.write(['api', '-X', 'POST', `repos/${REPO}/issues/${n}/comments`, '-f', `body=${requestBody(n, pr.headRefOid)}`]);
  } catch (e) {
    // Permissions stay issues: write + pull-requests: read (Mason, 2026-12-15); widening them is a person's call.
    if (refused(e)) return fail(`GitHub refused the comment with issues: write and pull-requests: read; permissions not widened (${firstLine(e)})`);
    return fail(`comment failed or its reply was lost, not retried this run (${firstLine(e)})`);
  }
  log(`#${n} requested on ${pr.headRefOid.slice(0, 12)}; Gemini's answer is not awaited`);
  return 'posted';
}

// The PRs this run may consider, as [{ n, expectedHead }], or { error } / { off }.
export function targets(mode, arg, env, gh, log = console.log) {
  if (mode === 'one') {
    return /^[1-9]\d*$/.test(String(arg ?? '')) ? [{ n: Number(arg) }] : { error: 'one needs a pull request number' };
  }
  if (mode !== 'event' && mode !== 'catch-up') return { error: `unknown mode ${mode}` };
  if (env.GEMINI_STAGING_AUTO !== 'on') return { off: true };
  if (mode === 'catch-up') {
    const out = [];
    for (const p of pages(gh, `repos/${REPO}/pulls?state=open&base=${BASE}&per_page=100`)) {
      if (Number.isInteger(p?.number) && p.number > 0) out.push({ n: p.number });
      else log('skip: a listed pull request has no readable number');
    }
    return out;
  }
  const head = env.WORKFLOW_RUN_HEAD_SHA;
  let prs;
  try { prs = JSON.parse(env.WORKFLOW_RUN_PRS || '[]') ?? []; } catch { prs = undefined; }
  if (!Array.isArray(prs) || !SHA_RE.test(head ?? '')) return { error: 'triggering CI run details unreadable' };
  const linked = prs.filter((p) => Number.isInteger(p?.number));
  // A base other than staging is never ours to ask about.
  if (linked.length) return linked.filter((p) => p?.base?.ref === BASE).map((p) => ({ n: p.number, expectedHead: head }));
  // GitHub sometimes sends no PR link (always for forks). Look up one page of open staging PRs on this repo's
  // branch and keep only those whose head is exactly this commit; anything less is left to the catch-up.
  const branch = env.WORKFLOW_RUN_HEAD_BRANCH;
  if (env.WORKFLOW_RUN_HEAD_REPO !== REPO || !branch) return (log('skip: the CI run names no pull request and no branch in this repository'), []);
  const query = `head=${encodeURIComponent(`${REPO.split('/')[0]}:${branch}`)}`;
  const found = JSON.parse(gh.read(['api', `repos/${REPO}/pulls?state=open&base=${BASE}&${query}&per_page=100`]));
  if (!Array.isArray(found)) throw new Error('unexpected pull request lookup');
  return found.filter((p) => Number.isInteger(p?.number) && p?.base?.ref === BASE && sameSha(p?.head?.sha, head))
    .map((p) => ({ n: p.number, expectedHead: head }));
}

export function run(mode, arg, { env = process.env, gh = makeGh(), dry = false, log = console.log } = {}) {
  const ctx = contextProblem(env, dry);
  if (ctx) return (log(`::error::${ctx}`), { posted: 0, failed: 1 });
  let list;
  try { list = targets(mode, arg, env, gh, log); } catch (e) { list = { error: `could not list PRs (${firstLine(e)})` }; }
  if (list.off) return (log('Automatic requests are off (GEMINI_STAGING_AUTO is not "on"); nothing done.'), { posted: 0, failed: 0 });
  if (list.error) return (log(`::error::${list.error}`), { posted: 0, failed: 1 });
  let posted = 0;
  let failed = 0;
  for (const [i, t] of list.entries()) {
    if (posted >= MAX_REQUESTS_PER_RUN) { log(`#${t.n} left for the next run: ${MAX_REQUESTS_PER_RUN} requests per run`); continue; }
    const r = requestOne(gh, t.n, { expectedHead: t.expectedHead, dry, log });
    if (r === 'posted' || r === 'would-post') posted++;
    if (r === 'failed') {
      // Bound outage traffic: the first failure ends the run; the next scheduled run starts over.
      failed++;
      if (i < list.length - 1) log(`stopping after a failure; ${list.length - 1 - i} PR(s) left for the next run`);
      break;
    }
  }
  return { posted, failed };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [mode, ...rest] = process.argv.slice(2);
  const dry = rest.includes('--dry-run');
  const { failed } = run(mode, rest.find((a) => a !== '--dry-run'), { dry });
  if (failed) process.exitCode = 1;
}
