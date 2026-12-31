#!/usr/bin/env node
// Self-test for known-issues-queue's lane rules. Run: node scripts/known-issues-queue.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildQueue, classify, inFlight, landed, parseIssue } from "./known-issues-queue.mjs";

const issue = (over = {}) => {
  const { labels = ["fix soon", "topic:maps"], ...rest } = over;
  return parseIssue({ number: 100, title: "A map bug", body: "The map does not redraw.", assignees: [], comments: [],
    author: { login: "masonwells1" }, labels: labels.map((name) => ({ name })), ...rest });
};
const lane = (over, prs) => classify(issue(over), prs).lane;

assert.deepEqual([issue().slug, issue().area, issue().title], ["#100", "maps", "A map bug"]);
assert.equal(lane(), "WORK");

// Labels: only fix soon is worked; a hold or a missing topic skips.
assert.equal(lane({ labels: ["topic:maps"] }), "SKIP");
assert.equal(lane({ labels: ["fix soon", "not now", "topic:maps"] }), "SKIP");
assert.equal(lane({ labels: ["fix soon"] }), "SKIP");
for (const l of ["held-off", "ready-for-taha", "HOLD: wait", "do not merge: needs #1 first"]) assert.equal(lane({ labels: ["fix soon", "topic:maps", l] }), "SKIP", l);
assert.equal(lane({ labels: ["fix soon", "topic:thresholds"] }), "WORK");

// Taha's issues and lanes.
assert.equal(lane({ author: { login: "TahaKhanAbdalli" } }), "SKIP");
assert.equal(lane({ assignees: [{ login: "TahaKhanAbdalli" }] }), "SKIP");
for (const title of ["Quote Builder acres", "customer statements", "Month-End close", "payments", "purchasing hold"]) assert.equal(lane({ title }), "SKIP", title);
assert.equal(lane({ labels: ["fix soon", "topic:billing"], title: "Write-off can repeat" }), "SKIP");
assert.equal(lane({ body: "The shared below-cost list misses the grower split." }), "SKIP");
// Mason's own field billing stays workable even though it says "invoice".
assert.equal(lane({ labels: ["fix soon", "topic:field-app"], title: "field application job invoices" }), "WORK");
// A field topic does not excuse a payments topic beside it.
assert.equal(lane({ labels: ["fix soon", "topic:field-app", "topic:payments"], title: "Wrong amount after editing" }), "SKIP");

// Decisions, rollouts, dependencies and assignees; a comment counts as much as the body.
assert.equal(lane({ body: "Waiting on Mason's decision before building." }), "SKIP");
assert.equal(lane({ comments: [{ body: "Mason must decide whether customers pay this fee." }] }), "SKIP");
assert.equal(lane({ body: "This goes live with the pilot." }), "SKIP");
assert.equal(lane({ body: "Parked until 2027-01-05." }), "SKIP");
assert.equal(lane({ body: "Blocked by another change." }), "SKIP");
assert.equal(lane({ assignees: [{ login: "someone" }] }), "SKIP");

// In flight: a PR that names the issue by number or link, never a longer number.
const prs = [{ number: 1, title: "fix #100", body: "" }, { number: 2, title: "", body: "see https://github.com/croprxsolutions/CRX_Manager_V1.0/issues/100" }, { number: 3, title: "#1001", body: "" },
  { number: 4, title: "", body: "see https://github.com/another/repo/issues/100 and another/repo#100" }];
assert.deepEqual(inFlight(issue(), prs), [1, 2]);
assert.equal(lane({}, [1]), "SKIP");

// Merged to Dev or staging but not live yet: the issue is still open, so a second worker must not start.
const merged = [{ number: 11, title: "x", body: "Part of #100" }, { number: 12, title: "x", body: "Fixes https://github.com/croprxsolutions/CRX_Manager_V1.0/issues/100" },
  { number: 13, title: "x", body: "See also #100" }, { number: 14, title: "x", body: "Part of #1001" }, { number: 15, title: "x", body: "This does not fix #100" }];
assert.deepEqual(landed(issue(), merged), [11, 12]);
assert.equal(buildQueue([issue()], [], merged)[0].lane, "SKIP");
assert.equal(buildQueue([issue()], [], [merged[2]])[0].lane, "WORK");

// Order: WORK first, then the oldest issue.
const q = buildQueue([issue({ number: 9 }), issue({ number: 5, labels: ["topic:maps"] }), issue({ number: 7 })], []);
assert.deepEqual(q.map((x) => x.number), [7, 9, 5]);

// The loop is off: the command lists no work and exits non-zero.
const cli = spawnSync(process.execPath, [fileURLToPath(new URL("./known-issues-queue.mjs", import.meta.url))], { encoding: "utf8" });
assert.equal(cli.status, 1);
assert.match(cli.stderr, /loop is off/);
assert.equal(cli.stdout, "");

console.log("known-issues-queue: all checks passed");
