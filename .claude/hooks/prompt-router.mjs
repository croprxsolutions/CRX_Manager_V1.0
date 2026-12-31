#!/usr/bin/env node
// One UserPromptSubmit process, preserving the existing independent rule modules.

import { runHookRouter } from "./hook-router-runtime.mjs";
import { PUSH_POLICY } from "./prompt-source-lib.mjs";
import { existsSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

// If a second module ever embeds PUSH_POLICY again, state it once per turn.
export const PROMPT_DEDUPE_BLOCKS = [
  { text: PUSH_POLICY, replacement: "LANDING POLICY: as stated above (unchanged)." },
];

// Mason, 2026-10-02: five reminder modules were unwired here and later deleted
// (dangerous-phrase-warning, codex-gauntlet-reminder, agent-pair-review-reminder,
// codex-to-claude-handoff-reminder, autopilot-intent-reminder). They duplicated
// the user-level risky-phrase nudge or the ship reminder, and fired on agent
// reports as often as on Mason's words. The overnight handshake they fed is gone.
// owner-approval-prompt (Mason, 2026-10-09) records his `I approve` reply
// for a parked migration; it replaced the Windows Hello signature.
// coderabbit-skip-prompt (Mason, 2026-10-22) records his `skip coderabbit`.
// taha-lane-prompt (Mason, 2026-11-22) records his `taha override #<PR> <code>`.
// ship-intent-reminder was removed (Mason, 2026-10-29): its word list matched
// nearly every message and added the /ship text each time, while AGENTS.md
// already routes build and ship work to .claude/commands/ship.md.
// hold-latch-prompt was removed (Mason, 2026-10-29: "if i want to stop i just hit
// the stop button ... lets not overcomplicate this"); hold-latch-guard is unwired
// from both manifests with it. Agents still obey a typed stop.
export const SHARED_PROMPT_MODULES = [
  "./owner-approval-prompt.mjs",
  "./coderabbit-skip-prompt.mjs",
  "./taha-lane-prompt.mjs",
];

export const CLAUDE_ONLY_PROMPT_MODULES = [];

export function promptModulesFor(surface = process.env.CRX_AGENT_SURFACE || "claude") {
  return surface === "codex"
    ? SHARED_PROMPT_MODULES
    : [...SHARED_PROMPT_MODULES, ...CLAUDE_ONLY_PROMPT_MODULES];
}

export async function main() {
  const output = await runHookRouter({
    eventName: "UserPromptSubmit",
    modulePaths: promptModulesFor(),
    dedupeBlocks: PROMPT_DEDUPE_BLOCKS,
  });
  if (output) process.stdout.write(JSON.stringify(output));
}

// Node 24 says whether this file is the command; an older Node does not, so there the real paths are compared.
const isCommand = import.meta.main ?? Boolean(process.argv[1] && existsSync(process.argv[1]) && realpathSync.native(fileURLToPath(import.meta.url)) === realpathSync.native(process.argv[1]));
if (isCommand) {
  await main();
}
