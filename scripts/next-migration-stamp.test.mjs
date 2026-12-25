#!/usr/bin/env node
// Self-test for next-migration-stamp's choice logic with fixture stamp lists.
// Run: node scripts/next-migration-stamp.test.mjs
import assert from "node:assert/strict";
import { fullPrFiles, laterStamps, nextStamp, runTogether, stampOf, hotfixStamp, staleStampWarning } from "./next-migration-stamp.mjs";

const NOW = new Date("2026-11-02T12:00:30Z");
const fixture = [
  { stamp: "20261101090000", source: "origin/main" },
  { stamp: "20261102180000", source: "open PR #1313" },
  { stamp: "20261102170000", source: "worktree C:/x" },
];

// Above the max (an open PR's) by at least the gap, and never equal to any listed stamp.
const a = nextStamp(fixture, { now: NOW });
assert.equal(a.stamp, "20261102190000");
assert.equal(a.top.source, "open PR #1313");
assert.ok(fixture.every((s) => a.stamp > s.stamp));

// Gap is configurable.
assert.equal(nextStamp(fixture, { gapMinutes: 5, now: NOW }).stamp, "20261102180500");

// Live high-water above everything on disk wins.
assert.equal(nextStamp([...fixture, { stamp: "20261103000000", source: "live" }], { now: NOW }).stamp, "20261103010000");

// When everything is old, use now rounded up to the next whole minute.
assert.equal(nextStamp([{ stamp: "20260101000000", source: "origin/main" }], { now: NOW }).stamp, "20261102120100");
assert.equal(nextStamp([], { now: NOW }).stamp, "20261102120100");

// A stamp with out-of-range digits still yields a strictly higher stamp.
const odd = nextStamp([{ stamp: "20261102235999", source: "origin/main" }], { gapMinutes: 0, now: NOW });
assert.ok(odd.stamp > "20261102235999", odd.stamp);

assert.equal(stampOf("supabase/migrations/20261102180000_x.sql"), "20261102180000");
assert.equal(stampOf("supabase/migrations/README.md"), null);
assert.equal(stampOf("20261102180000_x.sql"), "20261102180000");

// laterStamps: only stamps strictly above, lowest first, each place named once.
assert.deepEqual(laterStamps(fixture, "20261102170000"), ["20261102180000 (open PR #1313)"]);
assert.deepEqual(
  laterStamps([...fixture, { stamp: "20261102180000", source: "worktree C:/y" }, { stamp: "20261102180000", source: "open PR #1313" }, { stamp: "20261102175000", source: "origin/main" }], "20261102170000"),
  ["20261102175000 (origin/main)", "20261102180000 (open PR #1313, +1 more)"],
);
assert.deepEqual(laterStamps(fixture, "20261102180000"), []);
// A stamp only in worktrees names one of them.
assert.deepEqual(laterStamps([{ stamp: "20261103000000", source: "worktree C:/b" }, { stamp: "20261103000000", source: "worktree C:/a" }], "20261102000000"), ["20261103000000 (worktree C:/a, +1 more)"]);


// #1838 HIGH 1: a hotfix stamp sits just above main's newest (and live's), below the oldest one waiting on staging.
assert.equal(hotfixStamp({ mainTop: "20270109100000" }), "20270109100100");
assert.equal(hotfixStamp({ mainTop: "20270109100000", live: "20270109120000" }), "20270109120100");
assert.equal(hotfixStamp({ mainTop: "20270109100000", taken: new Set(["20270109100100"]) }), "20270109100200");
assert.equal(hotfixStamp({ mainTop: "20270109100000", ceiling: "20270110000000" }), "20270109100100");
assert.throws(() => hotfixStamp({ mainTop: "20270109100000", ceiling: "20270109100001" }), /no free stamp/);
assert.equal(hotfixStamp({ mainTop: "20270109105930" }), "20270109110000");
assert.equal(hotfixStamp({ mainTop: "20270109100030", ceiling: "20270109100100" }), "20270109100031", "a free second when no whole minute fits");
// Catch-up warning (#3150): a branch migration overtaken on staging, or holding less than an open PR's stamp.
{
  const added = ["supabase/migrations/20261102110000_b.sql", "supabase/migrations/20261102100000_a.sql"];
  const own = [{ stamp: "20261102110000", source: "worktree C:/x" }, { stamp: "20261102110000", source: "open PR #7" }];
  const seen = [...own, { stamp: "20261102130000", source: "origin/staging" }];
  const warn = staleStampWarning({ added, seen, prNumber: 7, now: NOW });
  assert.match(warn, /^WARNING \(migration stamp\)/);
  assert.match(warn, /20261102130000 \(origin\/staging\)/);
  // Every added migration keeps its order, printed newest first: restamp-migration refuses to move one past another (#3283).
  assert.match(warn, /restamp-migration\.mjs 20261102110000 --to 20261102150000\n.*restamp-migration\.mjs 20261102100000 --to 20261102140000/);
  assert.match(staleStampWarning({ added, seen: [{ stamp: "20261102130000", source: "open PR #9" }], prNumber: 7, now: NOW }), /only if that PR merges first/);
  // Its own PR and worktrees never count; neither does an older stamp.
  assert.equal(staleStampWarning({ added, seen: [...own, { stamp: "20261102130000", source: "worktree C:/y" }, { stamp: "20261101000000", source: "origin/staging" }], prNumber: 7, now: NOW }), null);
  assert.equal(staleStampWarning({ added: [], seen, prNumber: 7, now: NOW }), null);
}
// Large PRs: every page is read, in order, past what the listing promised.
const fakeGh = (files, moved = []) => (lists) => lists.map((args) => {
  if (args[0] === "pr") return moved.includes(Number(args[2])) ? "head new-base\n" : "head base\n";
  if (args[1] === "--paginate") return files.after[args[2].match(/pulls\/(\d+)/)[1]].join("\n");
  const [, number, n] = args[1].match(/pulls\/(\d+)\/files\?per_page=100&page=(\d+)$/);
  return files[number].slice((n - 1) * 100, n * 100).join("\n");
});
const names = (count) => Array.from({ length: count }, (_, i) => `f${i}`);
const big = { 1: names(250), 2: names(300), 3: names(100), 4: names(3100) };
const listed = [{ number: 1, changedFiles: 250 }, { number: 2, changedFiles: 101 }, { number: 3 }, { number: 4, changedFiles: 3100 }].map((pr) => ({ ...pr, headRefOid: "head", baseRefOid: "base" }));
const read = fullPrFiles(listed, fakeGh(big));
for (const n of [1, 2, 3]) assert.deepEqual(read.get(n), big[n]);
assert.equal(read.get(4).length, 3000, "stops at GitHub's cap, which collect() refuses");
const reread = fullPrFiles(listed.slice(0, 2), fakeGh({ ...big, after: { 2: ["pushed-meanwhile"] } }, [2]));
assert.deepEqual(reread.get(2), ["pushed-meanwhile"], "a PR whose head or base moved during the read is read again in order");
assert.deepEqual(reread.get(1), big[1]);

const echo = (text, wait) => ["-e", `setTimeout(() => process.stdout.write("${text}"), ${wait})`];
assert.deepEqual(runTogether(process.cwd(), process.execPath, [echo("a", 200), echo("b", 0)]), ["a", "b"], "outputs keep the request order");
assert.throws(() => runTogether(process.cwd(), process.execPath, [echo("a", 0), ["-e", "process.exit(3)"]]), /failed/, "one failed request fails the whole read");

console.log("next-migration-stamp tests passed");
