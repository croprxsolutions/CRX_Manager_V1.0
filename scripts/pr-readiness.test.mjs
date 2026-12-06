#!/usr/bin/env node
// Self-test for pr-readiness's pure helpers with fixture PR views.
// Run: node scripts/pr-readiness.test.mjs
import assert from "node:assert/strict";
import { badCheckLinks, checkCounts, codexReviewedHead, formatBlock, mainCiLine, openThreads, ownerHoldLine, rerunLine, solListLine, tahaApprovalLine, teammateLines } from "./pr-readiness.mjs";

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
const { findSolProof, solProofLine, tahaLaneLine } = await import("./pr-readiness.mjs");
const yes = () => true, no = () => false;
const migration = { filename: "supabase/migrations/20270413190000_x.sql", sql: "update invoices set note = 'x';" };
assert.equal(tahaLaneLine(7, { files: [{ filename: "docs/a.md" }], tahaApproved: yes }), "  TAHA LANE: no");
assert.match(tahaLaneLine(7, { files: [migration], tahaApproved: no }), /^  TAHA LANE: needs Taha's GitHub Approve - NOT READY: it changes Taha's areas \(supabase\/migrations\/20270413190000_x\.sql\).*--add-reviewer TahaKhanAbdalli/);
assert.match(tahaLaneLine(7, { files: [{ filename: "src/pages/Quotes.tsx" }], tahaApproved: no }), /NOT READY/);
assert.equal(tahaLaneLine(7, { files: [migration], tahaApproved: yes }), "  TAHA LANE: Taha APPROVED this head");
// Unreadable files, unreadable SQL, or the block's own files: his Approve is not enough, as at the gate.
// The line then names Mason's override code, not a review request (Terra r1 MED).
for (const files of [null, [{ ...migration, sql: null }], [{ filename: ".claude/hooks/pr-merge-guard.mjs" }]]) {
  const line = tahaLaneLine(7, { files, tahaApproved: yes });
  assert.match(line, /^  TAHA LANE: needs Mason's `taha override` code .* - NOT READY: /);
  assert.doesNotMatch(line, /add-reviewer/);
}

// Sol proof: printed only for a Sol-list PR; a found proof never reads as missing.
assert.equal(solProofLine("NO SOL NEEDED: x", null), null);
assert.equal(solProofLine("SOL NEEDED: x", { head_sha: HEAD }), "  Sol proof: found (Sol reviewed 282ae54fa945)");
assert.match(solProofLine("SOL NEEDED: x", null), /^  Sol proof: NONE on this computer - NOT READY/);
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
console.log("pr-readiness.test: all assertions passed");
