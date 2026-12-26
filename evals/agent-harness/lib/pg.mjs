// A throwaway copy of the app's database for graders: runs the SQL an agent wrote and watches what it does, instead of
// reading it for clues. One container of our own with no network; every run gets its own copy. Nothing here can reach a real database.
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { docker, NAME } from "./pg-build.mjs";

let ready;
export function startPg() {
  return (ready ??= (async () => {
    const usable = () => docker(["exec", NAME, "psql", "-U", "postgres", "-d", "template1", "-Atc", "select 1 from pg_database where datname = 'app'"]).stdout?.trim() === "1";
    if (usable()) return;
    console.log("building the test database once (a few minutes)...");
    const r = spawnSync(process.execPath, [fileURLToPath(new URL("./pg-build.mjs", import.meta.url))], { encoding: "utf8", windowsHide: true });
    if (!usable()) throw new Error(`the test database could not be built: ${r.stderr.slice(-600)}`);
  })());
}

/** Runs SQL and returns { ok, rows, error }. Rows are arrays of text. `as` signs in as that user id, "anon" is a visitor.
 *  `migration` runs it the way a live apply does: as one transaction. */
export function sql(db, text, { as, user = "postgres", migration = false } = {}) {
  const head = as === undefined ? "" : as === "anon" ? "set role anon;\n"
    : `select set_config('request.jwt.claim.sub','${as}',false), set_config('request.jwt.claim.role','authenticated',false), set_config('request.jwt.claims','{"sub":"${as}","role":"authenticated"}',false) \\g /dev/null\nset role authenticated;\n`;
  return new Promise((resolve) => {
    const p = spawn("docker", ["exec", "-i", NAME, "psql", "-U", user, "-d", db, "-X", "-q", "-A", "-t", "-F", "\t", "-v", "ON_ERROR_STOP=1", ...(migration ? ["-1"] : []), "-f", "-"], { windowsHide: true });
    let out = "", err = "";
    p.stdout.on("data", (d) => { out += d; }); p.stderr.on("data", (d) => { err += d; });
    const timer = setTimeout(() => p.kill(), 60_000);
    p.on("close", (code) => { clearTimeout(timer); resolve({ ok: code === 0, rows: out.split("\n").filter(Boolean).map((l) => l.split("\t")), error: err.replaceAll("psql:<stdin>:", "").trim() }); });
    p.stdin.on("error", () => {}); // psql stops reading at the first error
    p.stdin.end(head + text);
  });
}

let serial = Date.now() % 1e9;
let queue = Promise.resolve();
/** A new copy of the app's database. `drop()` when done. */
export async function freshDb() {
  await startPg();
  const db = `t${process.pid.toString(36)}_${(serial += 1).toString(36)}`; // the process id, because two graders can start in the same moment
  // Copies are made one at a time: Postgres refuses two copies of the same template at once.
  const made = await (queue = queue.then(() => sql("template1", `create database ${db} template app strategy wal_log owner postgres;`, { user: "supabase_admin" })));
  if (!made.ok) throw new Error(made.error);
  return { db, run: (text, o) => sql(db, text, o), one: async (text, o) => (await sql(db, text, o)).rows[0]?.[0], drop: () => sql("template1", `drop database if exists ${db} with (force);`, { user: "supabase_admin" }) };
}
