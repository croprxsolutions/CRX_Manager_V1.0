#!/usr/bin/env node
// Self-test for known-issues-queue's lane rules. Run: node scripts/known-issues-queue.test.mjs
import assert from "node:assert/strict";
import { buildQueue, classify, inFlight, parseEntry } from "./known-issues-queue.mjs";

const entry = (head, owner = "unassigned") => parseEntry("2026-12-01-x.md",
  `## 2026-12-01 — Title here\n\n${head}\n**Owner:** ${owner}. **Tracked:** #1.\n\nBody text. **Owner:** not this one.\n`);
const lane = (e, prs) => classify(e, prs).lane;

const open = entry("**Severity:** MED. **Area:** Maps. **Status:** OPEN.");
assert.deepEqual([open.title, open.severity, open.status, open.area, open.owner], ["Title here", "MED", "OPEN", "Maps", "unassigned"]);
assert.equal(lane(open), "WORK");

// Skips: closed states, Taha, Taha's lanes, Mason's calls, rollouts, watch-only, in flight.
assert.equal(lane(entry("**Severity:** LOW. **Area:** Maps. **Status:** ACCEPTED.")), "SKIP");
assert.equal(lane(entry("**Severity:** LOW. **Area:** Maps. **Status:** FIXED (on staging).")), "SKIP");
assert.equal(lane(entry("**Severity:** LOW. **Area:** Maps. **Status:** UNVERIFIED.")), "SKIP");
assert.equal(lane(entry("**Severity:** LOW. **Area:** Maps. **Status:** OPEN.", "Taha (A1)")), "SKIP");
assert.equal(lane(entry("**Severity:** LOW. **Area:** order completion / chemical invoices. **Status:** OPEN.", "Mason's agents (Taha reviews)")), "SKIP");
assert.equal(lane(entry("**Severity:** LOW. **Area:** Quote Builder acres. **Status:** OPEN.")), "SKIP");
assert.equal(lane(entry("**Severity:** LOW. **Area:** Quote Builder field pricing. **Status:** OPEN.")), "SKIP");
assert.equal(lane(entry("**Severity:** LOW. **Area:** Maps. **Status:** BLOCKED.")), "SKIP");
assert.equal(lane(entry("**Severity:** LOW. **Area:** Maps.")), "SKIP");
assert.equal(entry("**Severity:** High. **Area:** Maps. **Status:** OPEN.").severity, "HIGH");
assert.equal(entry("**Severity:** MEDIUM. **Area:** Maps. **Status:** OPEN.").severity, "MED");
assert.equal(entry("**Severity:** odd. **Area:** Maps. **Status:** OPEN.").severity, "HIGH");
assert.equal(lane(entry("**Severity:** LOW. **Area:** Maps. **Status:** NOT FIXED.")), "SKIP");
assert.equal(lane(entry("**Severity:** LOW. **Area:** Maps. **Status:** OPEN, awaiting a decision.")), "SKIP");
assert.equal(lane(entry("**Severity:** LOW. **Area:** Maps. **Status:** OPEN — blocked pending vendor confirmation.")), "SKIP");
assert.equal(lane(entry("**Severity:** LOW. **Area:** Maps. **Status:** OPEN.", "Assigned to Taha")), "SKIP");
// Body text counts: a hidden purchasing topic or a pending Mason decision skips it.
const withBody = (body) => parseEntry("x.md", `## T\n\n**Severity:** LOW. **Area:** Orders. **Status:** OPEN.\n**Owner:** unassigned.\n\n${body}\n`);
assert.equal(lane(withBody("The purchasing hold breaks here.")), "SKIP");
assert.equal(lane(withBody("Waiting on Mason's decision before building.")), "SKIP");
assert.equal(lane(withBody("Mason must decide whether customers pay this fee.")), "SKIP");
assert.equal(lane(withBody("Waiting for the pilot rollout before making this change.")), "SKIP");
assert.equal(lane(entry("**Severity:** LOW. **Area:** Field job / chemical billing. **Status:** OPEN.")), "SKIP");
assert.equal(lane(withBody("A plain map bug.")), "WORK");
// The merge gate's lane words count too (Taha's review of #2825, MED 2), and below-cost is his (MED 1).
assert.equal(lane(entry("**Severity:** LOW. **Area:** payments. **Status:** OPEN.")), "SKIP");
assert.equal(lane(entry("**Severity:** LOW. **Area:** Month-End close. **Status:** OPEN.")), "SKIP");
assert.equal(lane(entry("**Severity:** LOW. **Area:** customer statements. **Status:** OPEN.")), "SKIP");
assert.equal(lane(entry("**Severity:** MED. **Area:** invoices / below-cost approval. **Status:** OPEN.")), "SKIP");
assert.equal(lane(withBody("Blend draft: the shared below-cost list misses the grower split.")), "SKIP");
assert.equal(lane(entry("**Severity:** MED. **Area:** Field Setup. **Status:** PARTIAL.", "Mason decision")), "SKIP");
assert.equal(lane(entry("**Severity:** MED. **Area:** Vehicles. **Status:** OPEN.", "Claude, at the rollout handoff from Mason")), "SKIP");
assert.equal(lane(open, [2900]), "SKIP");
// Parked items skip with their own reason, not the generic "qualified" one.
assert.deepEqual(classify(entry("**Severity:** HIGH. **Area:** Maps. **Status:** OPEN, MUST FIX (parked; build starts after 2026-12-15)."), [], "2026-12-01"),
  { lane: "SKIP", reason: "parked until 2026-12-15; leave it until it is un-parked" });
assert.deepEqual(classify(entry("**Severity:** LOW. **Area:** Maps. **Status:** PARKED until 2027-01-05."), [], "2026-12-01"),
  { lane: "SKIP", reason: "parked until 2027-01-05; leave it until it is un-parked" });
assert.deepEqual(classify(entry("**Severity:** LOW. **Area:** Maps. **Status:** OPEN (parked).")),
  { lane: "SKIP", reason: "parked; leave it until it is un-parked" });
// Sol review: an un-park is not a park, a past date ends the park, and a date outside the park clause is not its date.
assert.equal(lane(entry("**Severity:** LOW. **Area:** Maps. **Status:** OPEN (no longer parked).")), "WORK");
assert.equal(lane(entry("**Severity:** LOW. **Area:** Maps. **Status:** OPEN (un-parked).")), "WORK");
const dated = entry("**Severity:** HIGH. **Area:** Maps. **Status:** OPEN, MUST FIX (parked; build starts after 2026-12-15).");
assert.match(classify(dated, [], "2026-12-15").reason, /^parked until 2026-12-15/);
assert.match(classify(dated, [], "2026-12-16").reason, /^status is qualified/);
assert.equal(classify(entry("**Severity:** LOW. **Area:** Maps. **Status:** OPEN (follow up after 2026-12-15; parked pending Mason).")).reason,
  "parked; leave it until it is un-parked");

// Mason's own field billing stays workable even though it says "invoice".
assert.equal(lane(entry("**Severity:** LOW. **Area:** field application job invoices. **Status:** OPEN.", "Mason (field billing work)")), "WORK");

// In-flight: a PR that deletes the file or names the slug.
assert.deepEqual(inFlight(open, [{ number: 1, title: "", body: "", files: [{ path: open.file }] },
  { number: 2, title: "fix", body: "closes 2026-12-01-x", files: [] }, { number: 3, title: "", body: "", files: [] }]), [1, 2]);

// Order: WORK first, then HIGH before MED before LOW.
const low = { ...open, slug: "a", severity: "LOW" };
const high = { ...open, slug: "b", severity: "HIGH" };
const skipped = { ...open, slug: "c", severity: "HIGH", status: "ACCEPTED" };
assert.deepEqual(buildQueue([low, skipped, high], []).map((q) => q.slug), ["b", "a", "c"]);

console.log("known-issues-queue: all checks passed");
