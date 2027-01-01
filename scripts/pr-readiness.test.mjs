#!/usr/bin/env node
// Self-test for pr-readiness's pure helpers with fixture PR views.
// Run: node scripts/pr-readiness.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { badCheckLinks, checkCounts, codexReviewedHead, formatBlock, geminiReport, headRuns, mainCiLine, openThreads, ownerHoldLine, planChallengeLine, rerunLine, solListLine, tahaApprovalLine, teammateLines } from "./pr-readiness.mjs";

const HEAD = "282ae54fa945a6a5f9a7030c7f643cf784ec69a8";
const OLD = "ad4718cbd6d8d8833aeb486a55ade591ab8b8169";
const stateComment = (sha) => ({ author: { login: "chatgpt-codex-connector" },
  body: `<!-- codex-review-state:v1 {"code_review":{"commit_sha":"${sha}","has_any_findings":false,"status":"completed"}} -->` });
const review = (sha, login = "chatgpt-codex-connector") => ({ author: { login }, commit: { oid: sha }, state: "COMMENTED" });

// The state comment on the head counts; one on an older commit does not.
assert.equal(codexReviewedHead({ headRefOid: HEAD, comments: [stateComment(HEAD)] }), true);
assert.equal(codexReviewedHead({ headRefOid: HEAD, comments: [stateComment(OLD)] }), false);
// A formal review on the exact head counts with no matching comment (the gap this script fixes).
assert.equal(codexReviewedHead({ headRefOid: HEAD, comments: [stateComment(OLD)], reviews: [review(HEAD)] }), true);
assert.equal(codexReviewedHead({ headRefOid: HEAD, reviews: [review(OLD)] }), false);
assert.equal(codexReviewedHead({ headRefOid: HEAD, reviews: [review(HEAD, "taha")] }), false);
assert.equal(codexReviewedHead({ headRefOid: HEAD, reviews: [{ ...review(HEAD), state: "PENDING" }] }), false);
// An unknown head never matches an unknown review commit.
assert.equal(codexReviewedHead({ headRefOid: "", reviews: [{ author: { login: "chatgpt-codex-connector" }, commit: { oid: "" } }] }), false);

const counts = checkCounts([
  { __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "SUCCESS" },
  { __typename: "CheckRun", name: "skip", status: "COMPLETED", conclusion: "SKIPPED" },
  { __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "FAILURE" },
  { __typename: "CheckRun", name: "e2e", status: "IN_PROGRESS", conclusion: "" },
  { __typename: "StatusContext", context: "Vercel", state: "PENDING" },
  { __typename: "StatusContext", context: "CodeRabbit", state: "ERROR" },
]);
assert.deepEqual(counts, { total: 6, pending: 2, bad: ["lint", "CodeRabbit"], cancelledPassed: [] });

// A cancelled run does not count as bad when the same check passed on the head; alone, it does.
const run = (name, conclusion, workflowName = "CI", startedAt = conclusion === "CANCELLED" ? "2026-12-01T10:00:00Z" : "2026-12-01T11:00:00Z") =>
  ({ __typename: "CheckRun", name, workflowName, startedAt, status: "COMPLETED", conclusion });
assert.deepEqual(checkCounts([run("build", "CANCELLED"), run("build", "SUCCESS")]), { total: 2, pending: 0, bad: [], cancelledPassed: ["build"] });
assert.deepEqual(checkCounts([run("build", "CANCELLED"), run("lint", "SUCCESS")]), { total: 2, pending: 0, bad: ["build"], cancelledPassed: [] });
assert.deepEqual(checkCounts([run("build", "FAILURE"), run("build", "SUCCESS")]), { total: 2, pending: 0, bad: ["build"], cancelledPassed: [] });
// A cancel newer than the pass, or without a start time, still counts (Terra r2 HIGH).
assert.deepEqual(checkCounts([run("build", "SUCCESS", "CI", "2026-12-01T10:00:00Z"), run("build", "CANCELLED", "CI", "2026-12-01T11:00:00Z")]), { total: 2, pending: 0, bad: ["build"], cancelledPassed: [] });
assert.deepEqual(checkCounts([run("build", "CANCELLED", "CI", null), run("build", "SUCCESS")]), { total: 2, pending: 0, bad: ["build"], cancelledPassed: [] });
// Same check name in another workflow does not excuse it (Terra r1 MED).
assert.deepEqual(checkCounts([run("build", "CANCELLED", "B"), run("build", "SUCCESS", "A")]), { total: 2, pending: 0, bad: ["build"], cancelledPassed: [] });

// The cancelled-then-passed check stays visible in the block.
assert.match(formatBlock(7, { title: "t", statusCheckRollup: [run("build", "CANCELLED"), run("build", "SUCCESS")] }, { nodes: [] }, "NO SOL NEEDED: x", null),
  /checks: 2 total, 0 pending, 0 bad; 1 cancelled, passed later \(build\)/);

// A cancel newer than a pass (#3029 run 47197982003) still counts bad, but the block names the re-run.
const url = (id) => `https://github.com/croprxsolutions/CRX_Manager_V1.0/actions/runs/${id}/job/1`;
const lateCancel = [{ ...run("build", "SUCCESS", "CI", "2026-12-01T10:00:00Z"), detailsUrl: url(111) },
  { ...run("build", "CANCELLED", "CI", "2026-12-01T11:00:00Z"), detailsUrl: url(222) },
  { ...run("lint", "SUCCESS", "CI", "2026-12-01T10:00:00Z"), detailsUrl: url(111) },
  { ...run("lint", "CANCELLED", "CI", "2026-12-01T11:00:00Z"), detailsUrl: url(222) }];
assert.equal(checkCounts(lateCancel).bad.length, 2);
assert.match(formatBlock(7, { title: "t", statusCheckRollup: lateCancel }, { nodes: [] }, "NO SOL NEEDED: x", null),
  /checks: 4 total, 0 pending, 2 bad \(build; lint\)\n {2}cancelled after an earlier pass \(not a failure; re-run to clear\): gh run rerun 222 -R croprxsolutions\/CRX_Manager_V1\.0;\n/);
// A cancel with no pass anywhere, a real failure, or one already excused gets no re-run hint.
for (const rollup of [[{ ...run("build", "CANCELLED"), detailsUrl: url(222) }],
  [{ ...run("build", "FAILURE"), detailsUrl: url(222) }, run("build", "SUCCESS")],
  [{ ...run("build", "CANCELLED"), detailsUrl: url(222) }, run("build", "SUCCESS")],
  // Terra r1: a failure between the pass and the cancel; unknown or equal start times.
  [run("build", "SUCCESS", "CI", "2026-12-01T10:00:00Z"), run("build", "FAILURE", "CI", "2026-12-01T11:00:00Z"),
    { ...run("build", "CANCELLED", "CI", "2026-12-01T12:00:00Z"), detailsUrl: url(222) }],
  [run("build", "SUCCESS", "CI", null), { ...run("build", "CANCELLED", "CI", null), detailsUrl: url(222) }],
  [run("build", "SUCCESS", "CI", "2026-12-01T10:00:00Z"), { ...run("build", "CANCELLED", "CI", "2026-12-01T10:00:00Z"), detailsUrl: url(222) }]]) {
  assert.doesNotMatch(formatBlock(7, { title: "t", statusCheckRollup: rollup }, { nodes: [] }, "NO SOL NEEDED: x", null), /re-run to clear/);
}
// #3303 shape (2026-12-07): `gh pr ready` cancelled run 47964773086; its bind jobs FAILED because their
// prerequisites were cancelled, and run 47964913937 on the same head passed the same checks.
const OLD_RUN = "47964773086";
const NEW_RUN = "47964913937";
const job = (name, conclusion, runId, startedAt) => ({ ...run(name, conclusion, "CI -- Lint, Type Check, Test, Build", startedAt),
  detailsUrl: `https://github.com/croprxsolutions/CRX_Manager_V1.0/actions/runs/${runId}/job/1` });
const bindNames = ["Classify CI scope", "SQL Migration Validation", "Lint, Type Check, Test, Build", "E2E Smoke Tests"];
const pr3303 = [...bindNames.map((n) => job(n, "FAILURE", OLD_RUN, "2026-12-08T01:44:00Z")),
  // The newer run SKIPPED E2E Smoke Tests (live rows); readiness reads a skip as fine.
  ...bindNames.map((n) => job(n, n === "E2E Smoke Tests" ? "SKIPPED" : "SUCCESS", NEW_RUN, "2026-12-08T01:45:45Z"))];
const runs3303 = { [OLD_RUN]: { conclusion: "cancelled", created_at: "2026-12-08T01:42:14Z", run_started_at: "2026-12-08T01:42:14Z", workflow_id: 9 },
  [NEW_RUN]: { conclusion: "success", created_at: "2026-12-08T01:43:13Z", run_started_at: "2026-12-08T01:43:13Z", workflow_id: 9 } };
assert.deepEqual(checkCounts(pr3303, runs3303), { total: 8, pending: 0, bad: [], cancelledPassed: bindNames });
assert.match(formatBlock(3303, { title: "t", statusCheckRollup: pr3303 }, { nodes: [] }, "NO SOL NEEDED: x", null, runs3303),
  /checks: 8 total, 0 pending, 0 bad; 4 cancelled, passed later \(Classify CI scope; SQL Migration Validation; Lint, Type Check, Test, Build; E2E Smoke Tests\)/);
assert.equal(badCheckLinks(pr3303, runs3303), null);
// Still bad: run not cancelled; run conclusion unknown; no newer pass; the pass is in an OLDER run;
// pass in another workflow; and the same rows with no run data at all.
const noRuns = pr3303.filter((c) => c.conclusion === "FAILURE");
for (const [rollup, runs] of [
  [pr3303, { ...runs3303, [OLD_RUN]: { ...runs3303[OLD_RUN], conclusion: "failure" } }],
  [pr3303, { [NEW_RUN]: runs3303[NEW_RUN] }],
  [noRuns, runs3303],
  [pr3303, { [OLD_RUN]: { ...runs3303[OLD_RUN], created_at: "2026-12-08T02:00:00Z", run_started_at: "2026-12-08T02:00:00Z" }, [NEW_RUN]: runs3303[NEW_RUN] }],
  // Terra r1 HIGH: the old run was RE-RUN after the pass (created_at unchanged, run_started_at moved) and failed again.
  [pr3303, { ...runs3303, [OLD_RUN]: { ...runs3303[OLD_RUN], run_started_at: "2026-12-08T04:47:00Z" } }],
  [pr3303, { ...runs3303, [OLD_RUN]: { ...runs3303[OLD_RUN], run_started_at: undefined } }],
  // Terra r1 MED: a different workflow file that shares the display name.
  [pr3303, { ...runs3303, [NEW_RUN]: { ...runs3303[NEW_RUN], workflow_id: 10 } }],
  [[...noRuns, ...bindNames.map((n) => ({ ...job(n, "SUCCESS", NEW_RUN), workflowName: "Other" }))], runs3303],
  [pr3303, {}],
  // The newer run was itself cancelled, failed (Terra r2: its skip proves nothing), or is unfinished.
  [pr3303, { ...runs3303, [NEW_RUN]: { ...runs3303[NEW_RUN], conclusion: "cancelled" } }],
  [pr3303, { ...runs3303, [NEW_RUN]: { ...runs3303[NEW_RUN], conclusion: "failure" } }],
  [pr3303, { ...runs3303, [NEW_RUN]: { ...runs3303[NEW_RUN], conclusion: null } }],
]) assert.deepEqual(checkCounts(rollup, runs).bad, bindNames);
// Without run data, a CANCELLED check is still excused only by a later SUCCESS, not a skip.
assert.deepEqual(checkCounts([run("build", "CANCELLED"), run("build", "SKIPPED")]).bad, ["build"]);
// #3310 (#3242 shape): a CANCELLED check whose newer, successful run of the same workflow SKIPPED it.
const cancelE2e = [job("E2E Smoke Tests", "CANCELLED", OLD_RUN, "2026-12-08T01:44:00Z"), job("E2E Smoke Tests", "SKIPPED", NEW_RUN, "2026-12-08T01:53:10Z")];
assert.deepEqual(checkCounts(cancelE2e, runs3303), { total: 2, pending: 0, bad: [], cancelledPassed: ["E2E Smoke Tests"] });
// It holds on a cancelled check's own run too, which need not have ended cancelled; the same guards apply.
for (const runs of [
  {},
  { ...runs3303, [NEW_RUN]: { ...runs3303[NEW_RUN], conclusion: "failure" } },
  { ...runs3303, [NEW_RUN]: { ...runs3303[NEW_RUN], workflow_id: 10 } },
  { ...runs3303, [OLD_RUN]: { ...runs3303[OLD_RUN], run_started_at: "2026-12-08T04:47:00Z" } },
]) assert.deepEqual(checkCounts(cancelE2e, runs).bad, ["E2E Smoke Tests"]);
// A cancelled run's TIMED_OUT or CANCELLED-run StatusContext failure is not excused this way.
assert.deepEqual(checkCounts([job("x", "TIMED_OUT", OLD_RUN), job("x", "SUCCESS", NEW_RUN)], runs3303).bad, ["x"]);
// headRuns reads the API only when a failure has a same-named pass, and keeps only this head's runs.
const SHA = "ef95fe568100706e051c2c9125cb16aba826a5bb";
let calls = 0;
// The real call pages with --paginate and --jq, printing one run per line.
let args = null;
const fakeGh = (a) => { calls++; args = a; return [
  { id: 47964773086, head_sha: SHA, conclusion: "cancelled", created_at: "c1", run_started_at: "s1", workflow_id: 9 }, { id: 1, head_sha: "f".repeat(40), conclusion: "success", created_at: "c2" }]
  .map((r) => JSON.stringify(r)).join("\r\n") + "\n"; };
assert.deepEqual(headRuns({ headRefOid: SHA, statusCheckRollup: pr3303 }, fakeGh), { [OLD_RUN]: { conclusion: "cancelled", created_at: "c1", run_started_at: "s1", workflow_id: 9 } });
assert.equal(calls, 1);
assert.ok(args.includes("--paginate"));
assert.deepEqual(headRuns({ headRefOid: SHA, statusCheckRollup: noRuns }, fakeGh), {});
assert.equal(calls, 1);
// A cancelled check with a same-named skip also reads the runs (#3310).
assert.deepEqual(Object.keys(headRuns({ headRefOid: SHA, statusCheckRollup: cancelE2e }, fakeGh)), [OLD_RUN]);
assert.equal(calls, 2);
assert.deepEqual(headRuns({ headRefOid: SHA, statusCheckRollup: pr3303 }, () => { throw new Error("offline"); }), {});

// The re-run targets the repository in the run's own URL (Terra r1).
assert.match(rerunLine([run("build", "SUCCESS", "CI", "2026-12-01T10:00:00Z"),
  { ...run("build", "CANCELLED", "CI", "2026-12-01T11:00:00Z"), detailsUrl: "https://github.com/other/repo/actions/runs/333/job/1" }]),
/gh run rerun 333 -R other\/repo;/);
// A missing run id still says what to do.
assert.match(formatBlock(7, { title: "t", statusCheckRollup: [run("build", "SUCCESS", "CI", "2026-12-01T10:00:00Z"), run("build", "CANCELLED", "CI", "2026-12-01T11:00:00Z")] }, { nodes: [] }, "NO SOL NEEDED: x", null),
  /re-run to clear\): \(a run id is unknown/);

// The Sol line names the list, never "SOL NEEDED".
assert.equal(solListLine("SOL NEEDED: PR #7 at abc: touches x"), "SOL LIST: yes: PR #7 at abc: touches x");
assert.equal(solListLine("NO SOL NEEDED: PR #7 at abc: none"), "SOL LIST: no: PR #7 at abc: none");
assert.match(formatBlock(7, { title: "t", statusCheckRollup: [] }, { nodes: [] }, "SOL NEEDED: x", null), /\n  SOL LIST: yes: x$/);

// TAHA LANE: the merge gate's check (#2842 read READY but the gate refused, 2026-12-01).
const { devGuardFileLine, findSolProof, solProofLine, tahaLaneLine } = await import("./pr-readiness.mjs");
const yes = () => true, no = () => false;
const migration = { filename: "supabase/migrations/20270413190000_x.sql", sql: "update invoices set note = 'x';" };
assert.equal(tahaLaneLine(7, { files: [{ filename: "docs/a.md" }], tahaApproved: yes }), "  TAHA LANE: no");
assert.match(tahaLaneLine(7, { files: [migration], tahaApproved: no }), /^  TAHA LANE: needs Taha's GitHub Approve - NOT READY: it changes Taha's areas \(supabase\/migrations\/20270413190000_x\.sql\).*--add-reviewer TahaKhanAbdalli/);
assert.match(tahaLaneLine(7, { files: [{ filename: "src/pages/Quotes.tsx" }], tahaApproved: no }), /NOT READY/);
assert.equal(tahaLaneLine(7, { files: [migration], tahaApproved: yes }), "  TAHA LANE: Taha APPROVED this head");
const guardOnlyFiles = [{ filename: ".claude/hooks/pr-claim-lib.mjs" }];
assert.equal(tahaLaneLine(7, { files: guardOnlyFiles, tahaApproved: yes }), "  TAHA LANE: Taha or Max APPROVED this head");
assert.match(tahaLaneLine(7, { files: guardOnlyFiles, tahaApproved: no }), /needs Taha's or Max's \(kalin-mv\) GitHub Approve - NOT READY/);
// Unreadable SQL: his Approve is not enough; the line names Mason's override code, not a review request (Terra r1 MED).
// Unreadable files or the block's own files: no override either, a hand merge (Mason, 2026-12-08).
for (const [files, expected] of [
  [null, /^  TAHA LANE: no agent merge and no override.* - NOT READY: /],
  [[{ ...migration, sql: null }], /^  TAHA LANE: needs Mason's `taha override` code .* - NOT READY: /],
  [[{ filename: ".claude/hooks/pr-merge-guard.mjs" }], /^  TAHA LANE: no agent merge and no override.* - NOT READY: /],
]) {
  const line = tahaLaneLine(7, { files, tahaApproved: yes });
  assert.match(line, expected);
  assert.doesNotMatch(line, /add-reviewer/);
}

// A PR into Dev: no Taha lane or hold; guard files are Mason's to merge (Mason, 2026-12-31).
const ours = { baseRefName: "Dev", headRefName: "claude/x", author: { login: "masonwells1" } };
assert.equal(devGuardFileLine([migration, { filename: "src/pages/Quotes.tsx" }], ours), "  GUARD FILES: no (into Dev: no Taha Approve, no 4-hour hold)");
assert.match(devGuardFileLine([{ filename: ".claude/hooks/pr-merge-guard.mjs" }], ours), /^  GUARD FILES: NOT READY for an agent merge - .*Mason merges it by hand\. It needs no Approve from Taha/);
assert.match(devGuardFileLine(null, ours), /NOT READY.*fail closed/);
for (const his of [{ ...ours, headRefName: "taha/x" }, { ...ours, author: { login: "TahaKhanAbdalli" } }]) {
  assert.match(devGuardFileLine([migration], his), /GUARD FILES: no .*\n  PERSON MERGES: NOT READY for an agent merge - it is Taha's own pull request/);
}

// Sol proof: printed only for a Sol-list PR; a found proof never reads as missing.
assert.equal(solProofLine("NO SOL NEEDED: x", null), null);
assert.equal(solProofLine("SOL NEEDED: x", { head_sha: HEAD }), "  Sol proof: found (Sol reviewed 282ae54fa945)");
assert.match(solProofLine("SOL NEEDED: x", null), /^  Sol proof: NONE on this computer - NOT READY/);
assert.match(solProofLine("SOL NEEDED: x", null, { headRefName: "release/next", baseRefName: "main" }), /not needed on the release head/);
assert.match(solProofLine("SOL NEEDED: x", null, { headRefName: "hotfix/a", baseRefName: "main" }), /NOT READY/);
// No readable proof folder finds nothing (a real proof is proven by running it on a PR).
assert.equal(findSolProof({ view: { headRefOid: HEAD, baseRefOid: OLD, baseRefName: "staging" }, dirs: ["C:/no/such/dir"], gh: () => { throw new Error("no gh"); } }), null);

const thread = (isResolved, isOutdated, login, path) => ({ isResolved, isOutdated, comments: { nodes: [{ author: { login }, path }] } });
assert.deepEqual(openThreads({ nodes: [
  thread(false, false, "chatgpt-codex-connector", "src/a.ts"),
  thread(true, false, "coderabbitai", "src/b.ts"),
  thread(false, true, "taha", "src/c.ts"),
] }), ["chatgpt-codex-connector src/a.ts"]);

// Teammate comments: shown early, never a silent 0 when the read failed or was cut off.
const URL1 = "https://github.com/croprxsolutions/CRX_Manager_V1.0/pull/1650#issuecomment-6728662906";
assert.equal(teammateLines(7, { comments: [], truncated: false }), "  unanswered teammate comments: 0");
const one = teammateLines(7, { comments: [{ login: "tahakhanabdalli", url: URL1 }], truncated: false });
assert.match(one, /: 1 - NOT READY: /);
assert.match(one, /\n    - @tahakhanabdalli https:\/\/github\.com\/.*#issuecomment-6728662906$/);
assert.match(teammateLines(7, null), /: UNREADABLE - NOT READY: .*gh pr view 7 --comments/);
const cut = teammateLines(7, { comments: [], truncated: true });
assert.match(cut, /: 0 seen, list TRUNCATED - NOT READY/);
assert.doesNotMatch(cut, /^  unanswered teammate comments: 0$/);
// The line sits right after the head line, before checks and threads.
const block = formatBlock(7, { title: "t", statusCheckRollup: [] }, { nodes: [] }, "NO SOL NEEDED: x", null).split("\n");
assert.match(block[2], /^  unanswered teammate comments: UNREADABLE/);
assert.doesNotMatch(block.join("\n"), /READY: yes/);

// ready-for-taha: only Taha's latest decisive review on the exact head counts.
const labelled = { headRefOid: HEAD, labels: [{ name: "ready-for-taha" }] };
const taha = (state, sha = HEAD) => ({ author: { login: "TahaKhanAbdalli" }, commit: { oid: sha }, state });
assert.equal(tahaApprovalLine(7, { headRefOid: HEAD, reviews: [taha("APPROVED")] }), null);
assert.equal(tahaApprovalLine(7, { ...labelled, baseRefName: "Dev" }), null, "a PR into Dev never waits on Taha, label or not");
assert.match(tahaApprovalLine(7, { ...labelled, baseRefName: "staging" }), /NOT READY/);
assert.match(tahaApprovalLine(7, labelled), /waiting on Taha - NOT READY: .*282ae54fa945/);
assert.match(tahaApprovalLine(7, { ...labelled, reviews: [taha("APPROVED", OLD)] }), /NOT READY/);
assert.match(tahaApprovalLine(7, { ...labelled, reviews: [{ ...taha("APPROVED"), author: { login: "mason" } }] }), /NOT READY/);
assert.match(tahaApprovalLine(7, { ...labelled, reviews: [taha("APPROVED"), taha("CHANGES_REQUESTED")] }), /NOT READY/);
assert.equal(tahaApprovalLine(7, { ...labelled, reviews: [taha("APPROVED"), taha("COMMENTED")] }), "  ready-for-taha: Taha APPROVED the head");
assert.equal(formatBlock(7, { ...labelled, title: "t", statusCheckRollup: [] }, { nodes: [] }, "NO SOL NEEDED: x", null).split("\n")[3].startsWith("  ready-for-taha: waiting"), true);

// [HOLD FOR MASON] in the title is never ready; no title is unreadable, so also not ready.
assert.match(ownerHoldLine({ title: "feat: x [hold for mason]" }), /^  owner hold: NOT READY - .*HOLD FOR MASON/);
assert.match(ownerHoldLine({}), /NOT READY/);
assert.equal(ownerHoldLine({ title: "feat: x" }), null);
assert.match(formatBlock(7, { title: "x [HOLD FOR MASON]", statusCheckRollup: [] }, { nodes: [] }, "NO SOL NEEDED: x", null), /\n {2}owner hold: NOT READY/);

// Main CI suite: a head with only Vercel's checks (GitHub dropped the PR event, #2881 on 2026-12-02) is NOT READY.
const vercelOnly = [
  { __typename: "StatusContext", context: "Vercel Preview Comments", state: "SUCCESS" },
  { __typename: "CheckRun", name: "Vercel – crx-manager-v1-0", status: "COMPLETED", conclusion: "SUCCESS" },
];
assert.match(mainCiLine(7, vercelOnly), /^  main CI run on head: NO - NOT READY: .*gh pr close 7 && gh pr reopen 7/);
assert.match(mainCiLine(7, []), /NOT READY/);
// Another workflow's job with the same name does not count.
assert.match(mainCiLine(7, [{ __typename: "CheckRun", workflowName: "Other", name: "Lint, Type Check, Test, Build", status: "COMPLETED", conclusion: "SUCCESS" }]), /NOT READY/);
const withCi = [...vercelOnly, { __typename: "CheckRun", workflowName: "CI -- Lint, Type Check, Test, Build", name: "Lint, Type Check, Test, Build", status: "COMPLETED", conclusion: "SUCCESS" }];
assert.equal(mainCiLine(7, withCi), "  main CI run on head: yes");
const ciBlock = formatBlock(7, { title: "t", statusCheckRollup: vercelOnly }, { nodes: [] }, "NO SOL NEEDED: x", null);
assert.match(ciBlock, /\n  checks: 2 total, 0 pending, 0 bad\n  main CI run on head: NO - NOT READY/);
// Bad checks get their run link (links only, never log text); passing ones do not.
const failRun = { __typename: "CheckRun", workflowName: "CI", name: "test", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://github.com/o/r/actions/runs/9/job/1" };
const failStatus = { __typename: "StatusContext", context: "Vercel", state: "FAILURE", targetUrl: "https://vercel.com/x" };
const okRun = { __typename: "CheckRun", workflowName: "CI", name: "lint", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "https://github.com/o/r/actions/runs/8" };
assert.equal(badCheckLinks([okRun]), null);
assert.equal(badCheckLinks([failRun, failStatus, okRun]),
  "  bad check links:\n    - test: https://github.com/o/r/actions/runs/9/job/1\n    - Vercel: https://vercel.com/x");
assert.match(formatBlock(7, { title: "t", statusCheckRollup: [failRun] }, { nodes: [] }, "NO SOL NEEDED: x", null),
  /1 bad \(test\)\n  bad check links:\n    - test: https:\/\/github\.com/);

// Pin the whole small policy so a later edit cannot silently re-enable open events or memory.
assert.equal(readFileSync(new URL("../.gemini/config.yaml", import.meta.url), "utf8")
  .replaceAll("\r\n", "\n").replace(/^#.*\n/gm, "").trimEnd(), `memory_config:
  disabled: true
code_review:
  disable: false
  comment_severity_threshold: LOW
  pull_request_opened:
    include_drafts: false
    code_review: false
    summary: false
    help: false`);

{
  const view = { baseRefName: "staging", state: "OPEN", headRefOid: HEAD };
  const bot = { login: "gemini-code-assist", __typename: "Bot" };
  const current = { author: bot, state: "COMMENTED", commit: { oid: HEAD }, url: "review-url" };
  const request = { author: { login: "github-actions", __typename: "Bot" },
    body: `/gemini review\n<!-- crx-gemini-request pr=7 sha=${HEAD} -->`, url: "request-url" };
  const thread = { comments: { pageInfo: { hasNextPage: false }, nodes: [{ author: bot, url: "inline-url" }] }, isResolved: false, isOutdated: false };
  const page = (nodes) => ({ pageInfo: { hasPreviousPage: false }, nodes });
  function report({ comments = [], reviews = [], nodes = [], files = [], patch = {}, change = {} } = {}) {
    const pullRequest = { headRefOid: HEAD, comments: page(comments), reviews: page(reviews), ...change };
    return geminiReport(7, { ...view, ...patch }, { nodes }, files, () => JSON.stringify({ data: { repository: { pullRequest } } }));
  }
  assert.equal(report({ patch: { baseRefName: "main" } }), null);
  assert.match(report(), /unavailable/);
  assert.match(report({ patch: { isDraft: true } }), /outside automatic/);
  assert.match(report({ comments: [request] }), /requested.*unconfirmed.*request-url/);
  assert.match(report({ comments: [{ ...request, body: request.body.replace(/\n/g, "\r\n") }] }), /requested/);
  assert.match(report({ change: { mergedAt: "2026-12-16T13:00:00Z" },
    reviews: ["12:59", "13:01"].map(time => ({ ...current, submittedAt: "2026-12-16T" + time + ":00Z" })) }), /review on current commit.*late feedback/);
  assert.match(report({ change: { mergedAt: "2026-12-16T13:00:00Z" },
    comments: [{ author: bot, createdAt: "2026-12-16T13:01:00Z" }] }), /late feedback/);
  assert.doesNotMatch(report({ comments: [{ ...request, body: request.body.replace(HEAD, OLD) }] }), /requested/);
  assert.match(report({ reviews: [current], comments: [request] }), /review on current commit.*inspect summaries.*review-url/);
  assert.match(report({ reviews: [{ ...current, commit: { oid: OLD } }] }), /outdated review/);
  assert.match(report({ change: { mergedAt: "2026-12-16T13:00:00Z" },
    reviews: [{ ...current, submittedAt: "2026-12-16T13:01:00Z" }] }), /late review/);
  assert.match(report({ reviews: [{ ...current, author: { ...bot, __typename: "User" } }] }), /unavailable/);
  assert.match(report({ comments: [{ author: bot, url: "summary-url" }] }), /feedback without verified.*summary-url/);
  assert.match(report({ nodes: [thread, { ...thread, isResolved: true }, { ...thread, isOutdated: true }] }), /NOT READY.*1 open thread.*investigate.*inline-url/);
  assert.doesNotMatch(report({ reviews: [current] }), /NOT READY/);
  const replies = [{ author: { login: "staff" } }, { author: bot, url: "reply-url" }, { author: bot, url: "more-url" }];
  assert.match(report({ nodes: [{ comments: { ...thread.comments, nodes: replies } }] }), /1 open thread.*reply-url.*more-url/);
  assert.match(report({ nodes: [{ comments: { nodes: [], pageInfo: { hasNextPage: true } } }] }), /coverage unverified.*inspect full history/);
  assert.match(report({ files: null }), /file list unavailable/);
  assert.match(report({ change: { mergedAt: "2026-12-16T13:00:00Z" },
    nodes: [{ ...thread, comments: { nodes: [{ author: bot, createdAt: "2026-12-16T13:01:00Z" }] } }] }), /late feedback/);
  assert.match(report({ files: [{ previous_filename: ".github/workflows/ci.yml" }] }), /workflow files separately/);
  assert.match(report({ change: { headRefOid: OLD }, reviews: [current] }), /coverage unverified/);
  const partial = { headRefOid: HEAD, comments: page([]), reviews: page([current]) };
  assert.match(geminiReport(7, view, {}, [], () => JSON.stringify({ errors: [{}],
    data: { repository: { pullRequest: partial } } })), /coverage unverified/);
  assert.match(report({ change: { comments: { ...page([]), pageInfo: { hasPreviousPage: true } } } }), /inspect full history/);
  assert.match(geminiReport(7, view, {}, [], () => { throw new Error("offline"); }), /coverage unverified/);
}
// A changed plan contract with no recorded cold challenge gets a warning (2026-12-22).
{
  const plan = "docs/plans/2026-12-22-example-CONTRACT.md";
  const line = (text, filename = plan) => planChallengeLine([{ filename }], () => text);
  assert.match(line("# Contract\nScreen only, no migration."), /WARNING - no challenge recorded, or it was skipped, in docs\/plans\/2026-12-22-example-CONTRACT\.md/);
  assert.match(line("## Challenge: not run"), /WARNING/);
  assert.match(line("Astra challenge skipped"), /WARNING/);
  assert.match(line("Cold challenge: skipped (screen-only, no server change)."), /WARNING/);
  assert.equal(line("The two plan challenges called for native validation and proof of the separate start; browser check pending."), null);
  // A bare heading is not a record; what follows it is.
  assert.match(line("## Challenge\n\nNot yet run."), /WARNING/);
  assert.match(line("## Challenge\n"), /WARNING/);
  assert.match(line("## Cold challenge\nNot run. No Codex here, so the Astra challenge could not start."), /WARNING/);
  assert.match(line("## Challenge record\n\n## Risks"), /WARNING/);
  assert.equal(line("## Challenge record\n\nAstra (high), 2026-12-21: 62 items."), null);
  assert.equal(line("## Challenge\nNone needed: the behavior is unchanged."), null);
  assert.equal(line("## Cold challenge (Astra, high, 24 findings)"), null);
  assert.equal(line("The behavior is unchanged, so no new challenge was needed."), null);
  assert.equal(line("Challenged once by Astra.\nBrowser test: not run"), null);
  assert.equal(line("no mention", "docs/plans/2026-12-22-example.md"), null);
  assert.equal(line("no mention", "src/lib/contract.ts"), null);
  assert.match(planChallengeLine([{ filename: plan }], () => { throw new Error("404"); }), /could not read/);
  assert.match(planChallengeLine(null, () => ""), /UNREADABLE/);
}
// Sol proofs in a real temporary folder: a carried skip traces only to an UNTRACKED owner acceptance, also
// though the folder's tracked names are now read lazily and once per folder.
{
  const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { execFileSync } = await import("node:child_process");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { scratchHookEnvironment } = await import("../.claude/hooks/git-test-env.mjs");
  const repo = mkdtempSync(join(tmpdir(), "prr-"));
  try {
    const git = (...args) => execFileSync("git", ["-C", repo, ...args], { env: scratchHookEnvironment(repo), stdio: "ignore" });
    git("init", "-q");
    const BASE = "b".repeat(40), ROOT_HEAD = "c".repeat(40), now = Date.now(), at = new Date(now - 60_000).toISOString();
    const url = "https://github.com/croprxsolutions/CRX_Manager_V1.0/pull/7";
    const skip = { n: 1, severity: "HIGH", ref: "a".repeat(12), accepted_at: at, pull_request: 7, pull_request_url: url };
    const proof = (head_sha, mode, entry) => ({
      verdict: "clean", model: "gpt-6.2-sol", reasoning_effort: "high", codex_ran: false, carried_forward: true,
      head_sha, base_sha: BASE, timestamp: at, owner_accepted: [entry],
      carry: { mode, from_head: "d".repeat(40), from_base: BASE,
        root_review: { head_sha: "d".repeat(40), base_sha: BASE, timestamp: at, owner_accepted: true } },
    });
    const carried = { ...skip, carried_from: { head_sha: ROOT_HEAD, ref: skip.ref, n: 1, accepted_at: at, severity: "HIGH" } };
    const fixture = (name) => `codex-review-${name}.json`;
    writeFileSync(join(repo, fixture("fixture-head")), JSON.stringify(proof(HEAD, "owner_accepted_carried", carried)));
    writeFileSync(join(repo, fixture("fixture-root")), JSON.stringify(proof(ROOT_HEAD, "owner_accepted", skip)));
    const view = { headRefOid: HEAD, baseRefOid: BASE, baseRefName: "staging", number: 7, url, commits: [] };
    const find = () => findSolProof({ view, dirs: [repo], gh: () => "0", now });
    assert.equal(find()?.head_sha, HEAD);
    git("add", fixture("fixture-root"));
    assert.equal(find(), null);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}

// Reads fetched ahead: never more than the cap at once, and a failure does not stop the rest.
{
  const { firstGhArgs, limiter } = await import("./pr-readiness.mjs");
  const run = limiter(2);
  let active = 0, most = 0;
  const task = (i) => run(async () => {
    most = Math.max(most, ++active);
    await new Promise((resolve) => setImmediate(resolve));
    active--;
    if (i === 1) throw new Error("x");
    return i;
  });
  const results = await Promise.allSettled([0, 1, 2, 3, 4].map(task));
  assert.equal(most, 2);
  assert.deepEqual(results.map((r) => r.value ?? r.status), [0, "rejected", 2, 3, 4]);
  // A task that throws before it returns a promise is a failure too, and gives its slot back.
  const one = limiter(1);
  const thrown = await Promise.allSettled([one(() => { throw new Error("at once"); }), one(async () => "next")]);
  assert.deepEqual(thrown.map((r) => r.value ?? r.reason.message), ["at once", "next"]);
  // The args of a library read, captured without running anything; a read that makes no call gives null.
  assert.deepEqual(firstGhArgs((read) => { try { read(["a", "1"]); } catch {} read(["b"]); }), ["a", "1"]);
  assert.equal(firstGhArgs(() => {}), null);
}
console.log("pr-readiness.test: all assertions passed");
