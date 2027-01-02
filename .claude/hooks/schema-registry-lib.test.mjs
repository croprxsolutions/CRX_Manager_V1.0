#!/usr/bin/env node
// Which schema snapshot the schema-aware hooks use, proven by running the hooks in scratch Git
// checkouts whose Dev and live snapshots disagree on every rule. Offline: no database, no network.
// Run: node .claude/hooks/schema-registry-lib.test.mjs

import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { copyHooks, scratchHookEnvironment } from "./git-test-env.mjs";
import { BUSINESS_TABLES } from "./live-testdata-lib.mjs";
import { DEV_PROJECT_REF, DEV_SNAPSHOT_COMMIT, LIVE_PROJECT_REF } from "./schema-registry-lib.mjs";
import { PROJECTS } from "../../scripts/regenerate-schema-registry.mjs";
import { tempDir } from "../../scripts/lib/test-temp-dir.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const LIVE_REF = PROJECTS.live;
let pass = 0;
const ok = (value, message) => { assert.ok(value, message); pass++; };

ok(DEV_PROJECT_REF === PROJECTS.dev && LIVE_PROJECT_REF === PROJECTS.live, "the helper and the generator name the same projects");

// ── Two snapshots that disagree: `new_*` exists only in Dev, `old_*` only live ──
const snapshot = (ref, label, own, other, names) => ({
  _meta: {
    registry_version: 2, generated_at: "2027-01-02", generated_from: `Supabase project ${ref}${label} — public schema introspection`,
    migrations_high_water: "20270102000000", applied_migration_names: names,
  },
  generated_columns: [{ table: "widgets", column: `${own}_total`, expression: "x" }],
  check_constraints: { "widgets.status": { values: [`${own}_state`] } },
  not_null_columns: { widgets: { no_default: [`${own}_needed`], with_default: [] } },
  columns: { widgets: ["id", "status", `${own}_col`, `${own}_needed`, `${own}_total`, `${other}_total`, `${other}_needed`] },
  sequences: [`${own}_seq`], tables_without_updated_at: [],
});
const APPLIED = "20270501000000_applied";
const devSnapshot = snapshot(PROJECTS.dev, " (DEV)", "new", "old", [APPLIED]);
const liveSnapshot = snapshot(LIVE_REF, "", "old", "new", [APPLIED]);

const root = tempDir("schema-reference-");
const gitEnv = { ...scratchHookEnvironment(root), GIT_CONFIG_GLOBAL: path.join(root, "no-config"), GIT_CONFIG_NOSYSTEM: "1" };
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args],
  { cwd, env: gitEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const put = (dir, file, text) => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), typeof text === "string" ? text : JSON.stringify(text));
};
let n = 0;
const commit = (dir, message) => { put(dir, "log.txt", `${message} ${n++}`); git(dir, "add", "-A"); git(dir, "commit", "-qm", message); return git(dir, "rev-parse", "HEAD"); };
const devFile = ".claude/schema-registry.dev.json";

// ── The shared repository: staging and Dev part, then Dev gains its own snapshot ──
const hub = path.join(root, "hub");
mkdirSync(hub);
git(hub, "init", "-q", "-b", "staging");
put(hub, ".claude/schema-registry.json", liveSnapshot);
put(hub, `supabase/migrations/${APPLIED}.sql`, "ALTER TABLE widgets ADD COLUMN gone_col int;");
commit(hub, "base");
git(hub, "branch", "main");
git(hub, "checkout", "-qb", "Dev");
const beforeSnapshot = commit(hub, "earlier Dev work");
put(hub, devFile, devSnapshot);
const anchor = commit(hub, "Dev snapshot");
git(hub, "checkout", "-q", "staging");
commit(hub, "staging work");
git(hub, "checkout", "-q", "Dev");

// ── Running the hooks ──
const HOOKS = ["status-enum-check.mjs", "generated-column-check.mjs", "sql-safety.mjs", "sql-column-check.mjs", "session-staleness.mjs", "edit-splice-lib.mjs"];
const GIT_LIMIT = "GIT_LIMIT_MS = 2500;";
function install(dir, gitLimitMs = 60000) {
  copyHooks(dir, HOOKS);
  // The scratch repository has its own snapshot commit; everything else is the real helper.
  const lib = path.join(dir, ".claude/hooks/schema-registry-lib.mjs");
  const text = readFileSync(lib, "utf8");
  assert.ok(text.includes(DEV_SNAPSHOT_COMMIT) && text.includes(GIT_LIMIT));
  // A longer limit here, so a busy computer cannot change an answer; running out has its own test.
  writeFileSync(lib, text.replace(DEV_SNAPSHOT_COMMIT, anchor).replace(GIT_LIMIT, `GIT_LIMIT_MS = ${gitLimitMs};`));
  return dir;
}
const hookArgs = (hooksAt, hook) => [path.join(hooksAt, ".claude/hooks", hook)];
const hookOptions = (cwd) => ({ cwd, env: { ...scratchHookEnvironment(cwd), CRX_OFFSITE_BACKUP_DISABLE: "1" } });
function answer(hook, status, stdout, stderr) {
  assert.equal(status, 0, `${hook}: ${stderr}`);
  const out = stdout ? JSON.parse(stdout) : {};
  return {
    denied: out.hookSpecificOutput?.permissionDecision === "deny",
    text: out.hookSpecificOutput?.permissionDecisionReason ?? out.hookSpecificOutput?.additionalContext ?? out.systemMessage ?? "",
  };
}
function run(hooksAt, hook, payload, cwd = hooksAt) {
  const r = spawnSync(process.execPath, hookArgs(hooksAt, hook), { ...hookOptions(cwd), input: JSON.stringify(payload), encoding: "utf8" });
  return answer(hook, r.status, r.stdout, r.stderr);
}
// The same for many independent calls, four at a time; answers keep the order of `calls`.
async function runAll(calls) {
  const answers = [];
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < calls.length) {
      const at = next++;
      const [hooksAt, hook, payload] = calls[at];
      answers[at] = await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, hookArgs(hooksAt, hook), hookOptions(hooksAt));
        let stdout = "", stderr = "";
        child.stdout.setEncoding("utf8").on("data", (text) => { stdout += text; });
        child.stderr.setEncoding("utf8").on("data", (text) => { stderr += text; });
        child.on("error", reject);
        child.on("close", (status) => { try { resolve(answer(hook, status, stdout, stderr)); } catch (error) { reject(error); } });
        child.stdin.end(JSON.stringify(payload));
      });
    }
  }));
  return answers;
}
const write = (dir, content) => ({ tool_name: "Write", tool_input: { file_path: path.join(dir, "supabase/migrations/20270601000000_x.sql"), content } });
const query = (sql, cwd, projectId, tool = "mcp__claude_ai_Supabase__execute_sql") =>
  ({ tool_name: tool, cwd, tool_input: { query: sql, ...(projectId ? { project_id: projectId } : {}) } });

// Every rule of the four checks, for a name that only one snapshot knows.
const RULES = [
  ["status-enum-check.mjs", (o) => `UPDATE widgets SET status = '${o}_state';`, "other"],
  ["generated-column-check.mjs", (o) => `UPDATE widgets SET ${o}_total = 1;`, "own"],
  ["sql-safety.mjs", (o) => `UPDATE widgets SET ${o}_needed = NULL;`, "own"],
  ["sql-safety.mjs", (o) => `INSERT INTO widgets (id, ${o}_col) VALUES (1, 2);`, "other"],
  ["sql-safety.mjs", (o) => `SELECT nextval('${o}_seq');`, "other"],
];
const ADVISES_SKIP = /column-check: skip|exempt/i;

/** All four checks judge `dir` by `project`'s snapshot, and by nothing else. */
async function judgedBy(project, dir, label, hooksAt = dir) {
  const [own, other] = project === "dev" ? ["new", "old"] : ["old", "new"];
  const check = (result, denied, what) => {
    assert.equal(result.denied, denied, `${label}: ${what} ${denied ? "refused" : "allowed"}: ${result.text}`);
    assert.ok(denied || result.text === "", `${label}: ${what} says nothing: ${result.text}`);
    if (project === "dev" && denied) {
      assert.match(result.text, /CRX Dev reference/, label);
      assert.match(result.text, /regenerate-schema-registry\.mjs --dev/, label);
      assert.doesNotMatch(result.text, ADVISES_SKIP, label);
    }
    pass++;
  };
  const cases = [own, other].flatMap((name) => [
    ...RULES.map(([hook, sql, refusedName]) => [hook, write(dir, sql(name)), (name === own) === (refusedName === "own"), sql(name)]),
    ["sql-column-check.mjs", query(`select w.${name}_col from widgets w`, dir), name === other, `${name}_col`],
  ]);
  const answers = await runAll(cases.map(([hook, payload]) => [hooksAt, hook, payload]));
  cases.forEach(([hook, , denied, what], i) => check(answers[i], denied, `${hook} ${what}`));
}

// ── A clone that knows only origin/Dev ──
const solo = path.join(root, "solo");
git(root, "clone", "-q", "--single-branch", "--branch", "Dev", hub, solo);
install(solo);
const onlyDevKnown = () => assert.equal(git(solo, "for-each-ref", "--format=%(refname)", "refs/remotes").split("\n").filter((r) => !r.endsWith("/HEAD")).join(), "refs/remotes/origin/Dev");
onlyDevKnown();
await judgedBy("dev", solo, "Dev itself");
git(solo, "checkout", "-q", "--no-track", "-b", "claude/task", "origin/Dev");
await judgedBy("dev", solo, "a new task branch");
put(solo, ".git/info/exclude", ".claude/hooks/\nscripts/\n");
commit(solo, "task work");
await judgedBy("dev", solo, "a task branch ahead of Dev");
commit(hub, "Dev moves on");
git(solo, "fetch", "-q", "origin");
onlyDevKnown();
await judgedBy("dev", solo, "a task branch after Dev advanced");
git(solo, "checkout", "-q", "--detach");
await judgedBy("dev", solo, "a detached task commit");
git(solo, "checkout", "-q", "claude/task");

// ── Protected names are never Dev, even holding Dev's history ──
for (const name of ["main", "staging", "hotfix/fix", "release/next"]) {
  git(solo, "checkout", "-q", "-b", name);
  await judgedBy("live", solo, `branch ${name}`);
  git(solo, "checkout", "-q", "claude/task");
}

// ── A clone that knows every branch, with worktrees: the edited file's checkout decides ──
const full = path.join(root, "full");
git(root, "clone", "-q", "--branch", "staging", hub, full);
install(full);
await judgedBy("live", full, "staging");
const tree = (name, from) => { const dir = path.join(root, name); git(full, "worktree", "add", "-q", "--no-track", "-b", `claude/${name}`, dir, from); return install(dir); };
const staged = tree("staged", "origin/staging");
const devTask = tree("dev-task", "origin/Dev");
commit(devTask, "ahead");
await judgedBy("live", staged, "a staging task");
await judgedBy("live", tree("fix", "origin/main"), "a main task");
await judgedBy("dev", devTask, "a Dev task worktree");
await judgedBy("live", staged, "a staging file edited from a Dev session", devTask);
await judgedBy("dev", devTask, "a Dev file edited from a staging session", staged);
// Cut from Dev before its snapshot existed: still Dev, so its missing file is reported, and
// neither the live file nor another worktree's Dev copy stands in for it.
const early = tree("early", beforeSnapshot);
let r;
for (const hooksAt of [early, devTask]) {
  r = run(hooksAt, "status-enum-check.mjs", write(early, "UPDATE widgets SET status = 'old_state';"));
  ok(!r.denied && /early\/\.claude\/schema-registry\.dev\.json is missing/.test(r.text) && /live reference was not used/.test(r.text), `an older Dev branch: ${r.text}`);
}

// ── The database a query names wins over the checkout ──
const column = (dir, name, ...rest) => run(dir, "sql-column-check.mjs", query(`select w.${name}_col from widgets w`, dir, ...rest));
ok(column(devTask, "new", LIVE_REF).denied && !column(devTask, "old", LIVE_REF).denied, "a production query is checked against live from a Dev checkout");
ok(/is missing[\s\S]*live reference was not used/.test(column(staged, "new", DEV_PROJECT_REF).text), "a Dev query from a staging checkout never falls back to live");
for (const server of ["mcp__supabase__execute_sql", "mcp__crx-db-readonly__execute_sql", "mcp__codex_apps__supabase_execute_sql"]) {
  ok(column(devTask, "new", undefined, server).denied && !column(devTask, "old", undefined, server).denied, `${server} is fixed to production`);
  ok(!ADVISES_SKIP.test(column(devTask, "new", undefined, server).text), "no skip advice");
}
// A project with no snapshot here keeps the live column check, and is never called a match.
for (const [dir, id] of [[devTask, PROJECTS.staging], [staged, "someotherprojectref"]]) {
  ok(column(dir, "new", id).denied && !column(dir, "old", id).denied, `${id}: the existing check still runs`);
  for (const name of ["new", "old"]) ok(/neither production nor CRX Dev[\s\S]*proves nothing/.test(column(dir, name, id).text), `${id}: said on every answer`);
}
// That holds when the live file cannot be read, and a Dev checkout without one is still Dev.
{
  const liveFile = ".claude/schema-registry.json";
  rmSync(path.join(devTask, liveFile));
  ok(/neither production nor CRX Dev[\s\S]*SKIPPED/.test(column(devTask, "new", "someotherprojectref").text), "an unreadable live file is said too");
  await judgedBy("dev", devTask, "a Dev checkout without the live file", staged);
  rmSync(path.join(devTask, devFile));
  r = run(staged, "status-enum-check.mjs", write(devTask, "UPDATE widgets SET status = 'new_state';"));
  ok(!r.denied && /dev-task\/\.claude\/schema-registry\.dev\.json is missing/.test(r.text), `a Dev checkout without either file: ${r.text}`);
  put(devTask, devFile, devSnapshot);
  put(devTask, liveFile, liveSnapshot);
}

// ── Writes: a table only Dev has counts as real data beside the live ones ──
{
  const tables = (own) => Object.fromEntries([...BUSINESS_TABLES, ...own].map((name) => [name, ["id"]]));
  const live = { columns: tables(["live_only"]) };
  const dev = { _meta: devSnapshot._meta, columns: tables(["dev_only"]), not_null_columns: tables(["dev_only"]) };
  let copies = 0;
  const guard = async (liveFile, devFileText) => {
    const dir = path.join(root, `writes-${copies++}`);
    put(dir, ".claude/hooks/live-testdata-lib.mjs", readFileSync(path.join(REPO, ".claude/hooks/live-testdata-lib.mjs"), "utf8"));
    if (liveFile) put(dir, ".claude/schema-registry.json", liveFile);
    if (devFileText) put(dir, devFile, devFileText);
    const { classifySql } = await import(pathToFileURL(path.join(dir, ".claude/hooks/live-testdata-lib.mjs")).href);
    return (table) => classifySql(`DELETE FROM ${table} WHERE id = 1`).block;
  };
  const both = await guard(live, dev);
  ok(both("dev_only") && both("live_only") && both("invoices"), "Dev-only, live-only and core tables are all real data");
  ok(!both("scratch_notes"), "a name in neither list is still scratch space");
  for (const [what, liveFile, devText] of [
    ["no live list", null, dev], ["a damaged live list", { columns: { a: [] } }, dev],
    ["no Dev list", live, null], ["a corrupt Dev list", live, "{ nope"], ["live's list under Dev's name", live, { ...live, _meta: liveSnapshot._meta }],
    ["a Dev list without the core tables", live, { ...dev, columns: { dev_only: ["id"] } }],
    ["a Dev list that lost a table", live, { ...dev, columns: tables([]) }],
    ["a Dev list that lost a table and its second record", live, { ...dev, columns: tables([]), not_null_columns: {} }],
  ]) {
    const strict = await guard(liveFile, devText);
    ok(strict("scratch_notes") && strict("dev_only") && strict("live_only"), `${what}: every table counts as real`);
    ok(!strict("pg_temp.scratch_notes"), `${what}: a pg_temp table is still scratch space`);
  }
}
// A subfolder of the checkout, as the folder the query came from.
mkdirSync(path.join(solo, "src/lib/deep"), { recursive: true });
ok(run(staged, "sql-column-check.mjs", query("select w.old_col from widgets w", path.join(solo, "src/lib/deep"))).denied, "a Dev subfolder is Dev");
// A migration already in Dev's snapshot excuses nothing; one that is not in it does.
ok(run(solo, "sql-column-check.mjs", query("select w.gone_col from widgets w", solo)).denied, "a column an applied migration added and a later one dropped");
put(solo, "supabase/migrations/20270401000000_late.sql", "ALTER TABLE widgets ADD COLUMN late_col int;");
ok(!run(solo, "sql-column-check.mjs", query("select w.late_col from widgets w", solo)).denied, "a column from a migration not in the snapshot");
ok(!run(solo, "sql-safety.mjs", write(solo, "INSERT INTO widgets (late_col) VALUES (1);")).denied, "an older-stamped pending migration counts for sql-safety too");

// ── Codex reaches the same answer through its adapter, from a subfolder ──
put(solo, ".codex/hooks/codex-hook-adapter.mjs", readFileSync(path.join(REPO, ".codex/hooks/codex-hook-adapter.mjs"), "utf8"));
const codex = (name) => spawnSync(process.execPath, [path.join(solo, ".codex/hooks/codex-hook-adapter.mjs"), ".claude/hooks/status-enum-check.mjs"], {
  input: JSON.stringify(write(solo, `UPDATE widgets SET status = '${name}_state';`)), encoding: "utf8",
  cwd: path.join(solo, "src/lib/deep"), env: scratchHookEnvironment(path.join(solo, "src/lib/deep")),
});
ok(/"deny"/.test(codex("old").stdout) && codex("new").stdout === "" && codex("new").stderr === "", "Codex uses Dev's snapshot");

// ── Session start: stale, fresh, and only what Dev's list leaves out ──
const stale = (dir, cwd = dir) => run(dir, "session-staleness.mjs", {}, cwd).text;
ok(/CRX Dev schema reference[\s\S]*1 migration file[\s\S]*20270401000000_late\.sql/.test(stale(solo)), "a late file below the newest stamp is reported");
ok(/20270401000000_late\.sql/.test(stale(solo, path.join(solo, "src/lib/deep"))), "the same from a subfolder");
ok(/--dev/.test(stale(solo)) && !/BEHIND|invoke \/regen-schema-registry/.test(stale(solo)), "with Dev's refresh steps, not live's");
put(solo, devFile, { ...devSnapshot, _meta: { ...devSnapshot._meta, applied_migration_names: [APPLIED, "20270401000000_late"] } });
ok(!/schema reference|Schema registry/.test(stale(solo)), "fresh once Dev's list holds it");
put(staged, "supabase/migrations/20270601000000_new.sql", "CREATE TABLE t (id int);");
ok(/Schema registry is BEHIND/.test(stale(staged)), "outside Dev the live message is unchanged");

// ── A bad Dev snapshot is loud and never replaced by live ──
const bad = [
  ["missing", null, /is missing/],
  ["corrupt", "{ not json", /cannot be read/],
  ["live's file under Dev's name", liveSnapshot, /not labelled as CRX Dev/],
  ["no source", { ...devSnapshot, _meta: {} }, /not labelled as CRX Dev/],
  ["a bare null", "null", /not labelled as CRX Dev/],
];
for (const [what, content, says] of bad) {
  if (content === null) rmSync(path.join(solo, devFile)); else put(solo, devFile, content);
  const results = await runAll(["new", "old"].flatMap((name) => [
    ...RULES.map(([hook, sql]) => [solo, hook, write(solo, sql(name))]),
    [solo, "sql-column-check.mjs", query(`select w.${name}_col from widgets w`, solo)],
  ]));
  for (const result of results) {
    ok(!result.denied && says.test(result.text) && /live reference was not used/.test(result.text) && !ADVISES_SKIP.test(result.text), `${what}: ${result.text}`);
  }
  ok(says.test(stale(solo)), `${what}: reported at session start`);
  r = run(solo, "sql-safety.mjs", write(solo, "SELECT pg_get_functiondef(1);"));
  ok(r.denied && says.test(r.text), `${what}: rules that need no snapshot still refuse`);
}
// Correctly labelled but damaged: the sound sections still protect.
put(solo, devFile, { ...devSnapshot, sequences: null, generated_columns: "x" });
r = run(solo, "status-enum-check.mjs", write(solo, "UPDATE widgets SET status = 'old_state';"));
ok(r.denied, "incomplete: a sound section still refuses");
r = run(solo, "generated-column-check.mjs", write(solo, "UPDATE widgets SET new_total = 1;"));
ok(!r.denied && /is incomplete \(generated_columns, sequences\)/.test(r.text), "incomplete: the lost section is named");
// One damaged entry costs only itself: every rule still refuses, and damage is never silent.
put(solo, devFile, {
  ...devSnapshot, tables_without_updated_at: [null], generated_columns: [null, { table: 1 }, ...devSnapshot.generated_columns],
  check_constraints: { ...devSnapshot.check_constraints, "a.b": null }, not_null_columns: { ...devSnapshot.not_null_columns, a: { no_default: 1 } },
  columns: { ...devSnapshot.columns, a: "x" },
});
for (const [hook, sql, refusedName] of RULES) {
  r = run(solo, hook, write(solo, sql(refusedName === "own" ? "new" : "old")));
  ok(r.denied && /is incomplete/.test(r.text), `damaged entries: ${hook} still refuses, and names the damage`);
  ok(/is incomplete/.test(run(solo, hook, write(solo, "SELECT 1;")).text), `damaged entries: ${hook} says so`);
}
ok(column(solo, "old").denied && /is incomplete/.test(column(solo, "new").text), "damaged entries: the column check too");
// A damaged list cannot show that something does not exist, or that a migration is pending.
const sqlSafety = (sql) => run(solo, "sql-safety.mjs", write(solo, sql));
put(solo, devFile, { ...devSnapshot, sequences: [7] });
r = sqlSafety("SELECT nextval('new_seq');");
ok(!r.denied && /is incomplete \(sequences\)/.test(r.text), "a damaged sequence list refuses no sequence");
ok(sqlSafety("INSERT INTO widgets (old_col) VALUES (1);").denied, "and costs no other rule");
put(solo, devFile, { ...devSnapshot, _meta: { ...devSnapshot._meta, applied_migration_names: [null] } });
ok(sqlSafety("INSERT INTO widgets (gone_col) VALUES (1);").denied, "a damaged name list excuses no dropped column");
ok(run(solo, "sql-column-check.mjs", query("select w.gone_col from widgets w", solo)).denied, "nor does it for a query");
r = { text: stale(solo) };
ok(/is incomplete \(applied_migration_names\)/.test(r.text) && !/\d+ migration file/.test(r.text), `and session start calls no migration missing: ${r.text}`);
put(solo, devFile, { ...devSnapshot, not_null_columns: { ...devSnapshot.not_null_columns, lost: { no_default: [], with_default: [] } } });
ok(/is incomplete \(columns\)/.test(column(solo, "new").text), "a table that only one section still lists is reported");
for (const values of [[{}], []]) {
  put(solo, devFile, { ...devSnapshot, check_constraints: { "widgets.status": { values } } });
  r = run(solo, "status-enum-check.mjs", write(solo, "UPDATE widgets SET status = 'new_state';"));
  ok(!r.denied && /is incomplete \(check_constraints\)/.test(r.text), "damaged or lost allowed values refuse no status");
}
const unprintable = { toString: 1 };
put(solo, devFile, { ...devSnapshot, _meta: { ...devSnapshot._meta, migrations_high_water: unprintable, generated_at: unprintable } });
r = sqlSafety("INSERT INTO widgets (old_col) VALUES (1);");
ok(r.denied && /is incomplete \(migrations_high_water\)/.test(r.text), "malformed labels stop no check");
put(solo, devFile, { ...devSnapshot, _meta: { ...devSnapshot._meta, generated_from: unprintable } });
ok(/is not labelled as CRX Dev/.test(sqlSafety("SELECT 1;").text), "nor does a malformed source");
// Session start needs only the applied-name list.
for (const [what, damaged] of [
  ["a lost section", { ...devSnapshot, sequences: null }],
  ["no version stamp", { ...devSnapshot, _meta: { ...devSnapshot._meta, migrations_high_water: undefined } }],
]) {
  put(solo, devFile, damaged);
  ok(/is incomplete/.test(stale(solo)) && /20270401000000_late\.sql/.test(stale(solo)), `${what}: reported, and missing migrations still listed`);
}
put(solo, devFile, devSnapshot);

// ── The live freshness lock still holds in Dev, and nothing here clears it ──
const flag = path.join(solo, ".claude/session-state/REGISTRY-STALE.flag");
put(solo, ".claude/session-state/REGISTRY-STALE.flag", { created: "2027-01-02T00:00:00Z" });
r = run(solo, "sql-safety.mjs", write(solo, "SELECT 1;"));
ok(r.denied && /REGISTRY STALE/.test(r.text) && readFileSync(flag, "utf8").includes("created"), "the lock refuses and stays");
rmSync(flag);

// ── History that cannot answer: live checks stay on, and every call says so ──
const undecided = (dir, label) => {
  r = run(dir, "status-enum-check.mjs", write(dir, "UPDATE widgets SET status = 'new_state';"));
  ok(r.denied && /could not show whether this checkout is Dev work/.test(r.text) && !ADVISES_SKIP.test(r.text), `${label}: still checked, and said: ${r.text}`);
  r = run(dir, "status-enum-check.mjs", write(dir, "UPDATE widgets SET status = 'old_state';"));
  ok(!r.denied && /could not show/.test(r.text) && !/staging/.test(r.text), `${label}: an allowed call says it too, and asks for no other branch`);
  ok(/could not show/.test(stale(dir)), `${label}: so does session start`);
};
const shallow = path.join(root, "shallow");
git(root, "clone", "-q", "--depth", "1", "--single-branch", "--branch", "Dev", `file://${hub.replace(/\\/g, "/").replace(/^(?!\/)/, "/")}`, shallow);
install(shallow);
await judgedBy("dev", shallow, "the Dev branch of a shallow clone");
git(shallow, "checkout", "-q", "-b", "claude/shallow");
await judgedBy("dev", shallow, "a shallow task clone");
commit(shallow, "ahead");
await judgedBy("dev", shallow, "a shallow task clone with its own commit");
git(solo, "checkout", "-q", "-f", "-b", "claude/old", beforeSnapshot);
undecided(install(solo), "an older branch in a clone that knows only Dev");
put(solo, "supabase/migrations/20270601000000_new.sql", "CREATE TABLE t (id int);");
mkdirSync(path.join(solo, "src/lib"), { recursive: true });
ok(/Schema registry is BEHIND/.test(stale(solo, path.join(solo, "src/lib"))), "the live check it reports really runs, from a subfolder too");

// ── After staging takes all of Dev, the snapshot commit proves nothing ──
const openDev = tree("open-dev", "origin/Dev");
git(hub, "checkout", "-q", "staging");
git(hub, "merge", "-q", "-X", "theirs", "-m", "staging takes Dev", "Dev");
git(hub, "branch", "-f", "main", "staging");
git(full, "fetch", "-q", "origin");
await judgedBy("live", tree("same-day", "origin/staging"), "a staging task cut right after staging took Dev");
undecided(openDev, "a Dev task whose starting commit staging now has");
const mainOnly = path.join(root, "main-only");
git(root, "clone", "-q", "--single-branch", "--branch", "main", hub, mainOnly);
git(mainOnly, "checkout", "-q", "-b", "claude/main-task");
undecided(install(mainOnly), "a task in a clone that knows only main");
git(mainOnly, "fetch", "-q", "origin", "+refs/heads/Dev:refs/remotes/origin/Dev");
git(mainOnly, "update-ref", "refs/remotes/origin/staging", "origin/main^1");
undecided(mainOnly, "a main task in a clone whose staging is out of date");
git(hub, "checkout", "-q", "Dev");
commit(hub, "newer Dev work");
git(full, "fetch", "-q", "origin");
undecided(openDev, "the same Dev task once Dev has moved on");
await judgedBy("live", tree("later-staging", "origin/staging"), "a staging task after staging took Dev");
const laterDev = tree("later-dev", "origin/Dev");
await judgedBy("dev", laterDev, "a Dev task after staging took Dev");
undecided(install(laterDev, 0), "git out of time");

console.log(`schema-registry-lib: ${pass} passed`);
