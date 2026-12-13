// Final Opus review record (ship.md › Final Opus review; Mason, 2026-12-13 pilot). WARNING ONLY, read BEFORE
// a staging merge by `npm run pr-readiness` and by both merge gates' allow-point notices (pr-merge-guard.mjs
// for Claude, production-action-guard.mjs for Codex), from data those already fetched: no extra GitHub call.
// It reads the PR's `## Proof` section and cross-checks it against the PR's files, commits and this computer's
// review receipts. It cannot prove a review ran or who wrote the code, never changes a gate's decision, and
// its silence is not permission. Its warnings never repeat the PR's own text.

// ship.md Step 6 "docs only" (every file `*.md` or under `docs/`), minus agent guidance and tooling.
const AGENT_SURFACE_RE = /(?:^|\/)(?:\.claude|\.codex|\.agents|\.github|\.husky)\/|(?:^|\/)(?:AGENTS|CLAUDE|SKILL)\.md$/i;
export function isPureDocsPath(file) {
  const f = String(file || "").replace(/\\/g, "/");
  return Boolean(f) && (/\.md$/i.test(f) || f.startsWith("docs/")) && !AGENT_SURFACE_RE.test(f);
}

const CODEX_RE = /\b(?:codex|terra|luna|sol|astra|gpt[-\w.]*)\b/i;
const CLAUDE_RE = /\b(?:claude|opus|sonnet|haiku)\b/i;
// The one record shape ship.md gives; every field is required and exact.
export const REQUIRED_FIELDS = Object.freeze({
  model: "claude-opus-5-5",
  effort: "high",
  scope: "whole PR diff vs origin/staging",
  unresolved: "none",
});
const VERDICTS = new Set(["CLEAN", "SETTLED"]);

/** The `## Proof` section's text, or null when the description has none. */
export function proofSection(body) {
  const m = /^##[ \t]+Proof[ \t]*\r?$([\s\S]*?)(?=^##[ \t]|(?![\s\S]))/im.exec(String(body || ""));
  return m ? m[1] : null;
}

const labelled = (text, label) => [...String(text || "").matchAll(new RegExp(`^[ \\t>*-]*${label}:[ \\t]*(.*?)[ \\t]*\\r?$`, "gim"))].map((m) => m[1]);

/** Parses `Final Opus review: head: <sha> | model: … | …` into fields; null when a field repeats or a part has no key. */
export function parseRecord(line) {
  const fields = {};
  for (const part of String(line).split("|")) {
    const m = /^\s*([a-z]+)\s*:\s*(.*?)\s*$/i.exec(part);
    if (!m) return null;
    const key = m[1].toLowerCase();
    if (key in fields) return null;
    fields[key] = m[2];
  }
  return fields;
}

// What is wrong with a parsed record, as fixed phrases (never the PR's own words).
function recordProblems(fields, head) {
  const problems = [];
  if (!/^[0-9a-f]{40}$/i.test(fields.head ?? "")) problems.push("its `head` is not a full 40-character commit");
  else if (fields.head.toLowerCase() !== head) problems.push("its `head` is not the PR's current head, so commits after the reviewed one were not reviewed; a code change needs a fresh review, and if every later commit is docs-only, keep the reviewed commit in `head` and say why in Proof (never record the newer head as reviewed)");
  for (const [key, want] of Object.entries(REQUIRED_FIELDS)) {
    if (String(fields[key] ?? "").toLowerCase() !== want.toLowerCase()) problems.push(`its \`${key}\` is not \`${want}\``);
  }
  if (!VERDICTS.has(fields.verdict ?? "")) problems.push("its `verdict` is not `CLEAN` or `SETTLED`");
  const findings = String(fields.findings ?? "").trim();
  if (!findings) problems.push("it has no `findings` field");
  else if (fields.verdict === "SETTLED" && /^(?:none|0|n\/a)$/i.test(findings)) problems.push("it says SETTLED but lists no settled findings");
  return problems;
}

/**
 * Pure verdict. `files`: the PR's changed files (strings, or entries with filename and previous_filename),
 * null when unread. `commits`: as `gh pr view --json commits` gives them, when the caller has them.
 * `cleanReceipt(sha)`: true/false for this computer's Opus clean receipt, or omitted. Returns
 * { status, problems }, status "docs-only", "claude-only", "recorded" or "warn".
 */
export function finalOpusReviewProblems({ body, headSha, headRefName, files, commits, cleanReceipt }) {
  // A rename counts by both names, so moving code into docs/ is not "docs only".
  const paths = Array.isArray(files) ? files.flatMap((f) => (typeof f === "string" ? [f] : [f?.filename, ...(f?.previous_filename ? [f.previous_filename] : [])])) : null;
  if (!paths?.length || paths.some((f) => !f)) {
    return { status: "warn", problems: ["the PR's file list was not read, so whether it needs the final Opus review is unknown"] };
  }
  if (paths.every(isPureDocsPath)) return { status: "docs-only", problems: [] };
  const proof = proofSection(body);
  if (proof === null) return { status: "warn", problems: ["the PR description has no `## Proof` section"] };
  const builders = labelled(proof, "Builder");
  if (builders.length !== 1) return { status: "warn", problems: [builders.length ? "`## Proof` has more than one `Builder:` line" : "`## Proof` has no `Builder:` line, so whether a Codex model wrote code is unknown"] };
  const codex = CODEX_RE.test(builders[0]);
  if (!codex && !CLAUDE_RE.test(builders[0])) return { status: "warn", problems: ["the `Builder:` line names neither Claude nor a Codex model"] };
  if (!codex) {
    // A branch name or commit text is a hint, never proof either way.
    const hints = [];
    if (/^codex\//i.test(String(headRefName || ""))) hints.push("the branch name starts with codex/");
    if ((Array.isArray(commits) ? commits : []).some((c) => CODEX_RE.test(`${c?.messageHeadline ?? ""}\n${c?.messageBody ?? ""}`))) hints.push("a commit message mentions a Codex model");
    return hints.length
      ? { status: "warn", problems: [`\`Builder:\` says Claude only, but ${hints.join(" and ")}: verify who actually wrote the code and record that evidence in Proof (never relabel the builder or invent a review; mixed or unknown authorship needs the final Opus review)`] }
      : { status: "claude-only", problems: [] };
  }
  const records = labelled(proof, "Final Opus review");
  if (records.length !== 1) {
    return { status: "warn", problems: [records.length ? "`## Proof` has more than one `Final Opus review:` line" : "a Codex model wrote code but `## Proof` has no `Final Opus review:` line"] };
  }
  const fields = parseRecord(records[0]);
  if (!fields) return { status: "warn", problems: ["the `Final Opus review:` line is not in the `field: value | …` shape ship.md gives (or repeats a field)"] };
  const head = String(headSha || "").toLowerCase();
  const problems = recordProblems(fields, head).map((p) => `the \`Final Opus review:\` line: ${p}`);
  if (!problems.length && fields.verdict === "CLEAN" && typeof cleanReceipt === "function" && cleanReceipt(head) !== true) {
    // The script leaves a receipt only on CLEAN; one from another clone is not seen here.
    problems.push("no clean Opus receipt for the head in this checkout's git folder, so CLEAN could not be corroborated here (a receipt would not prove it either)");
  }
  return problems.length ? { status: "warn", problems } : { status: "recorded", problems: [] };
}

/** The same verdict, never throwing: an unexpected error becomes a warning. */
export function finalOpusReviewCheck(input) {
  try { return finalOpusReviewProblems(input); } catch {
    return { status: "warn", problems: ["the record could not be checked"] };
  }
}

export function finalOpusWarning(label, number, problems) {
  if (!problems?.length) return "";
  const pr = Number.isInteger(Number(number)) ? `#${Number(number)}` : "this PR";
  return `${label}: FINAL OPUS REVIEW WARNING for ${pr} (ship.md › Final Opus review; warning only, nothing was refused for it): `
    + `${problems.join("; ")}. The PR description is self-reported, so this cannot prove a review ran, and no warning is not permission to land.\n`;
}
