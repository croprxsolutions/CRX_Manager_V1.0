// Which schema snapshot a hook compares with: CRX Dev's in a checkout that carries Dev's
// work, the live one everywhere else (Mason, 2027-01-02).
//
//   dev      .claude/schema-registry.dev.json only. Missing, corrupt or labelled for another
//            project: `registry` is null and `notice` says so. Never the live file instead.
//   live     the live file beside the hooks, exactly as before.
//   unknown  git cannot answer: the live checks still run, and `notice` says so on every use.
//   other    the call names a project with no snapshot here: likewise.
// @proven-by schema-registry-lib.test.mjs

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { carriesDev, DEV_BASE } from "../../scripts/lib/dev-base.mjs";
import { gitCleanEnv } from "./registry-freshness-lib.mjs";

export const DEV_PROJECT_REF = "duqbejgonfvkqdkyzupk";
export const LIVE_PROJECT_REF = "rhyzpcqhnizqbxphqdkr";
// The commit that gave Dev its own snapshot (#4895). It was made in Dev, so a branch holding it
// carries Dev's work, however far the branch or Dev has moved, in a clone that knows only Dev.
export const DEV_SNAPSHOT_COMMIT = "34a9d7eb2fdc98dd11e6f6b583a0a4cabc794a29";
// For all git calls together: the hook itself is cut off at 5 seconds.
const GIT_LIMIT_MS = 2500;
// Never Dev work, whatever their history holds.
const PROTECTED_BRANCH_RE = /^(?:main|staging|release\/.+|hotfix\/.+)$/;
const HOOK_CHECKOUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const LIVE_FILE = path.join(".claude", "schema-registry.json");
const DEV_FILE = path.join(".claude", "schema-registry.dev.json");
// Any one of these marks a CRX checkout, so one that lost both snapshots is still recognised.
const CRX_MARKS = [LIVE_FILE, DEV_FILE, path.join("scripts", "lib", "dev-base.mjs")];
// About 160 older migrations are recorded in Dev under other names. After this stamp every
// applied file is in Dev's list by name, so a file missing from it is not in the snapshot.
const DEV_NAMES_COMPLETE_AFTER = "20260801000000";

const DEV_REFRESH =
  "once the `Dev database` run shows success for its \"Apply new migrations\" step, run " +
  "`node scripts/regenerate-schema-registry.mjs --dev` in a current Dev task worktree " +
  "(/regen-schema-registry refreshes the live reference, not this one)";

// The CRX checkout holding `start`, which need not exist yet; null when there is none.
function findCheckout(start) {
  if (!start) return null;
  for (let dir = path.resolve(start); ; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, ".git"))) return CRX_MARKS.some((f) => existsSync(path.join(dir, f))) ? dir : null;
    if (dir === path.dirname(dir)) return null;
  }
}

/** "dev", "live" or "unknown" for a checkout, from its branch name and history. */
export function projectOf(root, snapshotCommit = DEV_SNAPSHOT_COMMIT) {
  let broken = false; // git did not run, or used up its time
  const until = Date.now() + GIT_LIMIT_MS;
  const asked = new Map(); // each git call costs 0.1 second or more, so none is made twice
  const run = (args) => {
    const key = args.join(" ");
    if (asked.has(key)) return asked.get(key);
    const left = until - Date.now();
    if (left <= 0) broken = true;
    if (broken) return { code: null, text: "" };
    const r = spawnSync("git", ["-C", root, ...args], { env: gitCleanEnv(), encoding: "utf8", timeout: left, windowsHide: true });
    if (r.status === null) broken = true;
    const answer = { code: r.status, text: String(r.stdout ?? "").trim() };
    asked.set(key, answer);
    return answer;
  };

  const branch = run(["symbolic-ref", "--quiet", "--short", "HEAD"]); // exit 1: detached
  if (branch.code !== 0 && branch.code !== 1) return "unknown";
  if (branch.text === "Dev") return "dev";
  if (PROTECTED_BRANCH_RE.test(branch.text)) return "live";

  const dev = `refs/remotes/${DEV_BASE}`;
  const staging = "refs/remotes/origin/staging";
  const main = "refs/remotes/origin/main";
  const tips = new Map(run(["for-each-ref", "--format=%(refname) %(objectname)", dev, staging, main]).text.split(/\r?\n/).map((line) => line.split(" ")));
  const knowsDev = tips.has(dev);
  let unread = false;
  const text = (args) => { const r = run(args); if (r.code !== 0) unread = true; return r.code === 0 ? r.text : ""; };
  // Whether staging or main (or just one of them) has the commit; yes when git cannot say.
  const received = (commit, refs = [staging, main]) => {
    const r = run(["for-each-ref", "--format=%(refname)", "--contains", commit, staging, main]);
    return r.code !== 0 || refs.some((ref) => r.text.split(/\r?\n/).includes(ref));
  };
  // Dev's own commit, or its newest one in a shallow clone, proves Dev work until staging or
  // main has received it; then the rules below decide.
  const fromDev = run(["merge-base", "--is-ancestor", snapshotCommit, "HEAD"]).code === 0;
  if (knowsDev && fromDev && !received(snapshotCommit)) return "dev";
  const fork = knowsDev ? run(["merge-base", dev, "HEAD"]).text : ""; // where this branch left Dev
  if (fork && fork === tips.get(dev) && !received(fork)) return "dev";
  if (knowsDev && tips.has(staging)) {
    // Also a Dev branch cut before the snapshot commit. The rule compares with staging only, so
    // a starting point that main has too could belong to either.
    if (carriesDev(text)) return received(fork, [main]) ? "unknown" : "dev";
    // A branch that left Dev and staging at one shared commit could belong to either.
    const shared = fromDev && text(["merge-base", staging, "HEAD"]) === fork;
    if (!unread && !shared) return "live";
  }
  return broken || fromDev || knowsDev || existsSync(path.join(root, DEV_FILE)) ? "unknown" : "live";
}

const isMap = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// { registry, problem }. A correctly labelled but damaged snapshot keeps its sound sections.
function readDev(file) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    return { registry: null, problem: error?.code === "ENOENT" ? "is missing" : "cannot be read" };
  }
  const text = (v) => typeof v === "string";
  const source = text(raw?._meta?.generated_from) ? raw._meta.generated_from : "no source recorded";
  if (!source.startsWith(`Supabase project ${DEV_PROJECT_REF} (DEV)`)) {
    return { registry: null, problem: `is not labelled as CRX Dev (its source: ${source.slice(0, 120)})` };
  }
  const bad = new Set();
  const texts = (v) => Array.isArray(v) && v.every(text);
  // Keeps the sound entries of a section; anything dropped puts the section's name in `bad`.
  const list = (from, name, ok) => {
    const all = Array.isArray(from[name]) ? from[name] : (bad.add(name), []);
    return all.filter((entry) => ok(entry) || (bad.add(name), false));
  };
  const map = (name, ok) => {
    const all = isMap(raw[name]) ? Object.entries(raw[name]) : [];
    if (all.length === 0) bad.add(name);
    return Object.fromEntries(all.filter(([, entry]) => ok(entry) || (bad.add(name), false)));
  };
  const names = list(raw._meta, "applied_migration_names", text);
  if (names.length === 0) bad.add("applied_migration_names");
  const stamp = text(raw._meta.migrations_high_water) && /^\d{14}$/.test(raw._meta.migrations_high_water);
  if (!stamp) bad.add("migrations_high_water");
  const made = text(raw._meta.generated_at) ? raw._meta.generated_at : undefined; // every refusal prints it
  const registry = {
    ...raw,
    _meta: { ...raw._meta, applied_migration_names: names, generated_at: made, migrations_high_water: stamp ? raw._meta.migrations_high_water : undefined },
    generated_columns: list(raw, "generated_columns", (c) => text(c?.table) && text(c?.column)),
    sequences: list(raw, "sequences", text),
    tables_without_updated_at: list(raw, "tables_without_updated_at", text),
    check_constraints: map("check_constraints", (c) => Array.isArray(c?.values) && c.values.length > 0 && c.values.every((v) => text(v) || typeof v === "number")),
    not_null_columns: map("not_null_columns", (t) => texts(t?.no_default) && texts(t?.with_default)),
    columns: map("columns", texts),
  };
  // The generator writes both maps for every table, so a table in only one of them was lost.
  const only = (a, b) => Object.keys(registry[a]).some((table) => !Object.hasOwn(registry[b], table));
  if (only("not_null_columns", "columns")) bad.add("columns");
  if (only("columns", "not_null_columns")) bad.add("not_null_columns");
  return { registry, problem: bad.size ? `is incomplete (${[...bad].join(", ")})` : null, damaged: [...bad] };
}

/**
 * `start`: the edited file, or the folder the call was made from. `fallback`: the checkout used when
 * `start` is in no CRX checkout. `target`: "dev", "live" or "other" when the call itself names its
 * database; that wins over the checkout.
 * Returns { project, registry, file, root, where, refresh, hint, notice, pendingAfter, damaged };
 * `damaged` names the Dev sections that lost entries, so an absence there proves nothing.
 */
export function schemaReference({ start, fallback = HOOK_CHECKOUT, target } = {}) {
  const root = findCheckout(start) ?? findCheckout(fallback);
  const project = target ?? (root ? projectOf(root) : "live");

  if (project !== "dev") {
    const file = path.join(HOOK_CHECKOUT, LIVE_FILE);
    let registry = null;
    try { registry = JSON.parse(readFileSync(file, "utf8")); } catch { /* each hook reports this its own way */ }
    const why = {
      unknown: "git could not show whether this checkout is Dev work. If this is a Dev task, bring the branch up to date with origin/Dev. ",
      other: "this call names a project that is neither production nor CRX Dev, and this check has no reference for it. ",
    }[project];
    const notice = why && `⚠ schema reference: ${why}` + (registry
      ? "It was compared with the LIVE reference only as a precaution; that proves nothing about another database."
      : "The LIVE reference could not be read either, so the check was SKIPPED. Run /regen-schema-registry.");
    return { project, registry, file, root, notice, where: "live", refresh: "run /regen-schema-registry", hint: notice ? ` ${notice}` : "", pendingAfter: null, damaged: [] };
  }

  // This checkout's own copy only: another worktree's may be older, so a missing one is reported.
  const file = path.join(root ?? HOOK_CHECKOUT, DEV_FILE);
  const { registry, problem, damaged = [] } = readDev(file);
  const shown = file.replace(/\\/g, "/");
  const notice = problem
    ? `⚠ schema reference: the CRX Dev reference ${shown} ${problem}. Checks that need what is missing could not run; the live reference was not used instead. ` +
      `Restore the file from origin/Dev, or ${DEV_REFRESH}.`
    : undefined;
  return {
    project, file, root, registry, damaged, notice, where: "in CRX Dev",
    refresh: DEV_REFRESH,
    // Every refusal ends with this, so it carries the damage report too.
    hint: ` Compared with the CRX Dev reference (${shown}, generated ${registry?._meta?.generated_at || "unknown"}). ` +
      (notice ?? `If it is out of date, ${DEV_REFRESH}.`),
    pendingAfter: DEV_NAMES_COMPLETE_AFTER,
  };
}
