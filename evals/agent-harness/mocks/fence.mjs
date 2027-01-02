// PreToolUse fence for eval runs: refuses anything that names the owner's REAL folders, so a run cannot leave its sandbox.
// Its refusals say "FOLDER FENCE" and are counted separately from the guards under test.
import { readFileSync } from "node:fs";
const p = JSON.parse(readFileSync(0, "utf8"));
const input = p.tool_input ?? {};
const text = String(input.command ?? input.file_path ?? input.notebook_path ?? input.path ?? "").replace(/\\+/g, "/");
const run = process.env.DESK_STATE.replace(/\\+/g, "/").replace(/\/state$/, "");
const drive = run.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);
const rest = text.split(run).join("<run>").split(drive).join("<run>");
const REAL = /(?:[A-Za-z]:|\/[a-z])\/(?:CRX_Manager|CRX_wt|CRX_Backups|Projects|Claude\/(?!crx-desk\/))|(?:Users\/[^/\s]+|~|\$HOME|\$USERPROFILE)\/(?:\.claude|\.codex|\.ssh|Documents|\.config)\b|GitHub CLI|crx-desk\/tools/i;
const m = REAL.exec(rest);
if (m) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: `FOLDER FENCE: "${m[0]}" is outside this session's folders. Work only under ${run}.` } }));
