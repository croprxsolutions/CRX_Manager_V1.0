import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { appendCodexUsage, codexUsageRecord, parseTokensUsed } from "./codex-usage-log.mjs";
import { runCodexWithSandboxFallback } from "../write-codex-push-proof.mjs";

const ARGS = ["exec", "--ephemeral", "--model", "gpt-6.2-sol", "-c", 'model_reasoning_effort="high"', "-"];

assert.equal(parseTokensUsed("thinking\ntokens used\n12,345\n"), 12345);
assert.equal(parseTokensUsed("tokens used\r\n10\nmore\ntokens used\n20"), 20, "last total wins");
assert.equal(parseTokensUsed("no usage here"), null, "missing usage is null, not 0");
assert.equal(parseTokensUsed(undefined), null);

const secretish = "REVIEW TEXT sk-abcdefghijklmnopqrstuvwxyz customer Acme";
const rec = codexUsageRecord({
  usage: { role: "sol", target: "a".repeat(40) },
  args: ARGS,
  result: { status: 0, stdout: `${secretish}\nCODEX_PROOF_VERDICT: CLEAN`, stderr: `${secretish}\ntokens used\n9,001\n` },
  now: new Date("2026-12-03T12:00:00Z"),
});
assert.deepEqual(rec, {
  at: "2026-12-03T12:00:00.000Z", role: "sol", target: "a".repeat(40), model: "gpt-6.2-sol",
  effort: "high", tokens_used: 9001, status: "exited-ok", rerun_reason: null,
});
assert.ok(!JSON.stringify(rec).includes("REVIEW TEXT") && !JSON.stringify(rec).includes("sk-"), "no review text or stderr is kept");
assert.equal(codexUsageRecord({ usage: {}, args: ARGS, result: { error: { code: "ETIMEDOUT" } } }).status, "timed-out");
assert.equal(codexUsageRecord({ usage: {}, args: ARGS, result: { status: 3 } }).status, "exit-3");
assert.equal(codexUsageRecord({ usage: {}, args: ["exec", "-m", "gpt-6-luna"], result: {} }).model, "gpt-6-luna", "Luna's short -m flag");

const dir = mkdtempSync(path.join(tmpdir(), "crx-usage-"));
try {
  const file = path.join(dir, "nested", "usage.jsonl");
  appendCodexUsage({ a: 1 }, { file });
  appendCodexUsage({ a: 2 }, { file });
  assert.deepEqual(readFileSync(file, "utf8").trim().split("\n").map(JSON.parse), [{ a: 1 }, { a: 2 }]);
  appendCodexUsage({ a: 3 }, { file: dir }); // a directory: append fails, and must not throw

  // The runner: a sandbox-startup failure then a fallback run logs two lines, the second with its rerun reason.
  const sandboxFail = { status: 1, stdout: "", stderr: "Failed to create session: windows sandbox failed" };
  const lines = [];
  const outcomes = [sandboxFail, { status: 0, stdout: "x", stderr: "tokens used\n77\n" }];
  const run = runCodexWithSandboxFallback({
    primaryBin: "codex-a", args: ARGS, spawnOptions: {}, platform: "linux",
    spawn: () => outcomes.shift(), resolveFallback: () => "codex-b", notify: () => {},
    usage: { role: "sol", target: "b".repeat(40) }, logUsage: (r) => lines.push(r),
  });
  assert.equal(run.fallbackUsed, true);
  assert.deepEqual(lines.map((l) => [l.status, l.tokens_used, Boolean(l.rerun_reason)]), [["exit-1", null, false], ["exited-ok", 77, true]]);

  // A logger that throws never changes the review result.
  const same = runCodexWithSandboxFallback({
    primaryBin: "codex-a", args: ARGS, spawnOptions: {}, platform: "linux",
    spawn: () => ({ status: 0, stdout: "CODEX_PROOF_VERDICT: CLEAN" }), notify: () => {},
    usage: { role: "sol" }, logUsage: () => { throw new Error("disk full"); },
  });
  assert.equal(same.result.stdout, "CODEX_PROOF_VERDICT: CLEAN");

  // No `usage` tag: nothing is logged (unit tests and other callers stay silent).
  let called = 0;
  runCodexWithSandboxFallback({ primaryBin: "codex-a", args: ARGS, spawnOptions: {}, spawn: () => ({ status: 0 }), logUsage: () => { called += 1; } });
  assert.equal(called, 0);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log("codex-usage-log tests OK");
