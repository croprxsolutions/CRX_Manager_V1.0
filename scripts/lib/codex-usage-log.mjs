// One local line per script-run Codex review, so review cost can be counted later.
// Records only what the run cost and how it ended: never review text, stderr, prompts,
// secrets or customer data. Logging can never change a proof or verdict: every failure
// here is swallowed, and callers only call it after the run's result is already fixed.
import { appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export function codexUsageLogPath(env = process.env) {
  return env.CRX_CODEX_USAGE_LOG || path.join(homedir(), ".codex", "crx-review-usage.jsonl");
}

// Codex prints "tokens used" on one line and the total on the next. Missing is null, never 0.
export function parseTokensUsed(text) {
  const matches = [...String(text ?? "").matchAll(/^tokens used\s*\r?\n\s*([\d,]+)\s*$/gim)];
  if (!matches.length) return null;
  const n = Number(matches.at(-1)[1].replace(/,/g, ""));
  return Number.isSafeInteger(n) ? n : null;
}

function argAfter(args, flag) {
  const i = args.indexOf(flag);
  return i === -1 ? null : String(args[i + 1] ?? "");
}

export function codexUsageRecord({ usage, args = [], result = {}, rerunReason = null, now = new Date() }) {
  const effort = args.map(String).find((a) => a.startsWith("model_reasoning_effort="));
  // How the Codex process ended, not the verdict: a clean exit can still be a void review.
  const status = result.error?.code === "ETIMEDOUT" ? "timed-out"
    : result.error ? "did-not-start"
    : result.status === 0 ? "exited-ok"
    : `exit-${result.status ?? result.signal ?? "unknown"}`;
  return {
    at: now.toISOString(),
    role: usage.role ?? null,
    target: usage.target ?? null,
    model: argAfter(args, "--model") ?? argAfter(args, "-m"),
    effort: effort ? effort.slice(effort.indexOf("=") + 1).replace(/"/g, "") : null,
    tokens_used: parseTokensUsed(`${result.stderr ?? ""}\n${result.stdout ?? ""}`),
    status,
    rerun_reason: rerunReason ?? usage.rerunReason ?? null,
  };
}

export function appendCodexUsage(record, { file = codexUsageLogPath() } = {}) {
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(record)}\n`, "utf8");
  } catch { /* a cost line is never worth failing a review over */ }
}
