// Shared dangerous-command pattern table for bash-safety.mjs (Bash|PowerShell
// PreToolUse) AND mcp-tool-guard.mjs (Desktop Commander start_process /
// interact_with_process PreToolUse). Single source of truth so a fix landed in
// one hook is a fix landed in both — Desktop Commander's process tools can run
// the exact same shell commands bash-safety.mjs was built to catch, and until
// this file existed, routing a command through Desktop Commander instead of the
// Bash tool silently skipped every one of these checks (2026-07-13 audit finding).
//
// Behavior of the checks below is UNCHANGED from the original inline bash-safety.mjs
// table — this is a pure extraction, plus one net-new pattern (shell-redirect writes
// to .env, explicitly called for by the audit) and the npm-script-indirection helpers.
// 2026-10-18: the retired maintenance-producer by-name rule was removed (Mason).
// The producer (scripts/apply-live-testdata-maintenance-20260812.mjs) was retired
// unapplied and deleted on 2026-09-05, never touched the live database, and the
// rule had come to refuse only reads that named it (`grep`, `git log -- <path>`).

import { readFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { expandNestedCommands } from "./codex-push-lib.mjs";

// computedJavaScriptScriptArgument (below) recognises a JavaScript runtime whose
// SCRIPT argument cannot be read from the text (`node "$F"`). Nothing refuses on
// it since 2026-10-02; it stays exported with its tests as a parser utility.

// A shell escape that splits a WORD (`n^ode`, `n\`ode`, `n\\ode`) is the runtime's
// name once the shell has run; a bash backslash or PowerShell backtick before a
// newline joins the next line (a cmd caret is deliberately NOT joined: in
// PowerShell `^` ends nothing, so the next line is a new statement). Nothing
// else is normalized, so `$(`, `!x!`, `%x%`, a glob, or a bare backtick
// substitution stays visible to the computed-token test below.
function wordEscapeView(text) {
  return String(text || "")
    .replace(/[\\`]\r?\n/g, " ")
    .replace(/([A-Za-z])\^([A-Za-z])/g, "$1$2")
    .replace(/([A-Za-z])`([A-Za-z])/g, "$1$2")
    .replace(/([A-Za-z])\\([A-Za-z])/g, "$1$2");
}
const JS_RUNTIME_NAMES = new Set(["node", "nodejs", "bun", "deno"]);
// A segment is inspected only when its HEAD word executes what follows: the
// runtime itself, a shell that will parse its argument as a command line, or a
// transparent launcher that runs its trailing argv. Any other head — `echo`,
// `rg`, `git commit -m`, `Write-Output` — makes a later `node "$F"` data, which
// is what the old classifier's invocation-position rule established and what
// the quoted-data cases below pin.
const SEGMENT_HEADS_THAT_EXECUTE = new Set([
  "command", "exec", "env", "nohup", "nice", "ionice", "timeout", "setsid", "stdbuf", "sudo", "doas", "xargs", "parallel", "time",
  "bash", "sh", "dash", "zsh", "ksh", "fish", "pwsh", "powershell", "cmd",
  // Transparent launchers: each runs its trailing argv, so `start /b node "$F"`,
  // `wsl --exec node "$F"`, `winpty node "$F"`, `runuser -u u -- node "$F"`,
  // `su -c 'node "$F"' u`, and `flock lock node "$F"` are launches, not data
  // (CodeRabbit, PR #619).
  "start", "wsl", "winpty", "runuser", "su", "flock",
]);
// A redirection glued to the runtime's name (`node</dev/null "$F"`) is still a
// launch of Node, so `<` and `>` end the name exactly as whitespace does
// (Codex App P2, PR #619). A PATH-QUALIFIED name is the same launch:
// `/usr/bin/node "$F"`, `./node "$F"`, `C:\tools\node.exe "$F"`. `segmentHead`
// already strips the directory, so without the optional prefix here the head
// check passed and this scan then found no runtime and skipped the segment —
// the launch was allowed (CodeRabbit, PR #619; first raised by Sol in round 1).
const JS_RUNTIME_TOKEN_RE = /(?:^|[\s;&|(){}"'`@])(?:[^\s;&|(){}"'`@<>]*[\\/])?(?:node|nodejs|bun|deno)(?:\.exe)?["']?(?=[\s<>]|$)/i;
// Shell expansion, substitution, glob, brace, and PowerShell sub-expression
// starts — a token carrying one names a file only at run time.
const COMPUTED_TOKEN_RE = /[$%!`*?\[\]{}(]/;
const INLINE_CODE_OPTION_RE = /^-(?:-eval|-print|-interactive|[A-Za-z]*[epi][A-Za-z]*)(?:=|$)/;
// Options whose VALUE is a file Node loads before the script runs. A computed
// value here is a computed script.
const VALUE_OPTION_RE = /^(?:-r|--require|--import|--preload|--loader|--experimental-loader|--conditions|-C)$/;
// A redirection word: `<x`, `>x`, `2>x`, `>&2`, or a bare operator whose target
// is the next word (`> out`).
const REDIRECTION_WORD_RE = /^\d*[<>]+/;
const BARE_REDIRECTION_OPERATOR_RE = /^\d*[<>]+$/;
function quotedWord(text) {
  return /^"[^"]*"$|^'[^']*'$/.test(text);
}
// Split a command line into the segments a shell would run, honouring quotes:
// a `;`, `&`, `|`, or newline inside quotes is data, so
// `rg -n 'foo | node "$F"' docs` is one segment headed by `rg`, and
// `bash -c 'echo a; node "$F"'` is one segment headed by `bash` (Codex App P2,
// PR #619). A backslash escapes the next character outside single quotes. An
// unterminated quote swallows the rest of the line, which is what the shell
// would refuse to run at all.
// `segments.separators[i]` is the character that ended segment i.
export function splitShellSegments(text) {
  const segments = [];
  const separators = [];
  segments.separators = separators;
  let current = "";
  let quote = null;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote) {
      if (char === "\\" && quote === '"' && index + 1 < text.length) {
        current += char + text[index + 1];
        index += 1;
        continue;
      }
      if (char === quote) quote = null;
      current += char;
      continue;
    }
    if (char === "\\" && index + 1 < text.length) {
      current += char + text[index + 1];
      index += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    // `>&2`, `2>&1`, `<&0`, and `&>file` are redirections; every other `&`
    // (including both halves of `&&`) ends a segment.
    const redirectionAmpersand = char === "&"
      && (text[index - 1] === ">" || text[index - 1] === "<" || text[index + 1] === ">");
    if ((char === "&" && !redirectionAmpersand) || char === ";" || char === "|" || char === "\r" || char === "\n") {
      separators.push(char);
      segments.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  segments.push(current);
  return segments;
}
// Split one segment into the WORDS a shell would pass, honouring quotes: a
// quoted redirection target with whitespace (`node > "out file" "$F"`) is one
// word, so skipping the target cannot leave half of it (`file"`) looking like a
// literal script (Codex App P2 on 939c2d3cf, PR #619). Quotes stay in the word;
// a backslash outside single quotes keeps its next character in the word.
export function splitShellWords(text) {
  const words = [];
  let current = "";
  let quote = null;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote) {
      if (char === "\\" && quote === '"' && index + 1 < text.length) {
        current += char + text[index + 1];
        index += 1;
        continue;
      }
      if (char === quote) quote = null;
      current += char;
      continue;
    }
    if (char === "\\" && index + 1 < text.length) {
      current += char + text[index + 1];
      index += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    if (/\s/.test(char)) {
      if (current) words.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  if (current) words.push(current);
  return words;
}
function segmentHead(segment) {
  const words = splitShellWords(segment.replace(/^[\s({@&]+/, ""));
  let index = 0;
  // Leading assignments (`F=x node …`) and redirections (`</dev/null node …`,
  // `> "out file" node …`) precede the head word without changing it; a bare
  // operator's target is the next whole word.
  while (index < words.length) {
    const word = words[index];
    if (!/^[A-Za-z_]\w*=/.test(word) && !REDIRECTION_WORD_RE.test(word)) break;
    index += BARE_REDIRECTION_OPERATOR_RE.test(word) ? 2 : 1;
  }
  const token = (/^[^<>]+/.exec(words[index] || "") || [""])[0];
  return token.replace(/^\$?["']+|["']+$/g, "").split(/[\\/]/).pop().replace(/\.exe$/i, "").toLowerCase();
}
// `wordEscapeView` strips a backslash between two letters so `n\o\d\e` cannot
// hide the name — but that same strip turns `C:\tools\node.exe` into
// `C:toolsnode.exe`, which has no path separator left for either the head scan
// or the runtime regex to cut on, so a Windows path-qualified launch was
// allowed. Scanning the RAW command as well can only ADD denials, never remove
// one, so each view catches what the other's normalisation destroys
// (CodeRabbit, PR #619).
export function computedJavaScriptScriptArgument(command) {
  return scanForComputedScript(wordEscapeView(command)) || scanForComputedScript(String(command || ""));
}
function scanForComputedScript(view) {
  for (const segment of splitShellSegments(view)) {
    const head = segmentHead(segment);
    if (!JS_RUNTIME_NAMES.has(head) && !SEGMENT_HEADS_THAT_EXECUTE.has(head)) continue;
    // EVERY occurrence of a runtime name, not just the first. An earlier
    // occurrence can be an option's VALUE rather than the launch: in
    // `env -u node node "$F"` the first `node` is the variable being unset, and
    // stopping there read the real launch as a literal script and allowed it
    // (gpt-5.6-sol round 1, PR #619 — reported, recorded as addressed, and still
    // open two rounds later).
    const matcher = new RegExp(JS_RUNTIME_TOKEN_RE.source, "gi");
    let match;
    while ((match = matcher.exec(segment)) !== null) {
      if (computedScriptAfterRuntime(segment, match)) return true;
      if (matcher.lastIndex <= match.index) matcher.lastIndex = match.index + 1;
    }
  }
  return false;
}
// Walk the words after ONE occurrence of a runtime name and report whether the
// script argument they lead to is computed.
function computedScriptAfterRuntime(segment, match) {
  const bunOrDeno = /bun|deno/i.test(match[0]);
  const tokens = splitShellWords(segment.slice(match.index + match[0].length));
  for (let index = 0; index < tokens.length; index += 1) {
    const raw = tokens[index];
    const token = raw.replace(/^["']+|["']+$/g, "");
    if (!token || token === "--") continue;
    if (BARE_REDIRECTION_OPERATOR_RE.test(token)) {
      // `node > out "$F"`: the next word is the redirection's target, not the script.
      index += 1;
      continue;
    }
    if (REDIRECTION_WORD_RE.test(token)) continue;
    if (token === "-" || INLINE_CODE_OPTION_RE.test(token)) break;
    if (token.startsWith("-")) {
      const separator = token.indexOf("=");
      const name = separator === -1 ? token : token.slice(0, separator);
      const inlineValue = separator === -1 ? "" : raw.replace(/^["']+/, "").slice(separator + 1);
      // A computed option NAME (`--$OPT`) may be anything at run time.
      if (COMPUTED_TOKEN_RE.test(name)) return true;
      if (VALUE_OPTION_RE.test(name)) {
        const value = separator === -1 ? (tokens[index + 1] || "") : inlineValue;
        if (COMPUTED_TOKEN_RE.test(value.replace(/^["']+|["']+$/g, ""))) return true;
        if (separator === -1) index += 1;
        continue;
      }
      // Any other option keeps the parser moving toward the script argument
      // (`node --title="$TITLE" scripts/safe.mjs`; Codex App P2, PR #619) —
      // but only while its computed value is QUOTED. An unquoted expansion
      // (`--title=$X`, `--title=%X%`) can word-split into a script argument
      // the rule never read, so it is still a computed script.
      if (COMPUTED_TOKEN_RE.test(inlineValue) && !quotedWord(inlineValue) && !quotedWord(raw)) return true;
      continue;
    }
    if (bunOrDeno && /^(?:run|serve|task|x)$/i.test(token)) continue;
    if (COMPUTED_TOKEN_RE.test(token)) return true;
    break;
  }
  return false;
}

// The skip-hooks flag anywhere in the command, with quotes and backslashes
// dropped first as the shell drops them (`--no-verify""`, `--no-ver""ify`).
// One exception (2026-11-30 retro, Mason): inside a `grep` with no command
// substitution, a single-quoted pattern that holds the text after other
// characters is literal search text, never the flag, so it is set aside. Only
// when everything outside single quotes is plain text (one line; no `$ " \ #`,
// backtick or bracket): then the quote boundaries have one reading, and a
// comment, `$'…'` or escaped quote cannot fold another command into the grep
// (Codex P1 x2 on PR #2803).
const NO_VERIFY = "--no-verify";
const PLAIN_OUTSIDE_QUOTES = /^[A-Za-z0-9_ \t./:=,+@~|;&>*-]*$/;
function usesNoVerify(text) {
  const exemptable = PLAIN_OUTSIDE_QUOTES.test(text.replace(/'[^']*'/g, ""));
  const kept = splitShellSegments(text).map((segment) => (
    // plainReaderSegment: the same span reads as literal in PowerShell and
    // cmd.exe too, which share this check (Codex P1 on 2df3c8663).
    exemptable && segmentHead(segment) === "grep" && plainReaderSegment(segment)
      ? segment.replace(/'([^']*)'/g, (span, body) => (body.includes(NO_VERIFY) && !body.startsWith(NO_VERIFY) ? "''" : span))
      : segment
  )).join("\n");
  return /--no-verify\b/.test(kept.replace(/["'\\]/g, ""));
}

// Ordered [pattern, reason] checks. First match wins. Verbatim from the
// original bash-safety.mjs inline table (2026-07 extraction), plus one addition
// marked below.
export const DANGEROUS_CMD_CHECKS = [
  [/(?:^|[\r\n;&|])\s*(?:(?:export|set|setx)\s+|env(?:\s+(?:-\S+|[A-Za-z_]\w*=\S+))*\s+)?(?:[A-Za-z_]\w*=\S+\s+)*NODE_OPTIONS\s*=|\bnode(?:\.exe)?\b[^\r\n;&|]*(?:--require(?:=|\s)|(?:^|\s)-r(?:\s|\S)|--import(?:=|\s)|--(?:experimental-)?loader(?:=|\s))/i, "Blocked Node pre-execution loading. NODE_OPTIONS, require/import, and loader hooks can run code before a reviewed script's own safety checks."],
  // PowerShell and .NET spellings of the same pre-execution loading. They lived
  // in the removed opaque-invocation classifier and are kept because they are
  // SPECIFIC, not because they are opaque. Anchored to a statement start so the
  // same text quoted as search data (`rg -n 'Set-Item Env:NODE_OPTIONS' docs`)
  // stays a read.
  [/(?:^|[;&|(){}\r\n])\s*(?:set-item|si|new-item|ni|set-content|sc|add-content|ac|clear-item|cli|remove-item|ri)\s+[^\r\n;&|]*\benv:\\?node_options\b/i, "Blocked NODE_OPTIONS mutation through a PowerShell item cmdlet. NODE_OPTIONS can run code before a reviewed script's own safety checks."],
  // `${env:NODE_OPTIONS} = …` is the braced spelling of the same assignment and
  // is valid PowerShell (CodeRabbit, PR #619).
  [/(?:^|[;&|(){}\r\n])\s*\$(?:env:node_options|\{\s*env:node_options\s*\})\s*\+?=/i, "Blocked assignment to $env:NODE_OPTIONS. NODE_OPTIONS can run code before a reviewed script's own safety checks."],
  [/(?:^|[;&|(){}\r\n])\s*\[(?:System\.)?Environment\]::SetEnvironmentVariable\s*\(\s*['"]node_options['"]/i, "Blocked .NET mutation of NODE_OPTIONS. NODE_OPTIONS can run code before a reviewed script's own safety checks."],
  [/\bgit\b[^\r\n;&|]*\bpush\b[^\r\n;&|]*(?:--force(?:-with-lease)?(?:=\S+)?\b|--force-if-includes\b|(?:^|\s)-[A-Za-z]*f[A-Za-z]*\b|(?:^|\s)\+\S+)/, "Blocked force push. Force pushing any branch requires Mason's explicit approval."],
  // Tolerate intervening git options (`git -C <path> reset --hard`, `git -c x=y clean -fd`)
  // — the adjacent-words-only spellings were bypassable (Codex P1, PR #352).
  [/\bgit\b[^\r\n;&|]*\breset\b[^\r\n;&|]*--hard\b/, "Blocked `git reset --hard`. Permanently destroys uncommitted work. Use `git stash` or `git restore <file>`."],
  // `-- .` separator form and long/split clean options covered too
  // (Codex P1 round 2, PR #352: `checkout -- .` and `clean --force -d` bypassed).
  // Terminator grammar includes redirects (`checkout -- . >/tmp/out`) —
  // CodeRabbit major, PR #352.
  [/\bgit\b[^\r\n;&|]*\bcheckout\b[^\r\n;&|]*\s(?:--\s+)?\.\s*(?:$|[;&|<>]|2>)/, "Blocked discard-all. Use targeted `git restore <file>`."],
  // `checkout -f/--force` throws away local modifications wholesale — gate the
  // force option independently of the `.` pathspec (Codex P1 round 4, PR #352).
  [/\bgit\b[^\r\n;&|]*\bcheckout\b[^\r\n;&|]*\s(?:--force\b|-[A-Za-z]*f[A-Za-z]*\b)/, "Blocked force checkout. It throws away local modifications. Use `git stash` first, or targeted `git restore <file>`."],
  // `git switch -f` / `--discard-changes` is the same discard through the newer
  // subcommand (Codex P1 round 5, PR #352). `switch -c <branch>` stays allowed.
  [/\bgit\b[^\r\n;&|]*\bswitch\b[^\r\n;&|]*\s(?:--discard-changes\b|--force\b|-[A-Za-z]*f[A-Za-z]*\b)/, "Blocked force switch. It throws away local modifications. Use `git stash` first, then a plain `git switch <branch>`."],
  [/\bgit\b[^\r\n;&|]*\brestore\b[^\r\n;&|]*\s(?:--\s+)?\.\s*(?:$|[;&|<>]|2>)/, "Blocked discard-all. Use targeted `git restore <file>`."],
  [/\bgit\b[^\r\n;&|]*\bclean\b[^\r\n;&|]*\s(?:--force\b|-[A-Za-z]*[fdx][A-Za-z]*\b)/, "Blocked `git clean -f`. Permanently deletes untracked files. Review with `git clean -n` first."],
  [{ test: usesNoVerify }, "Blocked `--no-verify`. Pre-commit hooks prevent bugs — fix the underlying issue."],
  [/\brm\s+-[A-Za-z]*r[A-Za-z]*f?[A-Za-z]*\s+(?:\.\.?\s*(?:$|;|&|\|)|\.\.?\/(?:src|supabase|docs)(?:\b|\/)|\/?(?:src|supabase|docs)(?:\b|\/))/, "Blocked recursive deletion of project source/migrations/docs."],
  // Long/split option spellings of the same recursive delete — `rm --recursive
  // --force src`, `rm -r --force src` (Codex P1 round 4, PR #352). A lookahead
  // detects ANY recursive flag form, then the same protected targets apply.
  [/\brm\b(?=[^\r\n;&|]*(?:\s--recursive\b|\s-[A-Za-z]*[rR]))[^\r\n;&|]*\s(?:\.\.?\s*(?:$|;|&|\|)|\.\.?\/(?:src|supabase|docs)(?:\b|\/)|\/?(?:src|supabase|docs)(?:\b|\/))/, "Blocked recursive deletion of project source/migrations/docs."],
  [/\bnpm\s+uninstall\s+(?:react|@supabase\/supabase-js|vite|typescript)\b/, "Blocked uninstall of a core dependency."],
  [/git\s+add\s+[^&|;]*\.env(?:\b|$)/, "Blocked staging of .env. Secrets must never be committed."],
  // npx-OPTIONAL (2026-07-16 scaffolding review B1): the bare `supabase db push`
  // spelling — the one older skill docs printed — sailed past the npx-only pattern.
  // db push applies ALL pending local migrations to the linked (live) DB at once;
  // the sanctioned apply path is /migration-review → apply_migration.
  [/(?:npx\s+)?supabase\s+db\s+push\b/, "Blocked `supabase db push`. It applies ALL pending local migrations to the linked database at once, bypassing the migration-review gate. Apply through /migration-review → apply_migration instead."],
  [/npx\s+supabase\s+migration\s+repair\b/, "Blocked `supabase migration repair`. Causes migration history drift."],
  // `migration up` is the same live-apply bypass as `db push` under another name
  // (Codex review of the 2026-07-16 scaffolding audit caught the sibling spelling).
  [/(?:npx\s+)?supabase\s+migration\s+up\b/, "Blocked `supabase migration up`. Like `db push`, it applies pending local migrations outside the migration-review gate. Apply through /migration-review → apply_migration (or per-statement execute_sql for CONCURRENTLY files)."],
  [/(?:npx\s+)?supabase\s+db\s+reset\b/, "Blocked `supabase db reset`. This wipes the entire local Supabase DB and re-runs all 356 migrations from scratch — minutes of work plus loss of any local test data. If you really need to reset, run it manually in a terminal where you can see the warnings."],
  [/\b(?:dropdb|createdb)\b/, "Blocked `dropdb`/`createdb`. Destructive at the database level — if you need a fresh DB, do it via Supabase dashboard with explicit confirmation."],
  [/\bgit\s+branch\s+(?:-D|--delete\s+--force)\s+(?:main|master|production)\b/, "Blocked force-delete of main/master/production branch. Almost never the right move."],
  [/\bgit\b[^\r\n;&|]*\bpush\b[^\r\n;&|]*(?:--mirror|--prune|--all|--branches)\b/, "Blocked bulk `git push` mode (`--all`/`--branches`/`--mirror`/`--prune`). Use one explicit branch/refspec at a time."],
  [/\bgit\s+filter-(branch|repo)\b/, "Blocked `git filter-branch`/`filter-repo`. Rewrites entire repo history — destructive and slow."],
  // send-pack/receive-pack are the plumbing spellings of push — `git send-pack
  // --force` walked straight past the force-push guard (Codex P1 round 3, PR #352).
  // No workflow here ever needs the plumbing form; porcelain `git push` is the path.
  [/\bgit\b[^\r\n;&|]*\b(?:send-pack|receive-pack)\b/, "Blocked `git send-pack`/`receive-pack`. Use plain `git push` — the plumbing form bypasses the force-push guard."],
  [/\brm\s+-[A-Za-z]*r[A-Za-z]*f?[A-Za-z]*\s+\/(?!tmp|var\/tmp|c\/CRX_Manager\/\.playwright-mcp|c\/CRX_Manager\/\.claude\/worktrees)/, "Blocked `rm -rf /<path>` outside known-safe scratch areas. Use a more specific path."],
  [/\bnpm\s+run\s+(?:reset|nuke|wipe)\b/, "Blocked suspicious `npm run reset/nuke/wipe`. Verify what this script does first."],
  // NET-NEW (2026-07-13 mcp-tool-guard audit): shell-redirect writes to .env were
  // only blocked at `git add` time, never at write time — a plain `echo X > .env`
  // (or Desktop Commander running the same shell command) sailed through. This
  // closes that gap for BOTH bash-safety.mjs and mcp-tool-guard.mjs.
  // NOTE: `\s*` after the redirect, not `\s+` — `echo SECRET>.env` is valid shell
  // with NO space (Codex P2 2026-07-13 caught the whitespace-required bypass).
  // Tracked non-secret templates (.env.example/.template/.sample) stay allowed,
  // matching env-guard.mjs's exemptions (Codex P2 round 4).
  [/(?:>>?\s*|\btee\b\s+)['"]?[^\s'";|&]*\.env(?!(?:\.[\w-]+)*\.(?:example|template|sample)\b)(?:\.[\w-]+)?\b/, "Blocked shell-redirect write to .env*. Secrets must never be written this way."],
  // Git Bash on Mason's PC has no zone database: `TZ=America/Chicago date` prints
  // UTC with no error, and wrong "Central" times reached Mason twice (2026-10-21,
  // 2026-11-03) despite a memory rule. POSIX spellings (`TZ=CST6CDT`) do work.
  // `export TZ=…; date` is the same mistake one statement apart (Luna, PR on this rule).
  [/(?:^|[;&|(`\r\n]|\benv\s+)\s*(?:[A-Za-z_]\w*=\S+\s+)*TZ=['"]?[A-Za-z_]+\/[^\s;&|'"]+['"]?\s+(?:[A-Za-z_]\w*=\S+\s+)*date\b|(?:^|[;&|(`\r\n])\s*export\s+TZ=['"]?[A-Za-z_]+\/[^\s;&|'"]+[\s\S]*?(?:^|[;&|(`\r\n])\s*date\b/,"Blocked `TZ=<Area/City> date`: Git Bash here has no zone database and silently prints UTC. Use node -e \"console.log(new Date().toLocaleString('en-US',{timeZone:'America/Chicago'}))\" instead."],
];

// Production-deploy spellings that must PROMPT (permissionDecision "ask"), not
// auto-approve — added for PR #352 (Codex P1): with a broad Bash allow in
// settings.json, prefix-matched ask rules miss variant spellings like
// `npx vercel --prod`. These are deterministic content checks instead.
// First match wins. Consumed by bash-safety.mjs; mcp-tool-guard.mjs's Desktop
// Commander paths already route deploy tools through the settings ask list.
export const ASK_CMD_CHECKS = [
  [/\b(?:npx\s+)?vercel\b[^\r\n;&|]*(?:--prod\b|--production\b|\bpromote\b|\brollback\b)/, "Production Vercel deploy/promote/rollback — needs Mason's explicit OK (AGENTS.md hard gate)."],
  [/\b(?:npx\s+)?supabase\s+functions\s+deploy\b/, "Edge-function deploy — needs Mason's explicit OK (AGENTS.md hard gate)."],
];

export function checkAskCommand(cmd) {
  const text = String(cmd || "");
  if (!text) return null;
  for (const [re, reason] of ASK_CMD_CHECKS) {
    if (re.test(text)) return reason;
  }
  return null;
}

// Destructive raw SQL via psql/supabase CLI (kept as its own exported check
// since the original file ran it as a second, independent condition).
// A `-c`/`-f` flag beside the words used to count as a client call on its own,
// so `grep -c TRUNCATE file` and `git log -c` were refused as a live wipe
// (Mason, 2026-10-29: "stop blocking on ... truncate"). Now the flag counts only
// when some command in the line is not a known search or read program. A client
// name is matched with shell quoting removed, so `p''sql` still counts, and a
// program named by a variable (`$P -c …`) is not a known reader, so it does too
// (Luna, PR #1193). `git` is NOT a reader here: a `git -c alias.x=!…` alias can
// run a client named by a variable (Sol, PR #1193), so `git log -c` beside
// the words stays refused, as it was before.
const DESTRUCTIVE_SQL_RE = /\b(?:DROP\s+TABLE|DROP\s+SCHEMA|TRUNCATE)\b/i;
const SQL_CLIENT_RE = /\b(?:psql|pgcli)\b|supabase\s+sql/i;
const SQL_SAFE_READ_HEADS = new Set(["grep", "egrep", "fgrep", "rg", "cat", "head", "tail", "wc", "ls"]);
function sqlSegmentProgram(segment) {
  const word = (String(segment).trim().split(/\s+/)[0] || "").replace(/["'`^\\]/g, "");
  return word.replace(/^.*[/\\]/, "").replace(/\.exe$/i, "").toLowerCase();
}
// Allowlist, not a blocklist: every escape, expansion, comment or quoting quirk
// bash and PowerShell read differently (`$'…'`, `\"`, `\;`, `<#…#>`, backtick,
// `$(`, a line break, PowerShell `@args` splatting) was a way to hide a client
// or `--pre` in a reader (Codex App and Luna, PR #1337).
// Outside quotes only plain word characters remain; a quoted span may not hold
// `$` or a backtick (both shells expand them in double quotes) or end in `\`.
function plainReaderSegment(segment) {
  // A path-qualified head (`./grep`) may be any program, not the real reader (Luna).
  // PowerShell also treats smart quotes (U+2018-U+201F) as quotes (Codex App).
  if (/[\r\n‘-‟]|\\["']/.test(segment) || /^\s*\S*[/\\]/.test(segment)) return false;
  // cmd.exe (Desktop Commander) does not quote with `'` and expands `%`/`!`
  // inside `"`, so those spans must hold no cmd.exe metacharacter (Codex App),
  // as read-only-search-lib requires.
  const outside = segment.replace(/'[^'|&<>^%"!]*'|"[^"$`%!]*"/g, "");
  // A glob can expand to a file named `--pre=…`, and only rg has an option that
  // runs a program, so an unquoted `*`/`?` costs rg its exemption (Codex App).
  if (/[*?]/.test(outside) && sqlSegmentProgram(segment) === "rg") return false;
  return /^[\w\s./\\:*=,+#?-]*$/.test(outside);
}
export function checkDestructiveSql(cmd) {
  const text = String(cmd || "");
  if (!DESTRUCTIVE_SQL_RE.test(text)) return null;
  const flagOutsideReader = /(?:^|\s)--?[cf]\s/.test(text) &&
    text.split(/(?:\|\||&&|[;\r\n|&])+/).some((segment) => segment.trim() && !SQL_SAFE_READ_HEADS.has(sqlSegmentProgram(segment)));
  // A client name counts only outside a known reader, so a `grep "…\|psql"`
  // pattern is a search, not a call (retro on PR #1333). The split follows bash
  // quoting, so the exemption holds only for a plain reader segment that bash
  // and PowerShell both split the same way; `rg --pre` runs a program on each
  // file and is never exempt (Codex App on PR #1337).
  const clientOutsideReader = splitShellSegments(text).some((segment) => {
    const unquoted = segment.replace(/["'`^\\]/g, "");
    return (SQL_CLIENT_RE.test(segment) || SQL_CLIENT_RE.test(unquoted)) &&
      (!SQL_SAFE_READ_HEADS.has(sqlSegmentProgram(segment)) || !plainReaderSegment(segment) || /(?:^|\s)--pre\b/.test(unquoted) ||
        // rg options that run a program, as read-only-search-lib's rgOptionRunsProgram lists them.
        (sqlSegmentProgram(segment) === "rg" && /(?:^|\s)(?:--(?:hostname-bin|search-zip)\b|-[^-\s]*z)/i.test(unquoted)));
  });
  if (clientOutsideReader || flagOutsideReader) {
    return "Blocked destructive SQL via psql/supabase. Add a migration instead.";
  }
  return null;
}

// Run raw text against the ordered pattern table + the destructive-SQL rule.
// Returns the FIRST matching reason, or null. This is the literal-command check
// only — no npm-script resolution (see checkCommandDeep for that).
export function checkDangerousCommand(cmd) {
  const text = String(cmd || "");
  if (!text) return null;
  for (const [re, reason] of DANGEROUS_CMD_CHECKS) {
    if (re.test(text)) return reason;
  }
  return checkDestructiveSql(text) || checkCodexExecStdin(text);
}

// `codex exec` with an open stdin waits forever on "Reading additional input from stdin..."
// (lost ~2h on 2026-12-02 after a memory note already warned). Require stdin to be fed:
// a `<` redirect (file, heredoc or /dev/null) in the same command, or a pipe into codex.
// Every quote-aware segment is checked, so quoted `;` or `2>&1` cannot hide the redirect
// and an earlier safe launch or mention cannot hide a later one (Codex App P2, PR #3006).
const CODEX_PREFIX_WORDS = new Set(["then", "do", "else", "nohup", "time", "exec", "command", "!"]);
// Drop heredoc bodies: their lines are stdin text, not commands (Codex App P2, PR #3006).
function stripHeredocBodies(text) {
  const out = [];
  let end = null;
  for (const line of text.split(/\r?\n/)) {
    if (end) {
      if (line.replace(/^\t+/, "") === end) end = null;
      continue;
    }
    out.push(line);
    // shortcut: a `<<` inside quotes also starts a "body"; that only skips lines (fails open), never blocks.
    const m = /(?:^|[^<])<<-?\s*(["']?)([\w.-]+)\1/.exec(line);
    if (m) end = m[2];
  }
  return out.join("\n");
}
export function checkCodexExecStdin(cmd) {
  const segments = splitShellSegments(stripHeredocBodies(String(cmd || "")));
  for (let i = 0; i < segments.length; i += 1) {
    // A redirect inside `$(...)` or backticks belongs to that inner command, not codex.
    const own = segments[i].replace(/\$\([^()]*\)|`[^`]*`/g, "SUBST");
    const words = splitShellWords(own).map((w) => w.replace(/^[({]+/, "")).filter(Boolean);
    let k = 0;
    while (k < words.length) {
      if (/^\w+=/.test(words[k]) || CODEX_PREFIX_WORDS.has(words[k])) k += 1;
      else if (words[k] === "timeout") {
        // `timeout [-s SIG] [-k DUR] [--flag] DURATION cmd`: option values are separate words.
        for (k += 1; k < words.length && words[k].startsWith("-"); k += 1) {
          if (/^(?:-[sk]|--signal|--kill-after)$/.test(words[k])) k += 1;
        }
        k += 1; // the duration
      } else break;
    }
    // Only a codex run in command position counts; `grep "codex exec"` or an echo does not.
    if (!/(?:^|[\\/])codex(?:\.exe|\.cmd)?$/i.test((words[k] || "").replace(/["']/g, ""))) continue;
    if (!words.slice(k + 1).includes("exec")) continue;
    // `a | codex exec` is fed; `a || codex exec` is not (the empty segment between the bars).
    // A pipe may end the previous line (`a |\n codex exec -`): skip blank line-break segments.
    let j = i - 1;
    while (j >= 0 && segments[j].trim() === "" && /[\r\n]/.test(segments.separators[j])) j -= 1;
    const piped = j >= 0 && segments.separators[j] === "|" && segments[j].trim() !== "";
    // A redirect may be glued to a word (`-<prompt.md`, `"x"</dev/null`); `2<`, `<(` and `<&` do not feed stdin.
    const fed = words.some((w) => /(?:^|[^1-9<])<(?![(&])/.test(w.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, "")));
    // A background job (`... &`, not `&&`) in the non-interactive tool shell gets /dev/null as stdin.
    const background = segments.separators[i] === "&"
      && !(segments[i + 1]?.trim() === "" && segments.separators[i + 1] === "&");
    if (piped || fed || background) continue;
    return "Blocked `codex exec` with stdin left open: it hangs on \"Reading additional input from stdin...\". Pass the prompt as `codex exec ... - < prompt.md`, or add `< /dev/null`.";
  }
  return null;
}

// Bash-based modification of an EXISTING file under supabase/migrations/ (via
// output redirect, or sed/perl/awk -i). Returns a reason or null. Verbatim
// extraction of the original bash-safety.mjs logic.
const MIGRATION_MODIFY_RES = [
  /(?:>>?|2>&1\s*>>?)\s*['"]?([^\s'";|&<>]*supabase[\\/]migrations[\\/][^\s'";|&<>]+)/g,
  /(?:sed|perl|awk)\s+-[A-Za-z]*i[A-Za-z]*\b[^|;&]*?([^\s'";|&<>]*supabase[\\/]migrations[\\/][^\s'";|&<>]+)/g,
];

export function checkMigrationModify(cmd, cwd) {
  const text = String(cmd || "");
  if (!text) return null;
  const base = cwd || process.cwd();
  for (const re of MIGRATION_MODIFY_RES) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      const target = m[1].replace(/^['"]|['"]$/g, "");
      const abs = path.isAbsolute(target) ? target : path.resolve(base, target);
      try {
        if (existsSync(abs)) {
          return `Blocked modification of existing migration file: ${target}. Existing migrations must never be edited — create a NEW migration that supersedes it.`;
        }
      } catch { /* ignore, fail open on this one path */ }
    }
  }
  return null;
}

// ── npm-script indirection (FIX 2, 2026-07-13) ──────────────────────────────
// `npm run foo` can hide an arbitrary dangerous command inside package.json's
// scripts.foo, which the literal-command regex table above never sees. Resolve
// the script's body text (recursing into scripts IT calls, max depth 3) and run
// the same checks against the resolved text too.

export function extractNpmRunNames(cmd) {
  const names = [];
  // Accepts valid npm variants (Codex P1 2026-07-13 round 3): options before
  // and after the subcommand (`npm -s run x`, `npm run --silent x`) and the
  // `run-script` alias — option tokens must not be mistaken for script names.
  const re = /\bnpm\s+(?:-{1,2}[\w-]+(?:=\S+)?\s+)*(?:run|run-script)\s+(?:-{1,2}[\w-]+(?:=\S+)?\s+)*([\w:.-]+)/g;
  let m;
  const text = String(cmd || "");
  while ((m = re.exec(text)) !== null) names.push(m[1]);
  return names;
}

// Resolve one script name to an array of script-body texts: itself, plus every
// script reachable via `npm run X` inside it, up to maxDepth levels, with a
// `seen` set so a cyclical script graph can't recurse forever.
export function resolveNpmScriptChain(scripts, name, depth = 0, maxDepth = 3, seen = new Set()) {
  if (depth > maxDepth || !scripts || typeof scripts !== "object") return [];
  if (seen.has(name)) return [];
  seen.add(name);
  const out = [];
  const text = scripts[name];
  if (typeof text === "string") {
    out.push(text);
    for (const nested of extractNpmRunNames(text)) {
      out.push(...resolveNpmScriptChain(scripts, nested, depth + 1, maxDepth, seen));
    }
  }
  // npm auto-runs pre<name>/post<name> around any script — a dangerous command
  // hidden there rides along with an innocent `npm run <name>` (Codex P1
  // 2026-07-13 round 4). Resolve them even when scripts[name] itself is absent.
  for (const lifecycle of [`pre${name}`, `post${name}`]) {
    if (typeof scripts[lifecycle] === "string") {
      out.push(...resolveNpmScriptChain(scripts, lifecycle, depth + 1, maxDepth, seen));
    }
  }
  return out;
}

// Read package.json's `scripts` map from `cwd`. Returns null (never throws) if
// the file is unreadable or unparsable — callers MUST warn-and-allow (skip the
// script-body check, do not block) in that case; a broken/missing package.json
// must never brick the hook.
export function readPackageScripts(cwd) {
  try {
    const raw = readFileSync(path.join(cwd || process.cwd(), "package.json"), "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed.scripts === "object" && parsed.scripts !== null ? parsed.scripts : {};
  } catch {
    return null;
  }
}

// Staging-first (Mason, 2026-11-13): feature PRs target `staging`; only
// `hotfix/<name>` (and the bot's `release/next`) go into `main`. GitHub's default
// branch is still `main` (its scheduled release jobs need that), so a `gh pr
// create` with no base would land on `main` too. The "Release flow guard (main)"
// CI check stops such a PR merging; this stops it being opened.
// Nested commands (`bash -c "…"`, `pwsh -Command …`) are unwrapped as the merge
// guard does. A hotfix's ancestry is not checked here: CI's hotfix gate refuses a
// `hotfix/` PR that lacks `main` or carries `staging` work (release-flow.mjs).
// Same head rule as CI's isReleaseOrHotfixHead (.github/scripts/release-flow.mjs).
const MAIN_PR_HEAD_RE = /^(?:release\/next|hotfix\/[^/]+)$/;
const FOLDER_CHANGE_HEADS = new Set(["cd", "pushd", "set-location", "sl", "chdir"]);
function unquoteWord(word) {
  // Quotes can sit inside a word (`--base="staging"`); branch names never hold them.
  return String(word).replace(/["']/g, "");
}
// The LAST value wins, as it does for gh when a flag repeats.
function prFlagValue(args, long, short) {
  let value = null;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === long || arg === short) value = args[index + 1] ?? "";
    else if (arg.startsWith(`${long}=`)) value = arg.slice(long.length + 1);
    else if (short && arg.startsWith(short) && arg.length > short.length && !arg.startsWith("--")) value = arg.slice(short.length).replace(/^=/, "");
  }
  return value;
}
const branchName = (value) => String(value).replace(/^refs\/heads\//, "");
// A REST field naming the PR's base: `-f base=x`, `--field=base=x`, `-fbase=x`.
const REST_BASE_FIELD_RE = /^(?:--(?:raw-)?field=|-[fF])?base=(.*)$/;
function currentGitBranch(cwd) {
  const result = spawnSync("git", ["-C", cwd, "rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8", timeout: 5_000 });
  return result.status === 0 ? result.stdout.trim() : "";
}
export function checkPrBase(cmd, cwd, branchOf = currentGitBranch) {
  const text = String(cmd || "");
  if (!/\b(?:pr|pulls)\b|createPullRequest|baseRefName/i.test(text)) return null;
  let commands = [text];
  try {
    const nested = expandNestedCommands(text);
    if (nested.tooDeep) return "Blocked: commands nested too deeply to check for a PR into `main`. Run `gh pr create --base staging …` as its own plain command.";
    commands = [text, ...nested.commands];
  } catch {
    return "Blocked: could not unwrap the commands nested in this one to check for a PR into `main`. Run `gh pr create --base staging …` as its own plain command.";
  }
  for (const command of commands) {
    const reason = checkPrBaseText(command, cwd, branchOf);
    if (reason) return reason;
  }
  return null;
}
function checkPrBaseText(text, cwd, branchOf) {
  let changesFolder = false;
  for (const segment of splitShellSegments(text)) {
    const words = splitShellWords(segment.trim()).map(unquoteWord);
    if (FOLDER_CHANGE_HEADS.has(String(words[0] || "").toLowerCase())) { changesFolder = true; continue; }
    // Only the segment's command word counts (after `A=b` assignments), so
    // `echo gh pr create` is text, not a PR.
    let ghIndex = 0;
    while (ghIndex < words.length && /^[A-Za-z_]\w*=/.test(words[ghIndex])) ghIndex += 1;
    if (!/^gh(?:\.exe|\.cmd)?$/i.test(String(words[ghIndex] || "").split(/[\\/]/).pop())) continue;
    if (words[ghIndex + 1] === "api") {
      // A query that only reads `baseRefName` is fine; a mutation that sets it is not.
      if (/\bmutation\b/i.test(segment) && /createPullRequest|baseRefName/i.test(segment)) {
        return "Blocked a GraphQL call that opens a PR or sets its target branch: that branch cannot be checked here. Use `gh pr create --base staging`.";
      }
      if (!words.some((word) => /\/pulls(?:\/\d+)?\/?$/.test(word))) continue;
      // `--method GET` sends the fields as a list filter, not a new PR.
      const method = prFlagValue(words.slice(ghIndex + 2), "--method", "-X");
      if (method !== null && method.toUpperCase() === "GET") continue;
      const bases = words.map((word) => REST_BASE_FIELD_RE.exec(word)?.[1]).filter((value) => value !== undefined);
      if (words.some((word) => word === "--input" || word.startsWith("--input=")) || bases.some((value) => branchName(value) !== "staging")) {
        return "Blocked a raw `gh api …/pulls` call that sets a PR's target branch to something other than `staging`. Use `gh pr create --base staging` (a hotfix: `--base main --head hotfix/<name>`).";
      }
      continue;
    }
    const prIndex = words.indexOf("pr", ghIndex + 1);
    if (prIndex < 0) continue;
    const sub = words[prIndex + 1];
    if (!["create", "new", "edit"].includes(sub)) continue;
    const args = words.slice(prIndex + 2);
    if (args.includes("--help") || args.includes("-h")) continue;
    const base = prFlagValue(args, "--base", "-B");
    // A shell-expanded value (`$BASE`) is not "staging" or "main", so it is refused below.
    if (base !== null && branchName(base) === "staging") continue;
    if (sub === "edit") {
      if (base === null) continue;
      return "Blocked moving a PR onto a branch other than `staging`. Staging-first: feature PRs target `staging`; a hotfix opens straight into `main` from `hotfix/<name>` (AGENTS.md, ship.md › Staging).";
    }
    if (base === null || base === "") {
      return "Blocked `gh pr create` with no `--base`: GitHub's default branch is `main`, so it would open into `main`. Add `--base staging` (a hotfix uses `--base main --head hotfix/<name>`).";
    }
    if (branchName(base) !== "main") {
      return `Blocked a PR into \`${base}\`. Staging-first: PRs open into \`staging\`, or into \`main\` from a \`hotfix/<name>\` branch.`;
    }
    const explicitHead = prFlagValue(args, "--head", "-H");
    const head = explicitHead !== null ? explicitHead.replace(/^[^:]+:/, "") : (changesFolder ? "" : branchOf(cwd));
    if (!MAIN_PR_HEAD_RE.test(head) || /[$`%]/.test(head)) {
      return `Blocked a PR into \`main\` from \`${head || "an unknown branch"}\`. Staging-first: feature PRs use \`--base staging\`; only a \`hotfix/<name>\` branch cut from \`main\` (or the bot's \`release/next\`) opens into \`main\`, and Taha or Mason merges it.`;
    }
  }
  return null;
}

// The full command check used by both hooks: literal command text first, then
// (only if clean) every `npm run X` target's resolved script body, recursively.
// Returns the first matching reason, or null.
export function checkCommandDeep(cmd, cwd) {
  const prBase = checkPrBase(cmd, cwd);
  if (prBase) return prBase;
  const direct = checkDangerousCommand(cmd);
  if (direct) return direct;

  const names = extractNpmRunNames(cmd);
  if (names.length === 0) return null;

  const scripts = readPackageScripts(cwd);
  if (scripts === null) {
    // FAIL-OPEN, but loud: package.json missing/unparsable — skip the resolved-
    // script check rather than block or crash.
    process.stderr.write("bash-safety-lib: could not read/parse package.json — skipping npm-script-body check (warn-and-allow)\n");
    return null;
  }

  const seen = new Set();
  for (const name of names) {
    for (const resolved of resolveNpmScriptChain(scripts, name, 0, 3, seen)) {
      // Run BOTH check families on the resolved body — a script that rewrites an
      // existing migration is as dangerous as one that force-pushes (Codex P1
      // 2026-07-13: only checkDangerousCommand ran here, so npm indirection
      // still bypassed the migration-immutability guard).
      const reason = checkDangerousCommand(resolved) || checkMigrationModify(resolved, cwd);
      if (reason) return `${reason} (found inside \`npm run ${name}\`'s script body)`;
    }
  }
  return null;
}

// Ask-tier twin of checkCommandDeep: literal text first, then resolved npm-script
// bodies, so `npm run deploy-prod` can't hide a production deploy either.
export function checkAskDeep(cmd, cwd) {
  const direct = checkAskCommand(cmd);
  if (direct) return direct;

  const names = extractNpmRunNames(cmd);
  if (names.length === 0) return null;
  const scripts = readPackageScripts(cwd);
  if (scripts === null) return null;

  const seen = new Set();
  for (const name of names) {
    for (const resolved of resolveNpmScriptChain(scripts, name, 0, 3, seen)) {
      const reason = checkAskCommand(resolved);
      if (reason) return `${reason} (found inside \`npm run ${name}\`'s script body)`;
    }
  }
  return null;
}

export { MIGRATION_MODIFY_RES };
