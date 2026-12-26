#!/usr/bin/env node
// Tests for env-dump-lib.mjs, and one live run of bash-safety.mjs with a made-up key in its environment.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { envDumpProblem } from "./env-dump-lib.mjs";

const ENV = { GITHUB_PERSONAL_ACCESS_TOKEN: "made-up", SUPABASE_ACCESS_TOKEN: "made-up", GIT_INDEX_FILE: "x", PATH: "y" };
let pass = 0;
const refused = (cmd) => { assert.ok(envDumpProblem(cmd, ENV), `should be refused: ${cmd}`); pass++; };
const allowed = (cmd, env = ENV) => { assert.equal(envDumpProblem(cmd, env), null, `should be allowed: ${cmd}`); pass++; };

// Shapes taken from real sessions.
for (const c of ["env", "printenv", "env | sort", "cd /c/x && env | grep -i '^GIT' ; git status", 'env | grep -i "^GIT" 2>/dev/null; echo none', "W=x; env | grep -i '^GIT'; echo y", "env | grep -iE 'supabase|sb_'",
  "export -p", "(env)", "env | head -50", "env 2>&1 | grep -i token", "printenv SUPABASE_ACCESS_TOKEN", "Get-ChildItem env:", "gci env: | Where-Object Name -like 'GIT*'", "dir env:SUPABASE*"]) refused(c);
for (const c of ["env | grep '^GIT_'", "env | grep -i '^GIT_' ; echo ok", "env | cut -d= -f1 | grep -E 'supabase'", "env | grep -i supabase | cut -d= -f1", "env | grep -i '^SUPABASE' | sed 's/=.*/=<set>/'", "env | grep -c SUPABASE",
  "env -u GIT_INDEX_FILE git status", "env FOO=1 node x.mjs", "printenv PATH", "set -euo pipefail; npm test", "export FOO=1", "rg 'a|env|b' src", "grep -E \"x|env\" file | head", "env > /dev/null", "gci env:GIT_*", "gci env: | Select-Object Name", "env | grep -i claude | grep -viE 'token|key'"]) allowed(c);
allowed("env", { PATH: "y" });

const hook = path.join(path.dirname(fileURLToPath(import.meta.url)), "bash-safety.mjs");
const live = (command) => spawnSync(process.execPath, [hook], { input: JSON.stringify({ tool_name: "Bash", tool_input: { command } }), encoding: "utf8", env: { ...process.env, ...ENV, PATH: process.env.PATH, GIT_INDEX_FILE: "" } }).stdout;
assert.match(live("env | grep -i '^GIT'"), /"permissionDecision":"deny"/); pass++;
assert.doesNotMatch(live("env | grep '^GIT_'"), /deny/); pass++;

console.log(`env-dump: ${pass} assertions passed`);
