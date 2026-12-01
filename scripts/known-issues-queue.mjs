#!/usr/bin/env node
// Usage: npm run known-issues-queue [-- --json] [--offline]
// Read-only work queue for the known-issues orchestrator (docs/loops/known-issues-orchestrator.md).
// Sorts every docs/manual/known-issues.d/ entry into WORK (a worker agent may fix it) or a
// named skip, so the lane rules are decided by code, not remembered. It never edits, pushes
// or merges. Items in the curated docs/manual/KNOWN_ISSUES.md are out of scope here.
import { readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = "docs/manual/known-issues.d";
const SEVERITY_RANK = { HIGH: 0, MED: 1, LOW: 2 };

// Taha owns quotes, bookings, purchasing holds and chemical invoices/billing to 2026-12-15
// (AGENTS.md, Taha's lanes). Field/job/blend billing is Mason's and stays workable.
// Quotes, bookings and the like are Taha's even when the entry also mentions a field.
const TAHA_ONLY = /\b(quote|booking|purchas|prepay|chemical invoice|returned check|bounced check|order edit|commission)/i;
const BILLING = /\b(invoice|billing)/i;
const MASON_FIELD_WORK = /\b(field|job|blend|application|applicator|spray)/i;

function field(text, label) {
  // One line only, up to the next bold label: some entries run straight into their body text.
  const m = text.match(new RegExp(`\\*\\*${label}:?\\*\\*:?[ \\t]*([^\\n]*)`, "i"));
  return m ? m[1].split("**")[0].trim().replace(/\.$/, "") : "";
}

export function parseEntry(name, text) {
  const title = (text.match(/^##\s+(?:\d{4}-\d{2}-\d{2}\s+[—-]\s+)?(.+)$/m) || [, name])[1].trim();
  const severityText = field(text, "Severity");
  const severity = (severityText.match(/\b(HIGH|MED|LOW)\b/i) || [, "LOW"])[1].toUpperCase();
  // An unrecognised or missing status is kept as-is so classify() skips it instead of guessing OPEN.
  const statusText = field(text, "Status");
  const status = (statusText.match(/\b(OPEN|PARTIAL|UNVERIFIED|ACCEPTED|FIXED)\b/i) || [, statusText || "MISSING"])[1].toUpperCase();
  return { file: `${DIR}/${name}`, slug: name.replace(/\.md$/, ""), title, severity, status,
    area: field(text, "Area"), owner: field(text, "Owner") };
}

// Returns { lane: "WORK" | "SKIP", reason } for one parsed entry.
export function classify(entry, inFlightPrs = []) {
  const { status, owner, area, title } = entry;
  if (status === "FIXED") return { lane: "SKIP", reason: "already fixed; its file should be deleted by the fixing PR" };
  if (status === "ACCEPTED") return { lane: "SKIP", reason: "accepted as-is" };
  if (!["OPEN", "PARTIAL", "UNVERIFIED"].includes(status)) return { lane: "SKIP", reason: `status not recognised (${status}); fix the entry` };
  if (/^taha\b/i.test(owner)) return { lane: "SKIP", reason: "Taha owns it" };
  const topic = `${title} ${area}`;
  if (TAHA_ONLY.test(topic) || (BILLING.test(topic) && !MASON_FIELD_WORK.test(topic))) return { lane: "SKIP", reason: "Taha's lane (quotes/bookings/billing) until 2026-12-15" };
  if (/decision|accepted|will fix|handoff from mason|^mason$/i.test(owner)) return { lane: "SKIP", reason: `waits on Mason (owner: ${owner})` };
  if (/roll ?out|goes live|production hold|release hold|pilot owner/i.test(`${topic} ${owner}`)) return { lane: "SKIP", reason: "release, rollout or pilot step, not a code fix" };
  if (status === "UNVERIFIED") return { lane: "SKIP", reason: "a live check to watch, not a code fix" };
  if (inFlightPrs.length) return { lane: "SKIP", reason: `already in PR ${inFlightPrs.map((n) => `#${n}`).join(", ")}` };
  return { lane: "WORK", reason: "" };
}

export function inFlight(entry, prs) {
  return prs.filter((pr) => (pr.files || []).some((f) => f.path === entry.file)
    || `${pr.title}\n${pr.body}`.includes(entry.slug)).map((pr) => pr.number);
}

const PR_LIMIT = 1000;
function openPrs() {
  const r = spawnSync("gh", ["pr", "list", "--state", "open", "--limit", String(PR_LIMIT), "--json", "number,title,body,files"], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`gh pr list failed (rerun with --offline to skip the in-flight check): ${r.stderr}`);
  const prs = JSON.parse(r.stdout);
  // A full page may hide more open PRs, so the in-flight check would be incomplete: refuse.
  if (prs.length >= PR_LIMIT) throw new Error(`${prs.length} open PRs hit the ${PR_LIMIT} limit; in-flight check incomplete`);
  return prs;
}

export function buildQueue(entries, prs) {
  return entries.map((e) => ({ ...e, ...classify(e, inFlight(e, prs)) }))
    .sort((a, b) => (a.lane === b.lane ? 0 : a.lane === "WORK" ? -1 : 1)
      || SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.slug.localeCompare(b.slug));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const entries = readdirSync(DIR).filter((n) => n.endsWith(".md") && n !== "README.md")
    .map((n) => parseEntry(n, readFileSync(join(DIR, n), "utf8")));
  const queue = buildQueue(entries, args.includes("--offline") ? [] : openPrs());
  if (args.includes("--json")) {
    console.log(JSON.stringify(queue, null, 2));
  } else {
    const work = queue.filter((q) => q.lane === "WORK");
    console.log(`WORK (${work.length}), highest severity first:`);
    for (const q of work) console.log(`  [${q.severity}] ${q.slug} — ${q.title}`);
    console.log(`\nSKIPPED (${queue.length - work.length}):`);
    for (const q of queue.filter((x) => x.lane === "SKIP")) console.log(`  ${q.slug} — ${q.reason}`);
    if (args.includes("--offline")) console.log("\n(--offline: open PRs were not checked, so in-flight items may show as WORK)");
  }
}
