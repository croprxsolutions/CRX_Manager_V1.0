#!/usr/bin/env node
// Tests for scripts/run-prod-sql.sh. No database: a fake `supabase` on PATH prints canned output.
// Run: node scripts/run-prod-sql.test.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./run-prod-sql.sh", import.meta.url));
const work = mkdtempSync(join(tmpdir(), "run-prod-sql-test-"));
const bin = join(work, "bin");
mkdirSync(bin);
writeFileSync(join(bin, "supabase"), '#!/usr/bin/env bash\n[ "$1" = "--version" ] && { echo 2.109.1; exit 0; }\ncat "$FAKE_OUT"\nexit "${FAKE_RC:-0}"\n');
chmodSync(join(bin, "supabase"), 0o755);

let pass = 0;
const sha = (t) => createHash("sha256").update(t).digest("hex");
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(SUPABASE_|PG|DATABASE_URL)/i.test(k)));

function run(mode, name, text, fake = {}) {
  const dir = mkdtempSync(join(work, "case-"));
  writeFileSync(join(dir, name), text);
  if (fake.out !== undefined) writeFileSync(join(dir, "fake.out"), fake.out);
  const r = spawnSync("bash", [script, mode, name, sha(text)], {
    cwd: dir,
    encoding: "utf8",
    env: { ...cleanEnv, PATH: bin + delimiter + process.env.PATH, CRX_REPO: work, LOCAL_DB_URL: "postgresql://u:p@127.0.0.1:5432/db", FAKE_OUT: join(dir, "fake.out"), FAKE_RC: String(fake.rc ?? 0) },
  });
  return { ...r, dir, out: r.stdout + r.stderr };
}

const dry = (body) => `do $$ begin\n${body}\nraise exception 'ONE_TIME_DRY_RUN_OK: {}';\nend $$;\n`;
const expectRefused = (label, body, word) => {
  const r = run("local-dryrun", "d.sql", dry(body));
  assert.equal(r.status, 3, `${label}: exit 3, got ${r.status}: ${r.out}`);
  assert.match(r.out, new RegExp(`REFUSED.*${word}`, "s"), label);
  pass++;
};

// HIGH 1 (Terra round 3): a dry run must not be able to commit through another connection, even by building the name.
expectRefused("dblink by name", "perform dblink_exec('x','insert');", "banned word");
expectRefused("dblink built from pieces", "perform ('d' || 'blink_exec');", "banned word");
expectRefused("dynamic execute", "execute 'select 1';", "banned word");
expectRefused("format builds a command", "perform format('%s','x');", "banned word");
expectRefused("pg_cron schedule", "perform cron.schedule('x','* * * * *','select 1');", "banned word");
expectRefused("network call", "perform net.http_post('http://x');", "banned word");
expectRefused("unicode-escaped identifier", 'perform U&"d\\0062link_exec"(1);', "banned word");
expectRefused("commit", "commit;", "banned word");
// Terra round 4: sequences do not roll back, so a dry run must not touch them.
expectRefused("setval", "perform setval('invoice_number_seq', 100);", "banned word");
expectRefused("nextval", "perform nextval('s');", "banned word");

// Terra round 5: nontransactional functions (server files, large objects) are not on the allow-list, so they cannot be called.
const expectNotAllowed = (label, body) => {
  const r = run("local-dryrun", "d.sql", dry(body));
  assert.equal(r.status, 3, `${label}: ${r.out}`);
  assert.match(r.out, /allow-list/, label);
  pass++;
};
expectNotAllowed("lo_export", "perform lo_export(123, '/tmp/x');");
expectNotAllowed("unlisted app function", "perform create_customer(1);");
expectNotAllowed("function in FROM", "insert into t select * from lo_export(1,'x');");
expectNotAllowed("comment markers inside strings hide a call (Terra r9)", "perform length('/*') + lo_export(123, '/tmp/x') + length('*/');");
expectNotAllowed("line comment opener inside a string hides a call", "perform length('--') + lo_export(123, 'x');");
expectNotAllowed("schema-qualified never-allowed name listed (Terra r10)", "-- ONE_TIME_ALLOW: pg_catalog.lo_export\nperform pg_catalog.lo_export(123, '/tmp/x');");
expectNotAllowed("never-allowed name even when listed", "-- ONE_TIME_ALLOW: lo_export\nperform lo_export(123, '/tmp/x');");
const listed = run("local-dryrun", "d.sql", dry("-- ONE_TIME_ALLOW: create_customer\nperform create_customer(1);"), { out: `{"_tag":"Error","error":{"code":"X","message":"failed to execute query: error: ONE_TIME_DRY_RUN_OK: {}"}}\n`, rc: 1 });
assert.equal(listed.status, 0, `a function named on the reviewed ALLOW line is accepted: ${listed.out}`); pass++;
const tableOk = run("local-dryrun", "d.sql", dry("create temp table t(x numeric(10,2));\ninsert into t (x) values (round(1.234, 2));"), { out: `{"_tag":"Error","error":{"code":"X","message":"failed to execute query: error: ONE_TIME_DRY_RUN_OK: {}"}}\n`, rc: 1 });
assert.equal(tableOk.status, 0, `plain DML passes: ${tableOk.out}`); pass++;

// Terra round 6: the block must reach the sentinel; an early return or a handler that catches it would commit.
const expectNoEscape = (label, body) => {
  const r = run("local-dryrun", "d.sql", dry(body));
  assert.equal(r.status, 3, `${label}: ${r.out}`);
  assert.match(r.out, /return, labels and exception handlers/, label);
  pass++;
};
expectNoEscape("early formatted raise exception forging the sentinel (Terra r12)", "raise exception 'ONE_TIME_DRY_%', 'RUN_OK: {}';");
expectNoEscape("early return","insert into t (x) values (1);\nreturn;");
expectNoEscape("handler catches the sentinel", "begin\ninsert into t (x) values (1);\nexception when others then null;\nend;");
expectNoEscape("exit outer block by label", "<<outer>>\nbegin\nexit outer;\nend;");

const okDry = dry("create temp table t(x int);");
const good = `{"_tag":"Error","error":{"code":"LegacyDbQueryExecError","message":"failed to execute query: error: ONE_TIME_DRY_RUN_OK: {}"}}\n`;
let r = run("local-dryrun", "d.sql", okDry, { out: good, rc: 1 });
assert.equal(r.status, 0, r.out); pass++;
assert.match(r.out, /DRY RUN OK/); pass++;

// HIGH 2: the sentinel text in a notice, then an unrelated failure, is not a rolled-back dry run.
const noticeThenBoom = `NOTICE: error: ONE_TIME_DRY_RUN_OK: x\n{"_tag":"Error","error":{"code":"X","message":"failed to execute query: error: boom"}}\n`;
r = run("local-dryrun", "d.sql", okDry, { out: noticeThenBoom, rc: 1 });
assert.equal(r.status, 5, r.out); pass++;
assert.match(r.out, /DRY RUN NOT OK/); pass++;

// Another error that merely quotes the sentinel text (split-literal cast) is not the sentinel.
const quoted = `{"_tag":"Error","error":{"code":"X","message":"failed to execute query: error: invalid input syntax for type integer: \\"error: ONE_TIME_DRY_RUN_OK: \\""}}
`;
r = run("local-dryrun", "d.sql", okDry, { out: quoted, rc: 1 });
assert.equal(r.status, 5, r.out); pass++;
// Sentinel only in a notice and the error message itself is something else: not OK even with one occurrence.
const onlyNotice = `NOTICE: error: ONE_TIME_DRY_RUN_OK: x\n{"_tag":"Error","error":{"code":"X","message":"permission denied"}}\n`;
r = run("local-dryrun", "d.sql", okDry, { out: onlyNotice, rc: 1 });
assert.equal(r.status, 5, r.out); pass++;

// A dry run that did not fail at all (nothing rolled back) is not OK.
r = run("local-dryrun", "d.sql", okDry, { out: "{}\n", rc: 0 });
assert.equal(r.status, 5, r.out); pass++;

// Terra round 4: reconcile is read-only. A data-modifying CTE, a sequence call or any unlisted function is refused before sending.
const verdictOut = `{"rows":[{"verdict":"COMMITTED"}]}
`;
const rec = (sql, fake) => run("local-reconcile", "c.sql", sql, fake);
{
  const hide = rec("select '/*' as a, setval('s', 100), '*/' as b, 'COMMITTED' as verdict;", { out: verdictOut, rc: 0 });
  assert.equal(hide.status, 3, hide.out); pass++;
}
for (const [label, sql] of [
  ["data-modifying CTE", "with u as (update t set x = 1 returning 1) select 'COMMITTED' as verdict from u"],
  ["sequence call", "select nextval('s'), 'COMMITTED' as verdict"],
  ["unlisted function", "select some_mutating_rpc() as verdict"],
  ["two statements", "select 'COMMITTED' as verdict; delete from t"],
  ["quoted function name", 'select "some_fn"() as verdict'],
]) {
  r = rec(sql, { out: verdictOut });
  assert.equal(r.status, 3, `${label}: ${r.out}`); pass++;
  assert.match(r.out, /not a plain read-only query/, label); pass++;
}
r = rec("select case when count(*) = 3 then 'COMMITTED' else 'NOT_YET' end as verdict from t;", { out: verdictOut });
assert.equal(r.status, 0, r.out); pass++;
assert.match(r.out, /VERDICT COMMITTED/); pass++;

// Codex App P1s on #3198: strings must not hide code from the checks. Each case below is refused before anything is sent.
const okNotice = `{"_tag":"Error","error":{"code":"X","message":"failed to execute query: error: ONE_TIME_DRY_RUN_OK: {}"}}\n`;
const expectBlocked = (label, body, word) => {
  const r = run("local-dryrun", "d.sql", dry(body), { out: okNotice, rc: 1 });
  assert.equal(r.status, 3, `${label}: ${r.out}`);
  assert.match(r.out, new RegExp(`REFUSED.*(${word}|banned word)`, "s"), label);
  pass++;
};
expectBlocked("escape string hides a file call (E'')", "perform E'\'', lo_export(1, 'x'), '';", "allow-list");
expectBlocked("lowercase escape string", "perform e'a', 1;", "allow-list");
expectBlocked("backslash in a dry run", "perform 'a\\b';", "allow-list");
expectBlocked("routine created with a hidden body (dry run)", "-- ONE_TIME_ALLOW: f\ncreate or replace function f() returns int language sql as 'select lo_export(1,''/tmp/x'')';", "allow-list");
expectBlocked("routine created with a hidden body, no replace", "-- ONE_TIME_ALLOW: f\ncreate function f() returns int language sql as 'select lo_export(1,''/tmp/x'')';", "allow-list");
expectBlocked("procedure created", "create procedure p() language sql as 'select 1';", "allow-list");
expectBlocked("trigger created", "create trigger tg before insert on t for each row execute function f();", "banned word|allow-list");
expectBlocked("nested DO block", "do $x$ begin perform 1; end $x$;", "allow-list");
expectBlocked("comment opener inside a multi-line string", "perform 'a\n-- b\n', lo_export(1, 'x');", "allow-list");
for (const [label, sql] of [
  ["line comment opener inside a string", "select 'a -- b', nextval('s'), 'COMMITTED' as verdict"],
  ["block comment opener inside a string", "select 'a /* b', nextval('s'), 'x */' as c, 'COMMITTED' as verdict"],
  ["escape string", "select E'\'', nextval('s'), '' as c, 'COMMITTED' as verdict"],
  ["create function", "select 1 as a, 'COMMITTED' as verdict where create_x()"],
]) {
  const x = rec(sql, { out: verdictOut });
  assert.equal(x.status, 3, `${label}: ${x.out}`); pass++;
}

// Security review on ef19571ce: dollar-quoted strings re-pair the quotes; nothing may come before the DO block.
const rawDry = (text, label, ok = false) => {
  const r = run("local-dryrun", "d.sql", text, { out: okNotice, rc: 1 });
  assert.equal(r.status, ok ? 0 : 3, `${label}: ${r.out}`);
  if (!ok) assert.match(r.out, /REFUSED.*allow-list/s, label);
  pass++;
};
const tail = "raise exception 'ONE_TIME_DRY_RUN_OK: {}';\nend $o$;\n";
rawDry("do $o$ begin\nperform $q$'$q$, lo_export(1,'x'), $q$'$q$;\n" + tail, "dollar-quoted quote hides a call ($q$)");
rawDry("do $o$ begin\nperform $$'$$, lo_export(1,'x'), $$'$$;\n" + tail, "$$ string inside do $o$");
rawDry("do $o$ begin\nperform $q$'$q$, \"lo_export\"(1), $q$'$q$;\n" + tail, "quoted name hidden by a dollar string");
rawDry("select lo_export(1,'x');\n" + dry("select 1;"), "statement before the DO block");
rawDry("-- a note\n\nselect 1;\n" + dry("select 1;"), "statement after a comment, before the DO block");
rawDry("-- reviewed note\ndo $o$ begin\ncreate temp table t(x int);\n" + tail, "plain valid dry run with a custom tag and a leading comment", true);

// MED: the run folder is owner-only (POSIX only; Windows has no mode bits).
r = run("local-dryrun", "d.sql", okDry, { out: good, rc: 1 });
if (process.platform !== "win32") { assert.equal(statSync(join(r.dir, "runs")).mode & 0o077, 0, "runs/ is owner-only"); pass++; }

console.log(`run-prod-sql.test.mjs: ${pass} checks passed`);
