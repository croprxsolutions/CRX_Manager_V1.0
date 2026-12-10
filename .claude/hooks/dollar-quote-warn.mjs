#!/usr/bin/env node
// PostToolUse(Write|Edit), via posttool-router: WARN (never block) when a migration or smoke
// SQL file has broken dollar quoting. A JS String.replace with `$$` in the replacement turns
// `$$` into `$` (PR #1372 twice, #3181 on 2026-12-06). It only wasted time, so it warns.
import { readFileSync } from "node:fs";
import path from "node:path";
import { topLevelSkeleton } from "./migration-wrappability-lib.mjs";

export const SQL_FILE_RE = /(?:^|\/)(?:supabase\/migrations|scripts\/smoke)\/[^/]+\.sql$/;

// Returns the warning text, or "". Comments, strings and properly closed bodies are already
// gone from the skeleton, so a `$` left that is not `$1` is a broken delimiter.
// shortcut: a `$$` mangled inside an outer $tag$ body is not seen; recurse if that ever happens.
export function dollarQuoteWarning(sql) {
  const skeleton = topLevelSkeleton(sql);
  if (skeleton === null) {
    return "a dollar-quote tag ($$ or $tag$), string or block comment is opened and never closed.";
  }
  const lone = /(?<![A-Za-z0-9_$\u0080-￿])\$(?![0-9])/.test(skeleton.replaceAll("$body$", ""));
  return lone ? "a lone `$` sits where a body delimiter belongs (for example `AS $` ... `$;` instead of `AS $$` ... `$$;`)." : "";
}

const payload = globalThis.__CRX_ROUTED_HOOK_PAYLOAD;
const file = String(payload?.tool_input?.file_path || payload?.tool_response?.filePath || "");
if (SQL_FILE_RE.test(file.replace(/\\/g, "/"))) {
  let problem = "";
  try {
    problem = dollarQuoteWarning(readFileSync(path.resolve(payload.cwd || process.cwd(), file), "utf8"));
  } catch {
    // unreadable file: nothing to say
  }
  if (problem) {
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PostToolUse",
        additionalContext: `WARNING (not a block): ${path.basename(file)}: ${problem} If a script wrote this with String.replace, pass a function as the replacement so \`$$\` survives.`,
      },
    }));
  }
}
