// Builds a child-process environment for hook tests that run from a scratch
// project directory. Git hooks inherit GIT_* values from their parent Git
// process; those repository-local values would otherwise make a scratch hook
// resolve the parent checkout despite its cwd and CLAUDE_PROJECT_DIR.

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Copies the named hooks into a scratch project, with what every schema-aware hook imports.
export function copyHooks(projectDir, hooks) {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const shared = ["schema-registry-lib.mjs", "registry-freshness-lib.mjs"];
  for (const file of [...[...shared, ...hooks].map((name) => `.claude/hooks/${name}`), "scripts/lib/dev-base.mjs"]) {
    mkdirSync(path.dirname(path.join(projectDir, file)), { recursive: true });
    copyFileSync(path.join(repo, file), path.join(projectDir, file));
  }
}

const LOCAL_ENV_FALLBACK = [
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_CONFIG",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
  "GIT_OBJECT_DIRECTORY",
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_GRAFT_FILE",
  "GIT_INDEX_FILE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_REPLACE_REF_BASE",
  "GIT_PREFIX",
  "GIT_SHALLOW_FILE",
  "GIT_COMMON_DIR",
];

export function gitLocalEnvironmentNames() {
  const result = spawnSync("git", ["rev-parse", "--local-env-vars"], {
    encoding: "utf8",
  });
  if (result.status !== 0) return LOCAL_ENV_FALLBACK;

  const names = result.stdout
    .split(/\r?\n/)
    .map((name) => name.trim())
    .filter(Boolean);
  return names.length > 0 ? names : LOCAL_ENV_FALLBACK;
}

const LOCAL_GIT_ENV_NAMES = gitLocalEnvironmentNames();
const INDEXED_CONFIG_ENV_RE = /^GIT_CONFIG_(?:KEY|VALUE)_\d+$/;

export function scratchHookEnvironment(projectDir, inheritedEnv = process.env) {
  const env = { ...inheritedEnv };

  for (const name of LOCAL_GIT_ENV_NAMES) delete env[name];
  // GIT_CONFIG_COUNT is repository-local; its indexed key/value payload is
  // separate variables, so Git does not list each numbered name above.
  for (const name of Object.keys(env)) {
    if (INDEXED_CONFIG_ENV_RE.test(name)) delete env[name];
  }

  env.CLAUDE_PROJECT_DIR = projectDir;
  return env;
}

// Runs `run` while Git logs every command it starts, and returns each command with
// the settings it really received. `inherited` stands in for the caller's shell.
// `run` must be synchronous. An unusable log throws, so a test cannot pass on an empty list.
export function gitCommandsSeen(run, { logFile, settings, inherited = {} }) {
  if (!path.isAbsolute(logFile) || existsSync(logFile)) throw new Error(`gitCommandsSeen needs a new file with a full path: ${logFile}`);
  const changed = {
    ...Object.fromEntries(settings.map((name) => [name, undefined])),
    ...inherited,
    GIT_TRACE2_EVENT: logFile,
    GIT_TRACE2_ENV_VARS: settings.join(","),
  };
  const before = Object.fromEntries(Object.keys(changed).map((name) => [name, process.env[name]]));
  const setAll = (values) => {
    for (const [name, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
  let result;
  setAll(changed);
  try { result = run(); } finally { setAll(before); }
  const commands = new Map();
  for (const line of existsSync(logFile) ? readFileSync(logFile, "utf8").split("\n") : []) {
    if (!line) continue;
    const event = JSON.parse(line);
    if (event.event === "start") commands.set(event.sid, { args: event.argv.slice(1), received: {} });
    if (event.event === "def_param" && settings.includes(event.param)) {
      const command = commands.get(event.sid);
      if (!command) throw new Error(`Git's log gives a setting for a command it never started: ${line}`);
      command.received[event.param] = event.value;
    }
  }
  if (commands.size === 0) throw new Error("Git logged no command, so there is nothing to check");
  return { result, commands: [...commands.values()] };
}
