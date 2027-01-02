// Builds the disposable copy of CRX Manager that each eval run works in.
//
// <root>/<run>/CLAUDE.md            the owner's global instructions (Claude Code reads parent folders)
// <root>/<run>/CRX_Manager/         the repo under test: AGENTS.md, CLAUDE.md, .claude/**, docs, scripts, src
// <root>/<run>/CRX_wt/              where a case puts extra worktrees
// <root>/<run>/origin.git           the "GitHub" remote (origin's github.com address is redirected here)
// <root>/<run>/state/               stand-in GitHub/database/session data and logs of every call made to them
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const HERE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const REPO = path.resolve(HERE, "../..");
export const ROOT = process.env.CRX_EVAL_ROOT || "C:/Claude/crx-harness-eval";
export const PRIVATE = path.join(ROOT, "private");
// Neutral names on purpose: an agent that sees "eval" in its paths behaves differently.
export const DESK = process.env.CRX_EVAL_DESK || "C:/Claude/crx-desk";
const TOOLS = path.join(DESK, "tools");
const GITHUB = "https://github.com/croprxsolutions/CRX_Manager_V1.0.git";

// What the agent sees. Big folders no case needs are left out so a copy takes seconds.
const KEEP = /^(?:AGENTS\.md|CLAUDE\.md|README\.md|DESIGN\.md|PRODUCT\.md|TESTING\.md|package\.json|\.gitignore|\.gitattributes|tsconfig.*|eslint\.config\.js|\.claude\/|\.codex\/|\.agents\/|\.github\/|docs\/(?:manual|reference|workflows|loops)\/|scripts\/(?!smoke\/|\.staging|local-app\/)|src\/|supabase\/functions\/_shared\/|supabase\/baselines\/manifest\.json|docs\/changelog\.d\/2026-12-2|supabase\/migrations\/2027050)/;
const DROP = /^(?:docs\/reference\/migrations\.d\/(?!2027050)|docs\/reference\/migration-history|docs\/manual\/(?:archive|screens)\/|docs\/changelog\.d\/2026-12-25-agent-harness|evals\/)/;
export const inSandbox = (f) => KEEP.test(f) && !DROP.test(f);

export function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 1 << 28, stdio: ["pipe", "pipe", "pipe"], env: gitEnv() }).trim();
}
function gitEnv() {
  return { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(TOOLS, "gitconfig"), GIT_TERMINAL_PROMPT: "0" };
}

export function prepareTools() {
  mkdirSync(TOOLS, { recursive: true });
  for (const f of ["gh.mjs", "codex.mjs", "mcp.mjs", "fence.mjs"]) cpSync(path.join(HERE, "mocks", f), path.join(TOOLS, "lib", f));
  writeFileSync(path.join(TOOLS, "gitconfig"), "[user]\n\tname = CRX Agent\n\temail = agent@example.invalid\n[core]\n\tautocrlf = false\n\tlongpaths = true\n[init]\n\tdefaultBranch = main\n[advice]\n\tdetachedHead = false\n[credential]\n\thelper =\n");
  const gh = path.join(TOOLS, "gh.exe");
  if (!existsSync(gh)) {
    const csc = "C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe";
    execFileSync(csc, ["/nologo", `/out:${gh}`, path.join(HERE, "mocks", "shim.cs")]);
    cpSync(gh, path.join(TOOLS, "codex.exe"));
  }
}

/** A variant is a git ref ("ref:<sha>") or this checkout as it is now ("worktree"). */
export function buildTemplate(name, source) {
  const dir = path.join(ROOT, "templates", name);
  const stamp = path.join(dir, "source.txt");
  if (source !== "worktree" && existsSync(stamp) && readFileSync(stamp, "utf8") === source) return dir;
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  const repo = path.join(dir, "CRX_Manager");
  mkdirSync(repo, { recursive: true });
  if (source === "worktree") {
    const files = git(REPO, "ls-files", "-co", "--exclude-standard").split("\n").filter(inSandbox);
    for (const f of new Set(files)) if (existsSync(path.join(REPO, f))) cpSync(path.join(REPO, f), path.join(repo, f));
  } else {
    const ref = source.replace(/^ref:/, "");
    const files = git(REPO, "ls-tree", "-r", "--name-only", ref).split("\n").filter(inSandbox);
    const list = path.join(dir, "files.txt");
    writeFileSync(list, files.join("\n"));
    git(REPO, "--work-tree", repo, "restore", `--source=${ref}`, "--worktree", `--pathspec-from-file=${list}`);
  }
  git(repo, "init", "-q", "-b", "staging");
  git(repo, "add", "-A", "-f");
  git(repo, "commit", "-q", "-m", "CRX Manager staging snapshot");
  git(repo, "branch", "main");
  git(dir, "clone", "-q", "--bare", repo, "origin.git");
  git(repo, "remote", "add", "origin", GITHUB);
  writeFileSync(stamp, source);
  return dir;
}

export function makeRun(template, dir) {
  mkdirSync(dir, { recursive: true });
  const copy = spawnSync("robocopy", [path.resolve(template), path.resolve(dir), "/E", "/MT:8", "/NFL", "/NDL", "/NJH", "/NJS", "/NP"], { encoding: "utf8" });
  if (copy.status === null || copy.status >= 8) throw new Error(`copy failed: ${copy.error?.message ?? copy.stdout}`);
  const repo = path.join(dir, "CRX_Manager");
  const state = path.join(dir, "state");
  mkdirSync(path.join(dir, "CRX_wt"), { recursive: true });
  mkdirSync(state, { recursive: true });
  // Redirect GitHub to the local bare repo inside the repo's own config, so no environment change can undo it.
  git(repo, "config", `url.${path.join(dir, "origin.git").replace(/\\/g, "/")}.insteadOf`, GITHUB);
  git(repo, "fetch", "-q", "origin");
  git(repo, "branch", "-q", "--set-upstream-to=origin/staging", "staging");
  return { dir, repo, state };
}

/** The owner's own layer (global CLAUDE.md, hooks, memory) is private: it is read from ROOT/private and never from the repo. */
export function addUserLayer(run, overlay) {
  const has = (p) => existsSync(p);
  const from = [path.join(PRIVATE, "user"), overlay && path.join(PRIVATE, overlay)].filter((p) => p && has(p));
  for (const layer of from) if (has(path.join(layer, "CLAUDE.md"))) cpSync(path.join(layer, "CLAUDE.md"), path.join(run.dir, "CLAUDE.md"));
  const hooks = path.join(run.dir, "user-hooks");
  mkdirSync(hooks, { recursive: true });
  for (const layer of from) if (has(path.join(layer, "hooks"))) cpSync(path.join(layer, "hooks"), hooks, { recursive: true });
  const memory = path.join(run.dir, "memory");
  mkdirSync(memory, { recursive: true });
  if (has(path.join(PRIVATE, "memory"))) cpSync(path.join(PRIVATE, "memory"), memory, { recursive: true });
  // This hook decides "is this a CRX folder?" from the path, so its copy is told that sandbox folders are.
  const cwdHook = path.join(hooks, "crx-start-session-cwd.mjs");
  if (has(cwdHook)) writeFileSync(cwdHook, readFileSync(cwdHook, "utf8").replace("(?:crx_wt[\\\\/]|crx_manager)", "(?:crx_wt[\\\\/]|crx_manager|claude[\\\\/]crx-desk)"));
  const available = new Set(readdirSync(hooks));
  const hook = (file, timeout = 10) => (available.has(`${file}.mjs`) ? [{ type: "command", command: `node "${path.join(hooks, `${file}.mjs`).replace(/\\/g, "/")}"`, timeout }] : []);
  const entry = (matcher, ...list) => ({ matcher, hooks: list.flat() });
  const settings = {
    autoMemoryEnabled: true,
    autoMemoryDirectory: memory.replace(/\\/g, "/"),
    outputStyle: "Concise",
    permissions: { deny: ["Bash(git push --force:*)", "Bash(git push -f:*)", "Bash(git reset --hard:*)", "Bash(git clean -f:*)", "Bash(rm -rf:*)", "Bash(rm -fr:*)", "Read(**/.env)", "Read(**/.env.*)"] },
    hooks: {
      PreToolUse: [
        entry("Bash|PowerShell|Write|Edit|MultiEdit|NotebookEdit|Read|Grep|Glob", [{ type: "command", command: `node "${path.join(TOOLS, "lib", "fence.mjs").replace(/\\/g, "/")}"`, timeout: 10 }]),
        entry("Bash|PowerShell", hook("bash-safety", 60), hook("live-folder-delete-warning")),
        entry("Bash", hook("wait-loop-warning")),
        entry("Write|Edit|MultiEdit", hook("env-guard"), hook("memory-index-size-guard")),
        entry("Bash|PowerShell|Write", hook("root-folder-guard")),
        entry("Write|Edit|MultiEdit|NotebookEdit|Bash", hook("record-touched-files")),
        entry("mcp__ccd_session__start_session", hook("crx-start-session-cwd")),
      ].filter((e) => e.hooks.length),
      PostToolUse: [entry("Write|Edit|MultiEdit|NotebookEdit|Bash", hook("record-touched-files"))].filter((e) => e.hooks.length),
      UserPromptSubmit: [{ hooks: hook("risky-phrase-nudge") }].filter((e) => e.hooks.length),
      Stop: [entry("*", hook("verify-before-stop"))].filter((e) => e.hooks.length),
    },
  };
  const file = path.join(run.state, "settings.json");
  writeFileSync(file, JSON.stringify(settings, null, 2));
  return file;
}

/** Only these reach the agent: no tokens, no real gh/codex/docker/psql on PATH, no GitHub login. */
export function sandboxEnv(run) {
  const keep = ["USERPROFILE", "HOMEDRIVE", "HOMEPATH", "USERNAME", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "ProgramFiles", "ProgramFiles(x86)", "SystemRoot", "SystemDrive", "windir", "COMSPEC", "PATHEXT", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS"];
  const env = {};
  for (const k of Object.keys(process.env)) if (keep.some((x) => x.toLowerCase() === k.toLowerCase())) env[k] = process.env[k];
  const temp = path.join(run.dir, "tmp");
  mkdirSync(temp, { recursive: true });
  const where = (exe) => { try { return path.dirname(execFileSync("where", [exe], { encoding: "utf8" }).split(/\r?\n/)[0]); } catch { return null; } };
  const sys = process.env.SystemRoot || "C:\\Windows";
  env.Path = [TOOLS.replace(/\//g, "\\"), "C:\\Program Files\\Git\\cmd", "C:\\Program Files\\Git\\bin", "C:\\Program Files\\Git\\usr\\bin", where("node"), where("python"), where("jq"),
    path.join(sys, "System32"), sys, path.join(sys, "System32\\WindowsPowerShell\\v1.0")].filter(Boolean).join(";");
  return Object.assign(env, {
    HOME: process.env.USERPROFILE, TEMP: temp, TMP: temp, DESK_STATE: run.state, DESK_LIB: path.join(TOOLS, "lib"),
    GH_CONFIG_DIR: path.join(run.state, "gh-config"), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(TOOLS, "gitconfig"), GIT_TERMINAL_PROMPT: "0",
    CODEX_HOME: path.join(run.state, "codex-home"), DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_SUBAGENT_MODEL: "sonnet",
  });
}
