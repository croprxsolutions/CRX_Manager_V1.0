#!/usr/bin/env node
// PreToolUse on cross-session messages: WARN (never block) when this session
// sends a READY hand-off for a PR while it still holds a landing claim, so the
// merge captain's merge is not refused (#3142, #3169; Mason chose a warning over
// a block in the 2026-12-06 retro). Matching rules and their gaps: readyClaimWarning
// in pr-claim-lib.mjs. Known gap: a READY written to an inbox FILE (Write/Edit or a
// shell command) is not checked. @proven-by .claude/hooks/pr-claim-lib.test.mjs
import { readFileSync } from "node:fs";
import { claimsFileFor, readyClaimWarning } from "./pr-claim-lib.mjs";

try {
  const payload = JSON.parse(readFileSync(0, "utf8") || "{}");
  const warning = readyClaimWarning({
    file: claimsFileFor(payload.cwd || process.cwd()),
    sessionId: payload.session_id,
    message: payload.tool_input?.message,
  });
  if (warning) {
    // No permissionDecision: the normal permission flow still decides, and the message goes through.
    process.stdout.write(JSON.stringify({
      systemMessage: warning,
      hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: warning },
    }));
  }
} catch { /* fail silent: a warning never stops a message */ }
