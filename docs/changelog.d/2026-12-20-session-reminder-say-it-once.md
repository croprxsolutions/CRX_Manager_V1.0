## 2026-12-20 - Session-start reminder says each thing once

The session-start reminder no longer repeats the owner profile ("Mason cannot read code"), the CodeRabbit line or the closing "identify the rare decision" sentence: `AGENTS.md` carries all three and is already in context. The after-summary re-anchor drops the same owner-profile sentence. The approval, landing, production and Sol lines are unchanged. Startup text: 1,184 to 940 characters.

Proof: the reminder's own test passes on Claude and Codex surfaces with the pinned wording updated; the agent-workflow, agent-health and guidance checks were run before the PR.
