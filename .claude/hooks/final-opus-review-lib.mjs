// Final Opus review record (ship.md › Final Opus review; Mason, 2026-12-13 pilot). WARNING ONLY, read BEFORE
// a staging merge by `npm run pr-readiness` and by both merge gates' allow-point notices (pr-merge-guard.mjs
// for Claude, production-action-guard.mjs for Codex). The gates pass only what they already hold in memory
// (description, head, branch, author, file list): no Git call, no extra GitHub call. Readiness adds two hints the
// gates do not read: commit messages, and this computer's Opus clean receipt (written by any clean Opus 5.5 run on
// that commit, whatever its scope or effort, so it can only fail to corroborate, never prove). It cannot prove a
// review ran or who wrote the code, never changes a gate's decision, and its silence is not permission. Its
// warnings never repeat the PR's own text.
import { TAHA_LOGIN } from "./taha-lane-lib.mjs";

// As taha-lane-lib.mjs: a file list this long may have been cut short.
const MAX_FILES = 250;

// ship.md Step 6 "docs only" (every file `*.md` or under `docs/`), minus agent guidance and tooling.
const AGENT_SURFACE_RE = /(?:^|\/)(?:\.claude|\.codex|\.agents|\.github|\.husky)\/|(?:^|\/)(?:AGENTS|CLAUDE|SKILL)\.md$/i;
export function isPureDocsPath(file) {
  const f = String(file || "").replace(/\\/g, "/");
  return Boolean(f) && (/\.md$/i.test(f) || f.startsWith("docs/")) && !AGENT_SURFACE_RE.test(f);
}

const CODEX_RE = /\b(?:codex|terra|luna|sol|astra|gpt[-\w.]*)\b/i;
// The only builder lines ship.md allows; anything else is unknown authorship, which needs the review.
const CLAUDE_ONLY = "claude only";
const BUILDER_RE = /^(?:claude only|(?:claude \+ )?codex (?:terra|luna|sol|astra|gpt))$/i;
// The one record shape ship.md gives; every field is required and these are exact.
export const REQUIRED_FIELDS = Object.freeze({
  model: "claude-opus-5-5",
  effort: "high",
  scope: "whole PR diff vs origin/staging",
  unresolved: "none",
});
const KEYS = ["head", "model", "effort", "scope", "verdict", "findings", "unresolved"];
const NONE_RE = /^(?:none|no findings?|0|n\/a|nil|-)$/i;
const OPEN_RE = /\b(?:pending|open|unresolved|not settled|todo|tbd|unknown|blocked)\b/i;
const SETTLED_RE = /\b(?:fixed|refuted|follow-?up|deferred|documented)\b|#\d+/i;
const FALLBACK_PREFIX = "trusted frozen-diff fallback:";

// Fenced blocks are examples, never the record.
const unfenced = (body) => String(body || "").replace(/^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?^[ \t]*\1[^\n]*$/gm, "");
const labelled = (text, label) => [...String(text || "").matchAll(new RegExp(`^[ \\t>*-]*${label}:[ \\t]*(.*?)[ \\t]*\\r?$`, "gim"))].map((m) => m[1]);

/** The `## Proof` sections outside fenced blocks. */
export function proofSections(body) {
  return [...unfenced(body).matchAll(/^##[ \t]+Proof[ \t]*\r?$([\s\S]*?)(?=^##[ \t]|(?![\s\S]))/gim)].map((m) => m[1]);
}

/** Parses `head: <sha> | model: … | …` into fields (a `|` inside a value is kept); null when a key repeats or is missing its value shape. */
export function parseRecord(line) {
  const fields = {};
  for (const part of String(line).split(new RegExp(`\\s*\\|\\s*(?=(?:${KEYS.join("|")})\\s*:)`, "i"))) {
    const m = /^\s*([a-z]+)\s*:\s*(.*?)\s*$/i.exec(part);
    if (!m) return null;
    const key = m[1].toLowerCase();
    if (!KEYS.includes(key) || key in fields) return null;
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
  const findings = String(fields.findings ?? "").trim();
  if (fields.verdict === "CLEAN") {
    if (!NONE_RE.test(findings)) problems.push("it says CLEAN but `findings` is not `none`");
  } else if (fields.verdict === "SETTLED") {
    const fallback = findings.toLowerCase().startsWith(FALLBACK_PREFIX);
    if (!fallback && (NONE_RE.test(findings) || !SETTLED_RE.test(findings))) problems.push("it says SETTLED but `findings` does not say how each finding was settled (fixed, refuted, follow-up)");
  } else problems.push("its `verdict` is not `CLEAN` or `SETTLED`");
  if (!findings) problems.push("it has no `findings` field");
  else if (OPEN_RE.test(findings)) problems.push("its `findings` still names something open");
  return problems;
}

/**
 * Pure verdict. `files`: the PR's changed files (strings, or entries with filename and previous_filename),
 * null when unread. `author`: the PR author's login. `commits` and `cleanReceipt(sha)` are readiness-only hints.
 * Returns { status, problems }, status "taha", "docs-only", "claude-only", "recorded" or "warn".
 */
export function finalOpusReviewProblems({ body, headSha, headRefName, author, files, commits, cleanReceipt }) {
  if (String(author || "").trim().toLowerCase() === TAHA_LOGIN) return { status: "taha", problems: [] };
  // A rename counts by both names, so moving code into docs/ is not "docs only".
  const paths = Array.isArray(files) ? files.flatMap((f) => (typeof f === "string" ? [f] : [f?.filename, ...(f?.previous_filename ? [f.previous_filename] : [])])) : null;
  if (!paths?.length || paths.some((f) => !f) || files.length >= MAX_FILES) {
    return { status: "warn", problems: ["the PR's file list was not read in full, so whether it needs the final Opus review is unknown"] };
  }
  if (paths.every(isPureDocsPath)) return { status: "docs-only", problems: [] };
  const proofs = proofSections(body);
  if (proofs.length !== 1) return { status: "warn", problems: [proofs.length ? "the description has more than one `## Proof` section" : "the description has no `## Proof` section"] };
  const builders = labelled(proofs[0], "Builder");
  if (builders.length > 1) return { status: "warn", problems: ["`## Proof` has more than one `Builder:` line"] };
  const builder = builders[0]?.trim() ?? "";
  if (builder.toLowerCase() === CLAUDE_ONLY) {
    // A branch name or commit text is a hint, never proof either way.
    const hints = [];
    if (/^codex\//i.test(String(headRefName || ""))) hints.push("the branch name starts with codex/");
    if ((Array.isArray(commits) ? commits : []).some((c) => CODEX_RE.test(`${c?.messageHeadline ?? ""}\n${c?.messageBody ?? ""}`))) hints.push("a commit message mentions a Codex model");
    return hints.length
      ? { status: "warn", problems: [`\`Builder:\` says Claude only, but ${hints.join(" and ")}: verify who actually wrote the code and record that evidence in Proof (never relabel the builder or invent a review; mixed or unknown authorship needs the final Opus review)`] }
      : { status: "claude-only", problems: [] };
  }
  // Codex, mixed or unknown authorship: the review is needed.
  const problems = [];
  if (!BUILDER_RE.test(builder)) problems.push(builder ? "the `Builder:` line is not `Claude only`, `Codex <model>` or `Claude + Codex <model>`, so authorship is unknown and the review is needed" : "`## Proof` has no `Builder:` line, so authorship is unknown and the review is needed");
  const records = labelled(proofs[0], "Final Opus review");
  if (records.length !== 1) {
    problems.push(records.length ? "`## Proof` has more than one `Final Opus review:` line" : "`## Proof` has no `Final Opus review:` line");
    return { status: "warn", problems };
  }
  const fields = parseRecord(records[0]);
  if (!fields) return { status: "warn", problems: [...problems, "the `Final Opus review:` line is not in the `field: value | …` shape ship.md gives (or repeats a field)"] };
  const head = String(headSha || "").toLowerCase();
  problems.push(...recordProblems(fields, head).map((p) => `the \`Final Opus review:\` line: ${p}`));
  if (!problems.length && fields.verdict === "CLEAN" && typeof cleanReceipt === "function" && cleanReceipt(head) !== true) {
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
