#!/usr/bin/env node
// Self-test for pr-readiness's pure helpers with fixture PR views.
// Run: node scripts/pr-readiness.test.mjs
import assert from "node:assert/strict";
import { checkCounts, codexReviewedHead, formatBlock, openThreads, solListLine, tahaApprovalLine, teammateLines } from "./pr-readiness.mjs";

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

// The Sol line names the list, never "SOL NEEDED".
assert.equal(solListLine("SOL NEEDED: PR #7 at abc: touches x"), "SOL LIST: yes: PR #7 at abc: touches x");
assert.equal(solListLine("NO SOL NEEDED: PR #7 at abc: none"), "SOL LIST: no: PR #7 at abc: none");
assert.match(formatBlock(7, { title: "t", statusCheckRollup: [] }, { nodes: [] }, "SOL NEEDED: x", null), /\n  SOL LIST: yes: x$/);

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

console.log("pr-readiness.test: all assertions passed");
