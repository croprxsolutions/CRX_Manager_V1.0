import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dollarQuoteWarning } from "./dollar-quote-warn.mjs";

const GOOD = `-- costs $5; see $$ note
CREATE FUNCTION public.f(p text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN RETURN '$' || p; END;
$$;
SELECT 'a $ b', a$b, $tag$ $ $tag$ FROM t;
`;
// The real accident: String.replace collapses `$$` to `$`.
const BAD = GOOD.replace(/AS \$\$([\s\S]*?)\$\$;/, (_, body) => `AS $${body}$;`);

assert.notEqual(BAD, GOOD);
assert.equal(dollarQuoteWarning(GOOD), "");
assert.match(dollarQuoteWarning(BAD), /lone/);
assert.match(dollarQuoteWarning("DO $$ BEGIN END;"), /never closed/);
assert.match(dollarQuoteWarning("CREATE FUNCTION f() AS $$ SELECT 1 $;"), /never closed/);

// Through the real router: warns on a migration and a smoke file, silent elsewhere, never blocks.
const router = fileURLToPath(new URL("./posttool-router.mjs", import.meta.url));
const dir = mkdtempSync(path.join(tmpdir(), "dollar-quote-"));
const route = (rel, sql) => {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), sql);
  const run = spawnSync(process.execPath, [router], {
    input: JSON.stringify({ tool_name: "Write", cwd: dir, tool_input: { file_path: path.join(dir, rel) } }),
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir, CRX_AGENT_SURFACE: "codex" },
  });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout ? JSON.parse(run.stdout) : {};
};
try {
  for (const rel of ["supabase/migrations/1_x.sql", "scripts/smoke/x.sql"]) {
    const out = route(rel, BAD);
    assert.match(out.hookSpecificOutput.additionalContext, /WARNING \(not a block\)/);
    assert.equal(out.decision, undefined);
  }
  assert.doesNotMatch(JSON.stringify(route("supabase/migrations/2_y.sql", GOOD)), /not a block/);
  assert.deepEqual(route("docs/z.sql", BAD), {});
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log("dollar-quote-warn tests passed");
