// Head-bound receipts for the two reviews the Codex delivery policy wants before every Codex push
// (ship.md, "Codex delivery policy"): a whole-branch Luna xhigh round and a clean Opus 5.5 review.
// The wrappers write one when a review finishes; Codex's push guard reads them and only WARNS when
// one is missing (Mason, 2026-12-03: "A warn"). A receipt is a reminder, not a proof: nothing gates on it.
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

export const RECEIPT_DIR = "crx-review-receipts";
export const PRE_PUSH_REVIEWS = Object.freeze({ luna: "Luna xhigh", opus: "Opus 5.5 (clean)" });
const MAX_RECEIPTS = 400;
const SHA_RE = /^[0-9a-f]{40}$/i;

// Kept in the git common dir, so a review run in one worktree counts for a push of the same commit
// from another. One file per commit and review, so two reviews finishing together cannot overwrite each other.
export function receiptDirFor(gitCommonDir) {
  return path.join(gitCommonDir, RECEIPT_DIR);
}

function receiptPath(dir, head, kind, verdict) {
  return path.join(dir, `${String(head).toLowerCase()}-${kind}-${verdict === "clean" ? "clean" : "ran"}`);
}

export function recordReviewReceipt({ dir, kind, head, verdict }) {
  if (!PRE_PUSH_REVIEWS[kind]) throw new Error(`unknown review kind: ${kind}`);
  if (!SHA_RE.test(String(head))) throw new Error(`review receipt needs a 40-character head, got: ${head}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(receiptPath(dir, head, kind, verdict), new Date().toISOString());
  const files = readdirSync(dir);
  if (files.length <= MAX_RECEIPTS) return;
  // Drop the oldest past the cap; a file another writer already removed is fine.
  const aged = files.map((name) => {
    try { return { name, at: statSync(path.join(dir, name)).mtimeMs }; } catch { return null; }
  }).filter(Boolean).sort((a, b) => a.at - b.at);
  for (const { name } of aged.slice(0, aged.length - MAX_RECEIPTS)) rmSync(path.join(dir, name), { force: true });
}

// Names of the pre-push reviews with no receipt for this head: Luna with any verdict, Opus only clean.
export function missingPrePushReviews({ dir, head }) {
  const missing = [];
  const lunaRan = ["clean", "findings"].some((verdict) => existsSync(receiptPath(dir, head, "luna", verdict)));
  if (!lunaRan) missing.push(PRE_PUSH_REVIEWS.luna);
  if (!existsSync(receiptPath(dir, head, "opus", "clean"))) missing.push(PRE_PUSH_REVIEWS.opus);
  return missing;
}

export function prePushReviewWarning(head, missing) {
  if (!missing.length) return "";
  return `CODEX PUSH WARNING: no record that ${missing.join(" or ")} reviewed ${String(head).slice(0, 12)} on this computer `
    + "(ship.md, Codex delivery policy). The push goes through. If they did not run on this exact commit, run them now: "
    + "node scripts/luna-review.mjs, then node scripts/run-claude-review.mjs --scope base-staging --model claude-opus-5-5.\n";
}
