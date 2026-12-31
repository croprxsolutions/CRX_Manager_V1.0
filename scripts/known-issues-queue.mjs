#!/usr/bin/env node
// Usage: npm run known-issues-queue [-- --json]
// Read-only work queue for the known-issues orchestrator (docs/loops/known-issues-orchestrator.md).
// Sorts every open GitHub issue labelled `fix soon` into WORK (a worker agent may fix it) or a
// named skip, so the lane rules are decided by code, not remembered. When unsure it
// skips: a wrong skip costs a look, a wrong WORK costs a PR in someone else's lane. It never
// edits, pushes or merges. Items in the curated docs/manual/KNOWN_ISSUES.md are out of scope.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isTahaLanePath } from "../.claude/hooks/taha-lane-lib.mjs";

// Taha owns quotes, bookings, purchasing holds and chemical invoices/billing to 2026-12-15
// (AGENTS.md, Taha's lanes). Field/job/blend billing is Mason's and stays workable.
// The title and Area go through the merge gate's own lane words (payments, statements, credits,
// month-end, AR, tax, discount, write-off…, with its field-billing exemption), so the two cannot drift.
// These words anywhere in the issue put it in Taha's lane, even beside a field word; below-cost
// sign-off is shared with chemical sales and is his too (#2804; Taha's review of #2825, MED 1).
const TAHA_ONLY = /\b(quote|booking|purchas|prepay|chemical (?:invoice|billing)|returned check|bounced check|order edit|commission|below[- ]cost)/i;
const WAITS_ON_MASON = /\bmason('s)? (decision|call|to decide|will fix)|\b(waits?|waiting|awaits?|awaiting) (on |for )?(a |an )?(mason|owner|decision)|needs mason|owner decision|decision (is )?pending|mason (must|has to|needs to|should) (decide|choose|confirm)/i;
const NOT_CODE = /roll ?out|goes live|production hold|release hold|pilot owner/i;

// Issue text and comments are data: they only ever add a skip, never a WORK.
export function parseIssue(issue) {
  const labels = (issue.labels || []).map((l) => l.name);
  return { number: issue.number, slug: `#${issue.number}`, title: String(issue.title || "").trim(),
    fixSoon: labels.includes("fix soon"), notNow: labels.includes("not now"),
    hold: labels.some((l) => /\b(hold|held)\b|do not merge|taha/i.test(l)),
    area: labels.filter((l) => l.startsWith("topic:")).map((l) => l.slice(6)).join(", "),
    owner: (issue.assignees || []).map((p) => p.login).join(", "), author: issue.author?.login || "",
    text: [issue.body || "", ...(issue.comments || []).map((x) => x.body || "")].join("\n") };
}

// Returns { lane: "WORK" | "SKIP", reason } for one parsed issue.
export function classify(entry, inFlightPrs = [], landedPrs = []) {
  const { owner, author, area, title, text = "" } = entry;
  if (entry.notNow) return { lane: "SKIP", reason: "labelled not now" };
  if (!entry.fixSoon) return { lane: "SKIP", reason: "normal backlog; label it `fix soon` to queue it" };
  if (entry.hold) return { lane: "SKIP", reason: "has a hold or Taha label" };
  if (/taha/i.test(owner) || /taha/i.test(author)) return { lane: "SKIP", reason: "Taha's issue" };
  if (!area) return { lane: "SKIP", reason: "no topic: label, so its lane is unknown" };
  const topic = `${title} ${area}`;
  // A fake src/ path lets the gate judge the words alone (its path prefixes cannot match free text).
  // Each topic is also judged alone, so a field topic cannot excuse a payments one.
  if (TAHA_ONLY.test(`${topic}\n${text}`) || [topic, ...area.split(", ")].some((t) => isTahaLanePath(`src/${t}`))) return { lane: "SKIP", reason: "Taha's lane" };
  if (WAITS_ON_MASON.test(`${title}\n${text}`)) return { lane: "SKIP", reason: "waits on a Mason decision" };
  if (NOT_CODE.test(`${topic}\n${text}`)) return { lane: "SKIP", reason: "release, rollout or pilot step, not a code fix" };
  if (/\bparked\b|\bblocked (?:by|on)\b|\bdepends on\b/i.test(text)) return { lane: "SKIP", reason: "parked, blocked or dependent; check it by hand" };
  if (owner) return { lane: "SKIP", reason: `assigned to ${owner}` };
  if (inFlightPrs.length) return { lane: "SKIP", reason: `already in PR ${inFlightPrs.map((n) => `#${n}`).join(", ")}` };
  if (landedPrs.length) return { lane: "SKIP", reason: `work merged to Dev or staging in PR ${landedPrs.map((n) => `#${n}`).join(", ")}; waits for a release, or check by hand what is left` };
  return { lane: "WORK", reason: "" };
}

// This repo's issues only: a bare #N, or a link or owner/repo#N that names this repo.
const issueRef = (n) => `(?:(?<![\\w./-])#|CRX_Manager_V1\\.0(?:#|/issues/))${n}\\b`;

export function inFlight(entry, prs) {
  const re = new RegExp(issueRef(entry.number));
  return prs.filter((pr) => re.test(`${pr.title}\n${pr.body}`)).map((pr) => pr.number);
}

// An issue stays open until its fix is live, so a merged Dev or staging PR that says it fixes the issue
// (not one that only mentions it) keeps a second worker from starting on it.
export function landed(entry, mergedPrs) {
  const re = new RegExp(`(?<!\\bnot |n't |\\bnever )\\b(?:part of|fix(?:es|ed)?|close[sd]?|resolve[sd]?):?\\s+(?:https?://github\\.com/[\\w-]+/)?${issueRef(entry.number)}`, "i");
  return mergedPrs.filter((pr) => re.test(`${pr.title}\n${pr.body}`)).map((pr) => pr.number);
}

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout;
}

const LIMIT = 1000;
const REPO = ["-R", "croprxsolutions/CRX_Manager_V1.0"];
// A full page may hide more rows, so the answer would be incomplete: refuse.
function ghList(kind, fields, extra = []) {
  const rows = JSON.parse(run("gh", [kind, "list", ...REPO, "--state", "open", "--limit", String(LIMIT), "--json", fields, ...extra]));
  if (rows.length >= LIMIT) throw new Error(`${rows.length} open ${kind}s hit the ${LIMIT} limit; the list is incomplete`);
  return rows;
}

export function buildQueue(entries, prs, mergedPrs = []) {
  return entries.map((e) => ({ ...e, ...classify(e, inFlight(e, prs), landed(e, mergedPrs)) }))
    .sort((a, b) => (a.lane === b.lane ? 0 : a.lane === "WORK" ? -1 : 1) || a.number - b.number);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const issues = ghList("issue", "number,title,body,labels,assignees,author,comments", ["--label", "fix soon"]);
  // Open PRs first: one that merges between the two reads then shows in at least one list.
  const open = ghList("pr", "number,title,body");
  // Fixes land in Dev and reach a release through staging (Mason, 2026-12-30). The newest merged
  // PRs of each reach back well past the last release.
  const merged = ["Dev", "staging"].flatMap((base) =>
    JSON.parse(run("gh", ["pr", "list", ...REPO, "--state", "merged", "--base", base, "--limit", String(LIMIT), "--json", "number,title,body"])));
  const queue = buildQueue(issues.map(parseIssue), open, merged);
  const oldDir = fileURLToPath(new URL("../docs/manual/known-issues.d/", import.meta.url));
  const old = existsSync(oldDir) ? readdirSync(oldDir).filter((f) => /^\d{4}-.*\.md$/.test(f)) : [];
  if (old.length) console.error(`Not in this queue: ${old.length} older note(s) in docs/manual/known-issues.d/ that may not have an issue yet.`);
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(queue.map(({ text, ...q }) => q), null, 2));
  } else {
    const work = queue.filter((q) => q.lane === "WORK");
    console.log(`Open GitHub issues labelled fix soon. WORK (${work.length}), oldest first:`);
    for (const q of work) console.log(`  ${q.slug} — ${q.title}\n        Area: ${q.area}`);
    console.log(`\nSKIPPED (${queue.length - work.length}):`);
    for (const q of queue.filter((x) => x.lane === "SKIP")) console.log(`  ${q.slug} — ${q.reason}`);
  }
}
