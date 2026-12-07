#!/usr/bin/env bash
# The ONLY way to run a reviewed one-time SQL file on production (a data load, a repair). Not for migrations:
# those go through scripts/apply-migration-file.mjs and the ship.md apply gate.
#
# Usage (run from a folder that holds the reviewed set; logs go to ./runs/ beside the SQL file):
#   bash scripts/run-prod-sql.sh dryrun    <dry.sql>   <dry.sql sha256>
#   bash scripts/run-prod-sql.sh apply     <apply.sql> <apply.sql sha256 Mason approved> <dry.sql> <dry.sql sha256>
#   bash scripts/run-prod-sql.sh reconcile <check.sql> <check.sql sha256>
#   LOCAL_DB_URL=postgresql://...@127.0.0.1:PORT/db bash scripts/run-prod-sql.sh local-dryrun|local-reconcile <file.sql> <sha256>
#
# File conventions (the SQL you write must follow them):
#   * dry.sql does the same work as apply.sql, then ends with ONE line RAISE EXCEPTION 'ONE_TIME_DRY_RUN_OK: {json}' so
#     the transaction rolls back. In apply.sql that one line is replaced by ONE line carrying the text ONE_TIME_COMMIT.
#     The apply marker line must be exactly:  raise notice '...'; -- ONE_TIME_COMMIT   and the files must otherwise
#     be identical. Before sending, a dry file is checked as described under Dry-run safety below.
#     A dry run counts as OK only if the log shows that exception as the error, exactly once.
#   * Keep each file ONE statement (a DO block for a dry run); the CLI refuses several commands in one file.
#   * check.sql returns ONE row with a column "verdict"; the run exits 0 only when it is COMMITTED.
# Guards (all kept from the Wells Ag one-time load, where they paid for themselves):
#   * Each file is named by its sha256, copied to a private folder, re-hashed THERE, and only that copy is sent.
#   * apply refuses unless a complete production dry-run log of the SAME dry.sql hash exists in runs/ and
#     the person types the production project ref at a prompt. It claims ~/.crx-run-prod-sql/<apply sha256>
#     first (atomic mkdir, any folder): an approved apply never re-runs on this machine, even after a lost reply;
#     run reconcile instead.
#   * No SUPABASE_*, PG*, DATABASE_URL override in any letter case (except SUPABASE_ACCESS_TOKEN); the saved CLI
#     profile must be the official "supabase"; one resolved CLI binary of the proven version; private
#     supabase/.temp holding only the production project-ref.
#   * Every run writes runs/<time>-<pid>-<file>.out with the file hash, project, CLI version and the CLI's output.
#   * local-* modes rehearse against a 127.0.0.1 database only (dry runs and checks, never apply).
# Known, accepted: a dry run that inserts into a table with a serial or identity column consumes numbers (gaps in a
# sequence), because sequences do not roll back. Reconcile files are checked to be one plain read-only query.
# Dry-run safety: the file is checked BEFORE it is sent. It must be one DO block with no commit/rollback/savepoint/copy,
# no dblink/FDW/background/cron/http, and no way to build a command from pieces (execute, ||, format, concat, chr, decode,
# replace, U&"..."), so a banned word cannot be hidden. The log proof reads the CLI's one error object: the sentinel must be
# that error and appear nowhere else. Every name followed by "(" must be a plain allow-listed function/type or a table name, so
# files, sequences, other connections and the network cannot be reached. A load that must call the app's own functions names
# them on ONE reviewed line in the file: -- ONE_TIME_ALLOW: fn_a fn_b (lo_*, pg_*, nextval, dblink, http... can never be listed).
# The script cannot look INSIDE a listed function: the reviewer must confirm each one only writes rows (no network, files, sequences).
# Reconcile files must be one plain read-only query; views and functions already in the database are trusted (they come from
# reviewed migrations), and so are triggers on the tables the file writes (the reviewer checks the target tables for triggers;
# an app function or trigger that raises the sentinel text itself is likewise outside what the script can see). Tests: scripts/run-prod-sql.test.mjs. Never send a file nobody reviewed.
# Set up by hand once: supabase login, and supabase link in the main checkout so supabase/.temp/pooler-url exists.
set -euo pipefail
umask 077   # run logs hold query output (real data): owner-only

PROJECT=rhyzpcqhnizqbxphqdkr   # production (public id, also in AGENTS.md)
CLI_VERSION=2.109.1
REPO="${CRX_REPO:-$(cd "$(dirname "$0")/.." && pwd)}"
HERE="$PWD"

mode="${1:-}"; file="${2:-}"; want="${3:-}"
refuse() { echo "REFUSED: $1" >&2; exit "${2:-2}"; }
case "$mode" in
  dryrun|reconcile|local-dryrun|local-reconcile) [ $# -eq 3 ] || refuse "$mode needs <file.sql> <sha256>" ;;
  apply) [ $# -eq 5 ] || refuse "apply needs <apply.sql> <approved sha256> <dry.sql> <dry sha256>" ;;
  *) refuse "give dryrun, apply, reconcile, local-dryrun or local-reconcile" ;;
esac
case "$file" in *.sql) ;; *) refuse "first file must end in .sql" ;; esac
[ -f "$HERE/$file" ] || refuse "no such file in $HERE: $file"
[ "$file" = "$(basename "$file")" ] || refuse "give a file name in the current folder, not a path"

tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
cp "$HERE/$file" "$tmp/$file"
sha() { sha256sum "$tmp/$1" | cut -d' ' -f1; }
[ "$(sha "$file")" = "$want" ] || refuse "$file is $(sha "$file"), the reviewed hash is $want" 3
mkdir -p "$HERE/runs"; chmod 700 "$HERE/runs"

# Static checks BEFORE anything is sent (a dry run must not be able to commit): one DO block, no transaction control or
# cross-connection tricks, and the sentinel is exactly one standalone raise exception line followed only by "end $$;".
lines_of() { grep -ciE "$2" "$tmp/$1" || true; }
# Every name followed by "(" must be an allow-listed plain function or type, or sit right after into/update/table/references
# (a table name). No other function can be called, so no nontransactional side effect (files, sequences, other
# connections, the network) can be reached; there is no execute or string-building to hide one (Terra rounds 3-5).
fn_allow_check() {
  python -I - "$tmp/$1" <<'PY' || refuse "$1 calls a function that is not on the allow-list (plain DML, simple aggregates and types only)" 3
import re, sys
t = open(sys.argv[1], encoding='utf-8').read()
# A load may call the app's own functions if the file names them on ONE reviewed line: -- ONE_TIME_ALLOW: fn_a fn_b
extra = set()
for m in re.finditer(r'(?m)^[ \t]*--[ \t]*ONE_TIME_ALLOW:(.*)$', t):
    extra |= set(m.group(1).lower().split())
NEVER = r'^(lo_|pg_|set_config$|nextval$|setval$|lastval$|dblink|http|net\.|cron\.|.*(fdw|background)|query_to_xml|xpath|dump|file)'
assert all(re.fullmatch(r'[a-z_][a-z0-9_]*', n) and not re.match(NEVER, n) for n in extra), extra  # plain names only: a schema prefix (pg_catalog.lo_export) would dodge the deny list
# Comments are not parsed (a /* or -- inside a string would hide code): no block comments; a -- may only start a whole line that has no quote in it.
assert '/*' not in t
assert all(re.match(r"[ \t]*--[^'\"$]*$", l) for l in t.split(chr(10)) if '--' in l)
# No backslash and no E'..' escape strings (a backslash-escaped quote would hide code from the string stripping below).
assert chr(92) not in t and not re.search(r"(?i)(?<![a-z0-9_$])e'", t)
# The only $ in the file are the DO block's own two tags (a dollar-quoted string would re-pair the quotes below), and nothing but blank
# or comment lines may come before the DO line.
tags = re.findall(r'\$[A-Za-z_0-9]*\$', t)
assert len(tags) == 2 and tags[0] == tags[1]
assert t.replace(tags[0], '').count('$') == 0
first = next(l for l in t.split(chr(10)) if l.strip() and not l.strip().startswith('--'))
assert re.match(r'(?i)[ \t]*do[ \t]+' + re.escape(tags[0]), first)
# No routine, trigger or nested DO may be defined: their quoted bodies are not read here. Use the app's own functions via ONE_TIME_ALLOW.
assert not re.search(r'(?i)(create|alter)\s+(or\s+replace\s+)?(function|procedure|trigger|rule|aggregate|event)', t) and len(re.findall(r'(?i)(^|[^a-z_])do\s+\$', t)) == 1
t = chr(10).join(l for l in t.split(chr(10)) if '--' not in l)
q = re.sub(r"'(?:[^']|'')*'", "''", t)
assert '"' not in q and 'U&' not in q
OK = extra | set('count sum min max avg coalesce nullif lower upper length round abs least greatest now date_trunc trim btrim substr substring to_char to_date to_number cast row exists any all in and or not on values when then else case if elsif while for loop return select from where as join over filter distinct union by having using between like ilike is limit offset order group numeric decimal varchar char character int integer bigint smallint text bool boolean date timestamp timestamptz time interval uuid jsonb json generate_series gen_random_uuid'.split())
for m in re.finditer(r'([A-Za-z_][A-Za-z0-9_.]*)\s*\(', q):
    prev = re.search(r'([A-Za-z_]+)\s*$', q[:m.start()])
    assert m.group(1).lower() in OK or (prev and prev.group(1).lower() in ('into', 'update', 'table', 'references')), m.group(1)
PY
}
check_dry_file() {
  local f="$1"
  [ "$(lines_of "$f" 'ONE_TIME_DRY_RUN_OK')" = 1 ] || refuse "$f needs exactly one ONE_TIME_DRY_RUN_OK line" 3
  grep -qiE "^[[:space:]]*raise exception 'ONE_TIME_DRY_RUN_OK: [^']*';[[:space:]]*$" "$tmp/$f" || refuse "$f: the sentinel must be a standalone raise exception line" 3
  # Transaction control, other connections or the network (dblink, FDW, pg_background, pg_cron, pg_net), and every way to
  # BUILD a command from pieces (execute, ||, format, concat, chr, decode, convert_from, U&"..."). With no way to
  # assemble a name, none of the banned words can be hidden, so the dry run stays inside its one rolled-back block.
  [ "$(lines_of "$f" '(^|[^a-z_])(commit|rollback|savepoint|copy|execute|format|concat|concat_ws|chr|decode|convert_from|replace|translate|overlay|lpad|rpad|repeat|reverse|nextval|setval|lastval|sequence)([^a-z_]|$)|pg_(advisory|terminate|cancel|reload|create|drop|replication|switch|rotate)|dblink|fdw|foreign|background|cron|http|pg_net|\|\||U&')" = 0 ] \
    || refuse "$f uses a banned word or string-building (commit, rollback, execute, ||, format, dblink, fdw, cron, http ...); a dry run must stay one rolled-back block" 3
  fn_allow_check "$f"
  # The block must reach the sentinel and nothing may catch it: no early return, no labels (exit outer block), no handlers.
  [ "$(grep -v 'ONE_TIME_DRY_RUN_OK' "$tmp/$f" | grep -ciE '(^|[^a-z_])(return|exception|goto)([^a-z_]|$)|<<|>>' || true)" = 0 ]     || refuse "$f: return, labels and exception handlers are banned; the block must run to the sentinel and let it roll back" 3
  grep -qiE '^[[:space:]]*do[[:space:]]+\$[a-z_]*\$' "$tmp/$f" || refuse "$f must be one DO block" 3
  local after; after="$(sed -n '/ONE_TIME_DRY_RUN_OK/,$p' "$tmp/$f" | tail -n +2 | grep -vE '^[[:space:]]*$' || true)"
  [ "$(printf '%s
' "$after" | grep -ciE '^[[:space:]]*end[[:space:]]*\$[a-z_]*\$;[[:space:]]*$')" = 1 ] && [ "$(printf '%s
' "$after" | wc -l)" = 1 ]     || refuse "$f: only the closing end \$\$; may follow the sentinel line" 3
}

# A reconcile file is one plain read-only SELECT/WITH: no writes, no quoting tricks, and only allow-listed function names
# (any other function could write). Terra round 4: reconcile must not be a back door past the apply gates.
check_reconcile_file() {
  python -I - "$tmp/$1" <<'PY' || refuse "$1 is not a plain read-only query (one SELECT or WITH; no writes; only plain aggregate/format functions)" 3
import re, sys
t = open(sys.argv[1], encoding='utf-8').read()
# Comments are not parsed (a /* or -- inside a string would hide code): no block comments; a -- may only start a whole line that has no quote in it.
assert '/*' not in t
assert all(re.match(r"[ \t]*--[^'\"$]*$", l) for l in t.split(chr(10)) if '--' in l)
t = chr(10).join(l for l in t.split(chr(10)) if '--' not in l)
assert not re.search('["$' + chr(92) * 2 + ']', t)  # no quoted names, dollar quoting or backslashes
t = t.strip()
t = t[:-1] if t.endswith(';') else t
assert ';' not in t and re.match(r'(?is)(select|with)\b', t)
# strip string literals so words inside them are not mistaken for SQL
q = re.sub(r"'(?:[^']|'')*'", "''", t)
assert "'" not in q.replace("''", "")
WORDS = 'insert update delete merge truncate create alter drop grant revoke call do execute copy set reset into lock listen notify unlisten refresh vacuum analyze cluster reindex comment prepare declare fetch move discard begin commit rollback savepoint release'
assert not re.search(r'(?i)\b(' + WORDS.replace(' ', '|') + r')\b', q)
assert not re.search(r'(?i)\bfor\s+(update|share|no\s+key|key)\b', q)
OK = set('count sum min max avg coalesce nullif lower upper length to_char round trunc abs least greatest bool_and bool_or array_agg string_agg jsonb_agg json_agg jsonb_build_object json_build_object now date_trunc extract btrim trim substr substring concat concat_ws format left right md5 cast row exists any all in and or not as on from where join values when then else case select with over filter distinct union intersect except by having using between like ilike is lateral limit offset order group'.split())
for m in re.finditer(r'([A-Za-z_][A-Za-z0-9_.]*)\s*\(', q):
    assert m.group(1).lower() in OK, m.group(1)
PY
}

DRY=""
if [ "$mode" = apply ]; then
  DRY="$4"; dry_want="$5"
  [ "$DRY" = "$(basename "$DRY")" ] && [ -f "$HERE/$DRY" ] || refuse "dry run file $DRY not found in the current folder"
  cp "$HERE/$DRY" "$tmp/$DRY"
  [ "$(sha "$DRY")" = "$dry_want" ] || refuse "$DRY is $(sha "$DRY"), the reviewed hash is $dry_want" 3
  check_dry_file "$DRY"
  grep -qiE "^[[:space:]]*raise notice '[^'%]*';[[:space:]]*--[[:space:]]*ONE_TIME_COMMIT[[:space:]]*$" "$tmp/$file"     || refuse "$file: the commit marker must be one line: raise notice '...'; -- ONE_TIME_COMMIT" 3
  [ "$(grep -c ONE_TIME_DRY_RUN_OK "$tmp/$DRY")" = 1 ] && [ "$(grep -c ONE_TIME_DRY_RUN_OK "$tmp/$file")" = 0 ]     && [ "$(grep -c ONE_TIME_COMMIT "$tmp/$file")" = 1 ] && [ "$(grep -c ONE_TIME_COMMIT "$tmp/$DRY")" = 0 ]     || refuse "markers wrong: dry needs exactly one ONE_TIME_DRY_RUN_OK line, apply exactly one ONE_TIME_COMMIT line, neither the other's" 3
  cmp -s <(grep -v ONE_TIME_DRY_RUN_OK "$tmp/$DRY") <(grep -v ONE_TIME_COMMIT "$tmp/$file")     || refuse "the dry run file and the apply file differ outside the two marker lines" 3
fi

overrides="$(env | grep -iE '^(SUPABASE_[A-Z_]*|PG[A-Z]*|DATABASE_URL)=' | grep -v '^SUPABASE_ACCESS_TOKEN=' | cut -d= -f1 || true)"
[ -z "$overrides" ] || refuse "environment overrides set: $overrides" 4

# A dry-run log is complete only if: header names this file hash, exactly one sentinel, last line is a failing EXIT.
check_dry() {
  python -I - "$1" "$2" "$proj_label" <<'PY'
import json, re, sys
log, dry, proj = sys.argv[1:]
lines = open(log, encoding='utf-8', errors='strict').read().split('\n')
while lines and lines[-1] == '':
    lines.pop()
assert lines[0].startswith(f'RUN {dry} sha256 ') and f' project {proj} ' in lines[0]
assert re.fullmatch(r'EXIT [1-9][0-9]*', lines[-1])
body = '\n'.join(lines[1:-1])
assert body.count('ONE_TIME_DRY_RUN_OK') == 1  # a notice or data echoing the text makes it 2
start = next(i for i, l in enumerate(lines) if l.startswith('{'))
msg = json.loads('\n'.join(lines[start:-1]))['error']['message']  # the CLI's one error object, not the notices
assert msg.count('ONE_TIME_DRY_RUN_OK') == 1 and re.match(r'(failed to execute query:\s+)?(P0001:\s+|error:\s+)ONE_TIME_DRY_RUN_OK: ', msg)  # anchored: another error quoting the text (a split-literal cast) fails
PY
}
verdict() {
  python -I - "$1" <<'PY' || true
import json, re, sys
lines = open(sys.argv[1], encoding='utf-8').read().split('\n')
while lines and lines[-1] == '':
    lines.pop()
assert lines[-1] == 'EXIT 0'
start = next(i for i, l in enumerate(lines) if l.startswith('{'))  # skip the CLI's own notices
rows = json.loads(chr(10).join(lines[start:-1]))['rows']
assert len(rows) == 1 and re.fullmatch(r'[A-Z_]+', rows[0]['verdict'])
print(rows[0]['verdict'])
PY
}

[[ "$mode" == *dryrun ]] && check_dry_file "$file"
[[ "$mode" == *reconcile ]] && check_reconcile_file "$file"
if [[ "$mode" == local-* ]]; then
  url="${LOCAL_DB_URL:-}"
  [[ "$url" =~ ^postgres(ql)?://[^@/]*@(127\.0\.0\.1|localhost|\[::1\])(:[0-9]+)?/[A-Za-z0-9_]+(\?sslmode=disable)?$ ]] \
    || refuse "LOCAL_DB_URL must be a postgresql:// address on 127.0.0.1, localhost or [::1]" 4
  target=(--db-url "$url"); label="local"; proj_label=local
else
  [ ! -e "$HOME/.supabase/profile" ] || [ "$(tr -d '\r\n' < "$HOME/.supabase/profile")" = supabase ] || refuse "the saved Supabase CLI profile is not the official one" 4
  grep -qxE "postgresql://postgres\.$PROJECT(:[^@/]*)?@aws-[0-9]+-[a-z0-9-]+\.pooler\.supabase\.com:(5432|6543)/postgres" "$REPO/supabase/.temp/pooler-url" \
    || refuse "the saved pooler address does not name the production project" 4
  mkdir -p "$tmp/supabase/.temp"
  printf '%s' "$PROJECT" > "$tmp/supabase/.temp/project-ref"   # production, whatever the shared checkout says
  cp "$REPO/supabase/.temp/pooler-url" "$tmp/supabase/.temp/pooler-url"
  target=(--profile supabase db query --linked); label="production"; proj_label=$PROJECT
fi
SUPA="$(cd "$REPO" && command -v supabase)"
case "$SUPA" in /*) ;; *) refuse "supabase CLI did not resolve to an absolute path ($SUPA)" 4 ;; esac
ver="$("$SUPA" --version | tr -d '\r')"
[ "$ver" = "$CLI_VERSION" ] || refuse "supabase CLI is $ver; only $CLI_VERSION is proven for this file" 4
win() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else echo "$1"; fi; }

if [ "$mode" = apply ]; then
  dry_ok=""
  for log in "$HERE"/runs/*-"$DRY".out; do
    [ -f "$log" ] || continue
    if check_dry "$log" "$(sha "$DRY")" 2>/dev/null; then dry_ok="$log"; break; fi
  done
  [ -n "$dry_ok" ] || refuse "no complete production dry run of this exact $DRY in runs/" 3
  echo "About to run $file ($want) on PRODUCTION $PROJECT. Backed by dry run $dry_ok"
  printf 'Type the project ref to continue: '; read -r typed
  [ "$typed" = "$PROJECT" ] || refuse "project ref not typed; nothing sent" 3
fi

LAST_LOG=""
run() {  # file in the private folder; sets LAST_LOG; never exits the script
  LAST_LOG="$HERE/runs/$(date +%Y%m%d-%H%M%S)-$$-$RANDOM-$1.out"
  local rc=0
  echo "RUN $(sha "$1") sha256 $(sha "$1") file $1 project $proj_label cli $ver at $(date)" > "$LAST_LOG"
  if [[ "$mode" == local-* ]]; then
    (cd "$tmp" && "$SUPA" db query --db-url "$url" --output-format json -f "$(win "$tmp/$1")") >> "$LAST_LOG" 2>&1 || rc=$?
  else
    (cd "$tmp" && "$SUPA" "${target[@]}" --output-format json --workdir "$(win "$tmp")" -f "$(win "$tmp/$1")") >> "$LAST_LOG" 2>&1 || rc=$?
  fi
  echo "EXIT $rc" >> "$LAST_LOG"
  cat "$LAST_LOG"
  return $rc
}
rc=0
case "$mode" in
  apply)
    claim="$HOME/.crx-run-prod-sql/$want"; mkdir -p "$HOME/.crx-run-prod-sql"
    mkdir "$claim" 2>/dev/null || refuse "this apply hash was already dispatched on this machine ($claim). Lost-reply rule: never re-run; run reconcile." 3
    echo "dispatched $(date) $file" > "$claim/when"
    run "$file" || rc=$?
    echo "== apply exit $rc. Never re-run this apply; run reconcile.sql next."; exit "$rc" ;;
  dryrun|local-dryrun)
    run "$file" || rc=$?
    if check_dry "$LAST_LOG" "$(sha "$file")"; then echo "== DRY RUN OK (rolled back, $label)$([ "$mode" = dryrun ] && echo ": this log can back the apply")"; exit 0; fi
    echo "== DRY RUN NOT OK (exit $rc): see $LAST_LOG"; exit 5 ;;
  reconcile|local-reconcile)
    run "$file" || rc=$?
    v="$(verdict "$LAST_LOG")"
    echo "== VERDICT ${v:-none (no complete result; transport exit $rc)}"
    [ "$v" = COMMITTED ] && exit 0 || exit 5 ;;
esac
