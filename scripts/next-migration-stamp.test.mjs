#!/usr/bin/env node
// Self-test for next-migration-stamp's choice logic with fixture stamp lists.
// Run: node scripts/next-migration-stamp.test.mjs
import assert from "node:assert/strict";
import { laterStamps, nextStamp, stampOf, hotfixStamp, staleStampWarning } from "./next-migration-stamp.mjs";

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
  // A later stamp on Dev has not landed, so it never asks for a restamp.
  assert.equal(staleStampWarning({ added, seen: [...own, { stamp: "20261102130000", source: "Dev branch" }], prNumber: 7, now: NOW }), null);
  assert.equal(staleStampWarning({ added: [], seen, prNumber: 7, now: NOW }), null);
}
console.log("next-migration-stamp tests passed");
