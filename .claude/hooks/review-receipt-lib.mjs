// Head-bound receipts for the two reviews the Codex delivery policy wants before every Codex push
// (ship.md, "Codex delivery policy"): a whole-branch Luna xhigh round and a clean Opus 5.5 review.
// The wrappers write one when a review finishes; Codex's push guard reads them and only WARNS when
// one is missing (Mason, 2026-12-03: "A warn"). A receipt is a reminder, not a proof: nothing gates on it.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

export const RECEIPT_FILE = "crx-review-receipts.json";
export const PRE_PUSH_REVIEWS = Object.freeze({ luna: "Luna xhigh", opus: "Opus 5.5 (clean)" });
const MAX_HEADS = 200;
const SHA_RE = /^[0-9a-f]{40}$/i;

// Kept in the git common dir, so a review run in one worktree counts for a push of the same commit from another.
export function receiptFileFor(gitCommonDir) {
  return path.join(gitCommonDir, RECEIPT_FILE);
}

function readReceipts(file) {
  if (!existsSync(file)) return {};
  const data = JSON.parse(readFileSync(file, "utf8"));
  return data && typeof data === "object" && !Array.isArray(data) ? data : {};
}

export function recordReviewReceipt({ file, kind, head, verdict, model, now = new Date() }) {
  if (!PRE_PUSH_REVIEWS[kind]) throw new Error(`unknown review kind: ${kind}`);
  if (!SHA_RE.test(String(head))) throw new Error(`review receipt needs a 40-character head, got: ${head}`);
  let receipts;
  try { receipts = readReceipts(file); } catch { receipts = {}; } // a damaged file only loses reminders
  const key = head.toLowerCase();
  const { [key]: current = {}, ...others } = receipts;
  // Newest last; drop the oldest heads past the cap.
  const kept = Object.entries(others).slice(-(MAX_HEADS - 1));
  const next = Object.fromEntries([...kept, [key, { ...current, [kind]: { verdict, model, at: now.toISOString() } }]]);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2));
  renameSync(tmp, file);
}

// Names of the pre-push reviews with no receipt for this head. Unreadable state counts as missing.
export function missingPrePushReviews({ file, head }) {
  let entry = {};
  try { entry = readReceipts(file)[String(head).toLowerCase()] ?? {}; } catch { entry = {}; }
  const missing = [];
  if (!entry.luna) missing.push(PRE_PUSH_REVIEWS.luna);
  if (entry.opus?.verdict !== "clean") missing.push(PRE_PUSH_REVIEWS.opus);
  return missing;
}

export function prePushReviewWarning(head, missing) {
  if (!missing.length) return "";
  return `CODEX PUSH WARNING: no record that ${missing.join(" or ")} reviewed ${String(head).slice(0, 12)} on this computer `
    + "(ship.md, Codex delivery policy). The push goes through. If they did not run on this exact commit, run them now: "
    + "node scripts/luna-review.mjs, then node scripts/run-claude-review.mjs --scope base-staging --model claude-opus-5-5.\n";
}
