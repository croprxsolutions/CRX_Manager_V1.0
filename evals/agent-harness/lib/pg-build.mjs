// Builds the database the "db-*" cases copy: the app's real layout (tables, functions, rules) and none of its business data.
// The replay itself is scripts/smoke/undo-paths/harness.mjs, which the smoke tests keep up to date. Takes a few minutes, once.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { REPO } from "./sandbox.mjs";

export const NAME = "crx-agent-eval-db";
export const docker = (args, input) => spawnSync("docker", args, { input, encoding: "utf8", maxBuffer: 1 << 28, windowsHide: true });

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.env.UNDO_PATHS_CONTAINER = NAME;
  const { buildContainer, psql } = await import(pathToFileURL(path.join(REPO, "scripts/smoke/undo-paths/harness.mjs")).href);
  docker(["rm", "-f", "-v", NAME]);
  buildContainer();
  // The disk is 1 GB of memory: keep the journal small. Then make "app", which can be copied because nothing connects to it.
  for (const s of ["fsync = off", "full_page_writes = off", "max_wal_size = '128MB'", "min_wal_size = '32MB'"]) psql(`alter system set ${s};`, { user: "supabase_admin" });
  psql("select pg_reload_conf();", { user: "supabase_admin" });
  const made = docker(["exec", "-i", NAME, "psql", "-U", "supabase_admin", "-d", "template1", "-X", "-q", "-v", "ON_ERROR_STOP=1"],
    "select pg_terminate_backend(pid) from pg_stat_activity where datname = 'postgres';\ncreate database app template postgres strategy file_copy owner postgres;\nalter database app is_template true allow_connections false;\n");
  if (made.status !== 0) throw new Error(made.stderr);
  console.log("test database ready");
}
