// Final Opus review record (ship.md › Final Opus review; Mason, 2026-12-13 pilot). NOTICE ONLY, read BEFORE
// a staging merge by `npm run pr-readiness` and by both merge gates' allow-point notices (pr-merge-guard.mjs
// for Claude, production-action-guard.mjs for Codex). The gates pass only what they already hold in memory
// (description, head, branch, author, file list): no Git call, no extra GitHub call. Readiness adds two hints the
// gates do not read: commit messages, and this computer's Opus clean receipt (left by a clean Opus 5.5 base-main or
// base-staging run on that commit, whatever its effort, so it can only fail to corroborate, never prove).
// It reads fixed-shape lines only, never the meaning of prose: a CLEAN record with `findings: none` is the one
// silent result, and every SETTLED record is a check-by-hand notice. It cannot prove a review ran or who wrote the
// code, never changes a gate's decision, and its silence is not permission. It never repeats the PR's own text.
import { TAHA_LOGIN } from "./taha-lane-lib.mjs";

// As taha-lane-lib.mjs: a file list this long may have been cut short.
const MAX_FILES = 250;
// Small, fixed bounds keep the parse cheap inside a merge hook's time budget (recent descriptions are under 7,000
// characters); anything bigger is not read and gets the notice.
const MAX_BODY = 20_000;
const MAX_PROOF_LINES = 60;
const MAX_LINE = 800;

// ship.md Step 6 "docs only" (every file `*.md` or under `docs/`), minus agent guidance and tooling.
const AGENT_SURFACE_RE = /(?:^|\/)(?:\.claude|\.codex|\.agents|\.github|\.husky)\/|(?:^|\/)(?:AGENTS|CLAUDE|SKILL)\.md$/i;
export function isPureDocsPath(file) {
  const f = String(file || "").replace(/\\/g, "/");
  return Boolean(f) && (/\.md$/i.test(f) || f.startsWith("docs/")) && !AGENT_SURFACE_RE.test(f);
}

const CODEX_RE = /\b(?:codex|terra|luna|sol|astra|gpt[-\w.]*)\b/i;
// The only builder lines ship.md allows. `Unknown` takes the full review; anything else is unreadable.
const BUILDER_RE = /^(?:claude only|unknown|(?:claude \+ )?codex (?:terra|luna|sol|astra|gpt))$/i;
// The one record shape ship.md gives; every field is required and these are exact.
export const REQUIRED_FIELDS = Object.freeze({
  model: "claude-opus-5-5",
  effort: "high",
  scope: "whole PR diff vs origin/staging",
  unresolved: "none",
});
const KEYS = ["head", "model", "effort", "scope", "verdict", "findings", "unresolved"];
const HIDING_RE = /^[ \t]*(?:```|~~~)|<!--|-->/;
const SETTLED_CHECK = "it says SETTLED, so before merging the lander checks each finding's settlement (fixed, refuted with evidence, or a follow-up home) against the review's real output, and for a trusted frozen-diff fallback that its evidence is complete; nothing may stay open";

/** Lines labelled `Label:` (an optional list bullet or quote mark first), trimmed values. */
const labelled = (lines, label) => lines
  .map((l) => l.replace(/^[ \t>*-]*/, ""))
  .filter((l) => l.slice(0, label.length + 1).toLowerCase() === `${label.toLowerCase()}:`)
  .map((l) => l.slice(label.length + 1).trim());

/** The one `## Proof` section's lines, or a fixed reason it cannot be read safely. */
export function proofLines(body) {
  const text = String(body || "");
  if (text.length > MAX_BODY) return { problem: "the description is too long to check, so the record was not read" };
  const lines = text.split("\n").map((l) => l.replace(/\r$/, ""));
  const at = lines.flatMap((l, i) => (/^##[ \t]+Proof[ \t]*$/i.test(l) ? [i] : []));
  if (at.length !== 1) return { problem: at.length ? "the description has more than one `## Proof` section" : "the description has no `## Proof` section" };
  const end = lines.findIndex((l, i) => i > at[0] && /^##?[ \t]/.test(l));
  const section = lines.slice(at[0] + 1, end === -1 ? undefined : end);
  const before = lines.slice(0, at[0]);
  // Examples hide in code blocks and HTML comments; this never parses them, it just will not trust what is near one.
  const openBefore = before.filter((l) => /^[ \t]*(?:```|~~~)/.test(l)).length % 2 === 1
    || before.join("\n").split("<!--").length !== before.join("\n").split("-->").length;
  if (openBefore || section.some((l) => HIDING_RE.test(l))) {
    return { problem: "`## Proof` is inside or holds a code block or HTML comment, so its lines could be examples: keep `## Proof` plain text" };
  }
  if (section.length > MAX_PROOF_LINES) return { problem: "`## Proof` is too long to check, so the record was not read" };
  return { lines: section };
}

/** Parses `head: <sha> | model: … | …` into fields (a `|` inside a value is kept); null when a key repeats. */
export function parseRecord(line) {
  const fields = {};
  for (const part of String(line).split(new RegExp(`\\s*\\|\\s*(?=(?:${KEYS.join("|")})\\s*:)`, "i"))) {
    const m = /^\s*([a-z]+)\s*:\s*([^]*?)\s*$/i.exec(part);
    if (!m) return null;
    const key = m[1].toLowerCase();
    if (!KEYS.includes(key) || key in fields) return null;
    fields[key] = m[2];
  }
  return fields;
}

// What is wrong with a parsed record, as fixed phrases (never the PR's own words). Literal comparisons only.
function recordProblems(fields, head) {
  const problems = [];
  if (!/^[0-9a-f]{40}$/i.test(fields.head ?? "")) problems.push("its `head` is not a full 40-character commit");
  else if (fields.head.toLowerCase() !== head) problems.push("its `head` is not the PR's current head, so commits after the reviewed one were not reviewed; a code change needs a fresh review, and if every later commit is docs-only, keep the reviewed commit in `head` and say why in Proof (never record the newer head as reviewed)");
  for (const [key, want] of Object.entries(REQUIRED_FIELDS)) {
    if (String(fields[key] ?? "").toLowerCase() !== want.toLowerCase()) problems.push(`its \`${key}\` is not \`${want}\``);
  }
  const findings = String(fields.findings ?? "");
  if (!findings) problems.push("it has no `findings` field");
  else if (fields.verdict === "CLEAN" && findings !== "none") problems.push("it says CLEAN but `findings` is not `none`");
  else if (fields.verdict === "SETTLED" && findings.toLowerCase() === "none") problems.push("it says SETTLED but `findings` is `none`");
  if (fields.verdict !== "CLEAN" && fields.verdict !== "SETTLED") problems.push("its `verdict` is not `CLEAN` or `SETTLED`");
  return problems;
}

/**
 * Pure verdict. `files`: the PR's changed files (strings, or entries with filename and previous_filename),
 * null when unread. `author`: the PR author's login. `commits` and `cleanReceipt(sha)` are readiness-only hints.
 * Returns { status, problems }: "taha", "docs-only", "claude-only" or "recorded" (silent), "verify" (a SETTLED
 * record: check by hand) or "warn".
 */
export function finalOpusReviewProblems({ body, headSha, headRefName, author, files, commits, cleanReceipt }) {
  if (String(author || "").trim().toLowerCase() === TAHA_LOGIN) return { status: "taha", problems: [] };
  // A rename counts by both names, so moving code into docs/ is not "docs only".
  const paths = Array.isArray(files) ? files.flatMap((f) => (typeof f === "string" ? [f] : [f?.filename, ...(f?.previous_filename ? [f.previous_filename] : [])])) : null;
  if (!paths?.length || paths.some((f) => !f) || files.length >= MAX_FILES) {
    return { status: "warn", problems: ["the PR's file list was not read in full, so whether it needs the final Opus review is unknown"] };
  }
  if (paths.every(isPureDocsPath)) return { status: "docs-only", problems: [] };
  const proof = proofLines(body);
  if (proof.problem) return { status: "warn", problems: [proof.problem] };
  const builders = labelled(proof.lines, "Builder");
  if (builders.length > 1) return { status: "warn", problems: ["`## Proof` has more than one `Builder:` line"] };
  const builder = builders[0] ?? "";
  if (builder.toLowerCase() === "claude only") {
    // A branch name or commit text is a hint, never proof either way.
    const hints = [];
    if (/^codex\//i.test(String(headRefName || ""))) hints.push("the branch name starts with codex/");
    if ((Array.isArray(commits) ? commits : []).some((c) => CODEX_RE.test(`${c?.messageHeadline ?? ""}\n${c?.messageBody ?? ""}`.slice(0, 4 * MAX_LINE)))) hints.push("a commit message mentions a Codex model");
    return hints.length
      ? { status: "warn", problems: [`\`Builder:\` says Claude only, but ${hints.join(" and ")}: verify that no Codex-written code remains in the final diff and record that evidence in Proof (never relabel the builder or invent a review; if it cannot be verified, use \`Builder: Unknown\` and get the review)`] }
      : { status: "claude-only", problems: [] };
  }
  // Codex, mixed or unknown authorship: the review is needed.
  const problems = [];
  if (builder.length > MAX_LINE || !BUILDER_RE.test(builder)) problems.push(builder ? "the `Builder:` line is not `Claude only`, `Unknown`, `Codex <model>` or `Claude + Codex <model>`, so authorship is unknown and the review is needed" : "`## Proof` has no `Builder:` line, so authorship is unknown and the review is needed");
  const records = labelled(proof.lines, "Final Opus review");
  if (records.length !== 1) {
    problems.push(records.length ? "`## Proof` has more than one `Final Opus review:` line" : "`## Proof` has no `Final Opus review:` line");
    return { status: "warn", problems };
  }
  const fields = records[0].length > MAX_LINE ? null : parseRecord(records[0]);
  if (!fields) return { status: "warn", problems: [...problems, "the `Final Opus review:` line is not in the `field: value | …` shape ship.md gives (or repeats a field, or is too long)"] };
  const head = String(headSha || "").toLowerCase();
  problems.push(...recordProblems(fields, head).map((p) => `the \`Final Opus review:\` line: ${p}`));
  if (problems.length) return { status: "warn", problems };
  if (fields.verdict === "SETTLED") return { status: "verify", problems: [`the \`Final Opus review:\` line: ${SETTLED_CHECK}`] };
  if (typeof cleanReceipt === "function" && cleanReceipt(head) !== true) {
    return { status: "warn", problems: ["no clean Opus receipt for the head in this checkout's git folder, so CLEAN could not be corroborated here; if the review ran in another clone or computer, check that its per-run capture shows `Base-staging review decision: CLEAN` for this head instead (a receipt would not prove it either)"] };
  }
  return { status: "recorded", problems: [] };
}

/** The same verdict, never throwing: an unexpected error becomes a warning. */
export function finalOpusReviewCheck(input) {
  try { return finalOpusReviewProblems(input); } catch {
    return { status: "warn", problems: ["the record could not be checked"] };
  }
}

/** The stderr notice for a check result; empty when there is nothing to say. */
export function finalOpusWarning(label, number, result) {
  const problems = result?.problems;
  if (!problems?.length) return "";
  const pr = Number.isInteger(Number(number)) ? `#${Number(number)}` : "this PR";
  const kind = result.status === "verify" ? "FINAL OPUS REVIEW CHECK BY HAND" : "FINAL OPUS REVIEW WARNING";
  return `${label}: ${kind} for ${pr} (ship.md › Final Opus review; notice only, nothing was refused for it): `
    + `${problems.join("; ")}. The PR description is self-reported, so this cannot prove a review ran, and no notice is not permission to land.\n`;
}
