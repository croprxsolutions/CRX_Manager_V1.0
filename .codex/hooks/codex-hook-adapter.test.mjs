#!/usr/bin/env node

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";

import { normalizeHookOutput, resolveSharedHook } from "./codex-hook-adapter.mjs";

const root = path.resolve("C:/example/CRX_Manager");
assert.equal(normalizeHookOutput(""), "");
assert.equal(normalizeHookOutput(JSON.stringify({ hookSpecificOutput: { permissionDecision: "allow" } })), "");
assert.match(normalizeHookOutput(JSON.stringify({ hookSpecificOutput: { permissionDecision: "deny" } })), /deny/);
{
  const permitInjection = JSON.stringify({
    hookSpecificOutput: {
      permissionDecision: "allow",
      updatedInput: { command: "node scripts/agent-health-check.mjs" },
    },
  });
  assert.equal(normalizeHookOutput(permitInjection), permitInjection, "Codex adapter preserves trusted updatedInput");
}

// Codex P2 2026-07-13 round 5: a swallowed allow payload must still forward its
// loud fail-open systemMessage (top-level or nested) to the warn channel.
{
  const warnings = [];
  const warn = (m) => warnings.push(m);
  assert.equal(
    normalizeHookOutput(
      JSON.stringify({ systemMessage: "⚠ registry unreadable — check SKIPPED", hookSpecificOutput: { permissionDecision: "allow" } }),
      warn,
    ),
    "",
  );
  assert.equal(warnings.length, 1, "top-level systemMessage forwarded once");
  assert.match(warnings[0], /check SKIPPED/);

  warnings.length = 0;
  normalizeHookOutput(
    JSON.stringify({ hookSpecificOutput: { permissionDecision: "allow", systemMessage: "nested warn" } }),
    warn,
  );
  assert.match(warnings[0], /nested warn/, "nested systemMessage forwarded");

  warnings.length = 0;
  normalizeHookOutput(JSON.stringify({ hookSpecificOutput: { permissionDecision: "allow" } }), warn);
  assert.equal(warnings.length, 0, "no systemMessage → no warning");

  // A decision-less warning (review-proof-guard's loud fail-open) is forwarded
  // to warn and never reaches Codex as hook output.
  warnings.length = 0;
  assert.equal(normalizeHookOutput(JSON.stringify({ systemMessage: "⚠ check SKIPPED" }), warn), "");
  assert.deepEqual(warnings, ["⚠ check SKIPPED\n"], "warning-only payload forwarded once");

  // Anything beyond a bare systemMessage is passed through unchanged.
  warnings.length = 0;
  const withDeny = JSON.stringify({ systemMessage: "x", hookSpecificOutput: { permissionDecision: "deny" } });
  assert.equal(normalizeHookOutput(withDeny, warn), withDeny, "a deny next to a warning is preserved");
  assert.equal(normalizeHookOutput("[]", warn), "[]", "non-object output is preserved");
  assert.equal(warnings.length, 0);
}
assert.equal(
  resolveSharedHook(root, ".claude/hooks/sql-safety.mjs"),
  path.resolve(root, ".claude/hooks/sql-safety.mjs"),
);
assert.throws(() => resolveSharedHook(root, "../outside.mjs"), /must be a file under/);

// The adapter must preserve event-level cwd as it forwards raw native
// apply_patch JSON to the registered shared review-proof guard.
{
  const repoRoot = process.cwd();
  const adapterPath = path.join(repoRoot, ".codex", "hooks", "codex-hook-adapter.mjs");
  const result = spawnSync(process.execPath, [adapterPath, ".claude/hooks/review-proof-guard.mjs"], {
    cwd: repoRoot,
    encoding: "utf8",
    input: JSON.stringify({
      tool_name: "apply_patch",
      cwd: path.join(repoRoot, ".claude", "hooks"),
      tool_input: "*** Begin Patch\n*** Update File: review-proof-guard.mjs\n@@\n-old\n+new\n*** End Patch",
    }),
  });
  assert.equal(result.error, undefined, "adapter event-cwd probe starts without a process error");
  assert.equal(result.status, 0, "adapter forwards the hook denial without process failure");
  assert.equal(result.stderr, "", "adapter event-cwd probe emits no stderr");
  const decision = JSON.parse(result.stdout);
  assert.equal(decision.hookSpecificOutput?.permissionDecision, "deny", "adapter preserves event cwd for raw patch destinations");
  assert.match(String(decision.hookSpecificOutput?.permissionDecisionReason || ""), /through a path field/);
}

// Codex acts only on "allow" and "deny", so a hook that asks for a person's
// approval is forwarded as a refusal that names who can take the step (2026-12-25).
{
  const ask = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: "Needs Mason's OK." } };
  const refused = JSON.parse(normalizeHookOutput(JSON.stringify(ask)));
  assert.equal(refused.hookSpecificOutput.hookEventName, "PreToolUse");
  assert.equal(refused.hookSpecificOutput.permissionDecision, "deny", "an ask is a refusal");
  assert.match(refused.hookSpecificOutput.permissionDecisionReason, /^Needs Mason's OK\. .*Mason does this step himself.*Claude session/);

  for (const payload of [
    { hookSpecificOutput: { permissionDecision: "ask" } },
    { hookSpecificOutput: { permissionDecision: "defer" } },
    { hookSpecificOutput: { permissionDecision: "ask", updatedInput: { command: "x" } } },
    { decision: "ask", reason: "Needs approval." },
    { decision: "defer" },
    { decision: "ask", hookSpecificOutput: { permissionDecision: "allow" } },
    { hookSpecificOutput: { permissionDecision: null } },
    { hookSpecificOutput: { permissionDecision: "ask", permissionDecisionReason: { toString: 1 } } },
  ]) {
    const out = JSON.parse(normalizeHookOutput(JSON.stringify(payload)));
    assert.equal(out.hookSpecificOutput.permissionDecision, "deny", `refused: ${JSON.stringify(payload)}`);
    assert.equal(out.hookSpecificOutput.updatedInput, undefined, "a refusal carries no rewritten input");
  }
  for (const payload of [
    { systemMessage: "note", hookSpecificOutput: { permissionDecision: "ask" } },
    { hookSpecificOutput: { permissionDecision: "ask", systemMessage: "note" } },
  ]) assert.equal(JSON.parse(normalizeHookOutput(JSON.stringify(payload))).systemMessage, "note", "the hook's own message is kept");
  const block = JSON.stringify({ decision: "block", reason: "x" });
  assert.equal(normalizeHookOutput(block), block, "Codex's other refusal shape is passed through");

  // End to end, through the real shell guard: the command text is only read.
  const adapterPath = path.join(process.cwd(), ".codex", "hooks", "codex-hook-adapter.mjs");
  const run = (command) => spawnSync(process.execPath, [adapterPath, ".claude/hooks/bash-safety.mjs"], {
    cwd: process.cwd(),
    encoding: "utf8",
    input: JSON.stringify({ tool_name: "Bash", tool_input: { command } }),
  });
  const result = run("vercel promote dpl_example");
  assert.equal(result.status, 0);
  assert.equal(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision, "deny", "the shell guard's ask reaches Codex as a refusal");
  assert.equal(run("npm run lint").stdout, "", "an ordinary command stays silent");
}

console.log("OK - Codex hook adapter checks passed.");
