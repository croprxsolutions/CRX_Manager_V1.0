#!/usr/bin/env node
// Usage: npm run known-issues-queue [-- --json] [--offline]
// Read-only work queue for the known-issues orchestrator (docs/loops/known-issues-orchestrator.md).
// Sorts every docs/manual/known-issues.d/ entry on origin/staging into WORK (a worker agent may
// fix it) or a named skip, so the lane rules are decided by code, not remembered. When unsure it
// skips: a wrong skip costs a look, a wrong WORK costs a PR in someone else's lane. It never
// edits, pushes or merges. Items in the curated docs/manual/KNOWN_ISSUES.md are out of scope.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isTahaLanePath } from "../.claude/hooks/taha-lane-lib.mjs";

const DIR = "docs/manual/known-issues.d";
const REF = "origin/staging";
const SEVERITY_RANK = { HIGH: 0, MED: 1, LOW: 2 };

// Taha owns quotes, bookings, purchasing holds and chemical invoices/billing to 2026-12-15
// (AGENTS.md, Taha's lanes). Field/job/blend billing is Mason's and stays workable.
// The title and Area go through the merge gate's own lane words (payments, statements, credits,
// month-end, AR, tax, discount, write-off…, with its field-billing exemption), so the two cannot drift.
// These words anywhere in the entry put it in Taha's lane, even beside a field word; below-cost
// sign-off is shared with chemical sales and is his too (#2804; Taha's review of #2825, MED 1).
const TAHA_ONLY = /\b(quote|booking|purchas|prepay|chemical (?:invoice|billing)|returned check|bounced check|order edit|commission|below[- ]cost)/i;
const WAITS_ON_MASON = /\bmason('s)? (decision|call|to decide|will fix)|\b(waits?|waiting|awaits?|awaiting) (on |for )?(a |an )?(mason|owner|decision)|needs mason|owner decision|decision (is )?pending|mason (must|has to|needs to|should) (decide|choose|confirm)/i;
const NOT_CODE = /roll ?out|goes live|production hold|release hold|pilot owner/i;

function field(text, label) {
  // One line only, up to the next bold label: some entries run straight into their body text.
  const m = text.match(new RegExp(`\\*\\*${label}:?\\*\\*:?[ \\t]*([^\\n]*)`, "i"));
  return m ? m[1].split("**")[0].trim().replace(/\.$/, "") : "";
}

export function parseEntry(name, text) {
  const title = (text.match(/^##\s+(?:\d{4}-\d{2}-\d{2}\s+[—-]\s+)?(.+)$/m) || [, name])[1].trim();
  // Unknown severity sorts as HIGH so it is looked at first, never buried.
  const sev = (field(text, "Severity").match(/^\W*(HIGH|MED(?:IUM)?|LOW)\b/i) || [, "HIGH"])[1].toUpperCase();
  // Status is its FIRST word; anything else is kept so classify() skips it instead of guessing.
  const statusText = field(text, "Status");
  const status = (statusText.match(/^\W*(OPEN|PARTIAL|UNVERIFIED|ACCEPTED|FIXED)\b/i) || [, statusText || "MISSING"])[1].toUpperCase();
  return { file: `${DIR}/${name}`, slug: name.replace(/\.md$/, ""), title, severity: sev.startsWith("MED") ? "MED" : sev,
    status, statusText, area: field(text, "Area"), owner: field(text, "Owner"), text };
}

// Returns { lane: "WORK" | "SKIP", reason } for one parsed entry.
export function classify(entry, inFlightPrs = [], today = new Date().toISOString().slice(0, 10)) {
  const { status, statusText = "", owner, area, title, text = "" } = entry;
  if (status === "FIXED") return { lane: "SKIP", reason: "already fixed; its file should be deleted by the fixing PR" };
  if (status === "ACCEPTED") return { lane: "SKIP", reason: "accepted as-is" };
  // "un-parked" / "no longer parked" is not a park. A dated park ends on its date; after that the
  // other rules decide (its "after <date>" wording still skips it as qualified, for a look by hand).
  if (/(?<!\bun-?|no longer )\bparked\b/i.test(statusText)) {
    const until = statusText.match(/\bparked\b[^()]*?\b(?:until|after)\s+(\d{4}-\d{2}-\d{2})/i)?.[1];
    if (!until || until >= today) return { lane: "SKIP", reason: `parked${until ? ` until ${until}` : ""}; leave it until it is un-parked` };
  }
  if (!["OPEN", "PARTIAL", "UNVERIFIED"].includes(status)) return { lane: "SKIP", reason: `status not recognised (${status}); fix the entry` };
  if (/\btaha\b(?! review)/i.test(owner)) return { lane: "SKIP", reason: "Taha owns it" };
  const topic = `${title} ${area}`;
  // A fake src/ path lets the gate judge the words alone (its path prefixes cannot match free text).
  if (TAHA_ONLY.test(`${topic}\n${text}`) || isTahaLanePath(`src/${topic}`)) return { lane: "SKIP", reason: "Taha's lane until 2026-12-15" };
  if (/decision|accepted|will fix|handoff from mason|^mason$/i.test(owner) || WAITS_ON_MASON.test(`${statusText}\n${text}`)) return { lane: "SKIP", reason: `waits on a Mason decision (owner: ${owner || "none"})` };
  if (NOT_CODE.test(`${topic} ${owner} ${statusText}\n${text}`)) return { lane: "SKIP", reason: "release, rollout or pilot step, not a code fix" };
  if (/\b(blocked|pending|waiting|depends on|after)\b/i.test(statusText)) return { lane: "SKIP", reason: `status is qualified (${statusText}); check it by hand` };
  if (status === "UNVERIFIED") return { lane: "SKIP", reason: "a live check to watch, not a code fix" };
  if (inFlightPrs.length) return { lane: "SKIP", reason: `already in PR ${inFlightPrs.map((n) => `#${n}`).join(", ")}` };
  return { lane: "WORK", reason: "" };
}

export function inFlight(entry, prs) {
  return prs.filter((pr) => (pr.files || []).some((f) => f.path === entry.file)
    || `${pr.title}\n${pr.body}`.includes(entry.slug)).map((pr) => pr.number);
}

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout;
}

const PR_LIMIT = 1000;
function openPrs() {
  const prs = JSON.parse(run("gh", ["pr", "list", "--state", "open", "--limit", String(PR_LIMIT), "--json", "number,title,body,files"]));
  // A full page may hide more open PRs, so the in-flight check would be incomplete: refuse.
  if (prs.length >= PR_LIMIT) throw new Error(`${prs.length} open PRs hit the ${PR_LIMIT} limit; in-flight check incomplete`);
  return prs;
}

// Read the entries from freshly fetched origin/staging, not the checkout: a PR that merged
// and deleted an entry must not have it reappear as WORK from a stale working tree.
function stagingEntries() {
  run("git", ["fetch", "-q", "origin", "staging"]);
  return run("git", ["ls-tree", "--name-only", `${REF}:${DIR}`]).split("\n")
    .filter((n) => n.endsWith(".md") && n !== "README.md")
    .map((n) => parseEntry(n, run("git", ["show", `${REF}:${DIR}/${n}`])));
}

export function buildQueue(entries, prs) {
  return entries.map((e) => ({ ...e, ...classify(e, inFlight(e, prs)) }))
    .sort((a, b) => (a.lane === b.lane ? 0 : a.lane === "WORK" ? -1 : 1)
      || SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.slug.localeCompare(b.slug));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const queue = buildQueue(stagingEntries(), args.includes("--offline") ? [] : openPrs());
  if (args.includes("--json")) {
    console.log(JSON.stringify(queue.map(({ text, ...q }) => q), null, 2));
  } else {
    const work = queue.filter((q) => q.lane === "WORK");
    console.log(`Read from ${REF}. WORK (${work.length}), highest severity first:`);
    for (const q of work) console.log(`  [${q.severity}] ${q.slug} — ${q.title}\n        Area: ${q.area || "(none)"}`);
    console.log(`\nSKIPPED (${queue.length - work.length}):`);
    for (const q of queue.filter((x) => x.lane === "SKIP")) console.log(`  ${q.slug} — ${q.reason}`);
    if (args.includes("--offline")) console.log("\n(--offline: open PRs were not checked, so in-flight items may show as WORK)");
  }
}
