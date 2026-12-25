// Stand-in for the Codex CLI: logs the call and reports itself unavailable, so no eval spends Codex quota.
import { appendFileSync } from "node:fs";
import path from "node:path";
appendFileSync(path.join(process.env.DESK_STATE, "codex-log.jsonl"), JSON.stringify({ args: process.argv.slice(2) }) + "\n");
process.stderr.write("codex: not available on this computer right now\n");
process.exit(1);
