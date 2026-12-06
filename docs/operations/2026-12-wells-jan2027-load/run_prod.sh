#!/usr/bin/env bash
# The only way to run the Wells load files on production (contract v9, runbook binding).
# Usage: bash run_prod.sh load_dryrun.sql <SHA256SUMS.txt sha256>
#        bash run_prod.sh reconcile.sql   <SHA256SUMS.txt sha256>
#        bash run_prod.sh load_apply.sql  <SHA256SUMS.txt sha256> <load_apply.sql sha256 Mason approved>
# Every run names the reviewed set by its SHA256SUMS.txt digest (recorded in the contract; Mason approves it with the
# apply hash), copies the set into a private folder, checks there that SHA256SUMS.txt is exactly 13 well-formed lines for
# the 13 reviewed files and that every file matches, and sends only those private copies. The apply also needs a complete
# successful production dry run of the same set and claims runs/APPLY_DISPATCHED atomically first (L8: never re-run).
# Reconcile runs straight after the apply; the exit code is 0 only when its single result row says COMMITTED.
# Guards: no SUPABASE_/PG/DATABASE_URL override in any letter case (except SUPABASE_ACCESS_TOKEN), the saved CLI profile is
# the official "supabase", one resolved CLI binary of the proven version, JSON output, and a private supabase/.temp
# holding only the production project-ref. Accepted (L12): the CLI may create a temporary login, and after repeated
# login failures clear network bans, before the SQL runs. Accepted (L13): see the contract's v9 section.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
PROJECT=rhyzpcqhnizqbxphqdkr
FP_LIVE=361f7e647746ed50c6d899b590585b7c
CLI_VERSION=2.109.1
REPO=/c/CRX_Manager
SET_FILES="MANIFEST.csv TARGETS.json FINGERPRINT_FUNCTIONS.json build_load_sql.py build_reconcile_sql.py set_rup.py run_prod.sh load_apply.sql load_apply_local.sql load_dryrun.sql load_dryrun_local.sql reconcile.sql RUP_LABEL_EVIDENCE.md"
f="${1:-}"
case "$f" in
  load_dryrun.sql|reconcile.sql) [ $# -eq 2 ] || { echo "REFUSED: $f needs the SHA256SUMS.txt sha256 of the reviewed set"; exit 2; } ;;
  load_apply.sql) [ $# -eq 3 ] || { echo "REFUSED: load_apply.sql needs the set sha256 and the load_apply.sql sha256 Mason approved"; exit 2; } ;;
  *) echo "REFUSED: give load_dryrun.sql, load_apply.sql or reconcile.sql"; exit 2 ;;
esac
want_set="$2"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
cp "$HERE/SHA256SUMS.txt" "$tmp/"
for n in $SET_FILES; do cp "$HERE/$n" "$tmp/$n"; done
set_sha="$(sha256sum "$tmp/SHA256SUMS.txt" | cut -d' ' -f1)"
[ "$set_sha" = "$want_set" ] || { echo "REFUSED: SHA256SUMS.txt is $set_sha, the reviewed set is $want_set"; exit 3; }
[ "$(grep -cvE '^[0-9a-f]{64} \*[A-Za-z0-9_.]+$' "$tmp/SHA256SUMS.txt")" = 0 ] || { echo "REFUSED: malformed SHA256SUMS.txt line"; exit 3; }
listed="$(sed 's/^[0-9a-f]\{64\} \*//' "$tmp/SHA256SUMS.txt" | sort | tr '\n' ' ')"
[ "$listed" = "$(printf '%s\n' $SET_FILES | sort | tr '\n' ' ')" ] || { echo "REFUSED: SHA256SUMS.txt does not list exactly the reviewed set"; exit 3; }
(cd "$tmp" && sha256sum --quiet --strict -c SHA256SUMS.txt) || { echo "REFUSED: a file differs from SHA256SUMS.txt"; exit 3; }
sha() { sha256sum "$tmp/$1" | cut -d' ' -f1; }
mkdir -p "$HERE/runs"
check_dry() {  # a complete production dry-run log of this set: header, the sentinel only, 191 products, the live fingerprint
  python -I - "$1" "$(sha load_dryrun.sql)" "$set_sha" "$PROJECT" "$FP_LIVE" <<'PY'
import json, re, sys
log, dry, setd, proj, fp = sys.argv[1:]
lines = open(log, encoding='utf-8', errors='strict').read().split('\n')
while lines and lines[-1] == '':
    lines.pop()
lines = [l for i, l in enumerate(lines) if not (i == 1 and l == 'Initialising login role...')]  # the CLI's own notice (L12)
assert lines[0].startswith(f'RUN load_dryrun.sql sha256 {dry} set {setd} project {proj} ')
assert re.fullmatch(r'EXIT [1-9][0-9]*', lines[-1])
body = '\n'.join(lines[1:-1])
assert body.count('WELLS_LOAD_') == 1
outer = json.loads(body)
msg = outer['error']['message']
inner = json.loads(msg[msg.index('{'):])['message']
m = re.fullmatch(r'Failed to run sql query: ERROR:  P0001: WELLS_LOAD_DRY_RUN_OK: (\{.*\})\nCONTEXT:  .*', inner, re.S)
summary = json.loads(m.group(1))
assert summary['products'] == 191 and summary['fingerprint'] == fp, summary
PY
}
verdict() {  # the verdict of a complete reconcile log, or nothing
  python -I - "$1" <<'PY' || true
import json, re, sys
lines = open(sys.argv[1], encoding='utf-8').read().split('\n')
while lines and lines[-1] == '':
    lines.pop()
lines = [l for i, l in enumerate(lines) if not (i == 1 and l == 'Initialising login role...')]  # the CLI's own notice (L12)
assert lines[0].startswith('RUN reconcile.sql ') and lines[-1] == 'EXIT 0'
rows = json.loads('\n'.join(lines[1:-1]))['rows']
assert len(rows) == 1 and re.fullmatch(r'[A-Z_]+', rows[0]['verdict'])
print(rows[0]['verdict'])
PY
}
if [ "$f" = load_apply.sql ]; then
  [ "$(sha load_apply.sql)" = "$3" ] || { echo "REFUSED: load_apply.sql is $(sha load_apply.sql), Mason approved $3"; exit 3; }
  dry_ok=""
  for log in "$HERE"/runs/*-load_dryrun.sql.out; do
    [ -f "$log" ] || continue
    if check_dry "$log" 2>/dev/null; then dry_ok="$log"; break; fi
  done
  [ -n "$dry_ok" ] || { echo "REFUSED: no complete successful production dry run of this exact set (set $set_sha) in runs/"; exit 3; }
fi
overrides="$(env | grep -iE '^(SUPABASE_[A-Z_]*|PG[A-Z]*|DATABASE_URL)=' | grep -v '^SUPABASE_ACCESS_TOKEN=' | cut -d= -f1 || true)"
[ -z "$overrides" ] || { echo "REFUSED: environment overrides set: $overrides"; exit 4; }
[ ! -e "$HOME/.supabase/profile" ] || [ "$(tr -d '\r\n' < "$HOME/.supabase/profile")" = supabase ] || { echo "REFUSED: the saved Supabase CLI profile is not the official one"; exit 4; }
SUPA="$(cd "$REPO" && command -v supabase)"
case "$SUPA" in /*) ;; *) echo "REFUSED: supabase CLI did not resolve to an absolute path ($SUPA)"; exit 4 ;; esac
ver="$("$SUPA" --version | tr -d '\r')"
[ "$ver" = "$CLI_VERSION" ] || { echo "REFUSED: supabase CLI is $ver; only $CLI_VERSION is proven for this file"; exit 4; }
mkdir -p "$tmp/supabase/.temp"
printf '%s' "$PROJECT" > "$tmp/supabase/.temp/project-ref"   # production, whatever the shared checkout says
# The CLI's preflight needs the pooler address on an IPv4-only network; copy it only when it names this project's pooler.
grep -qxE "postgresql://postgres\.$PROJECT(:[^@/]*)?@aws-[0-9]+-[a-z0-9-]+\.pooler\.supabase\.com:(5432|6543)/postgres" "$REPO/supabase/.temp/pooler-url" \
  || { echo "REFUSED: the saved pooler address does not name the production project"; exit 4; }
cp "$REPO/supabase/.temp/pooler-url" "$tmp/supabase/.temp/pooler-url"
LAST_LOG=""
run() {  # file name in the private folder; sets LAST_LOG; never exits the script
  LAST_LOG="$HERE/runs/$(date +%Y%m%d-%H%M%S)-$$-$RANDOM-$1.out"
  local rc=0
  echo "RUN $1 sha256 $(sha "$1") set $set_sha project $PROJECT cli $ver ($SUPA) profile supabase at $(date)" > "$LAST_LOG"
  (cd "$tmp" && "$SUPA" --profile supabase db query --linked --output-format json --workdir "$(cygpath -m "$tmp")" -f "$(cygpath -m "$tmp/$1")") >> "$LAST_LOG" 2>&1 || rc=$?
  echo "EXIT $rc" >> "$LAST_LOG"
  cat "$LAST_LOG"
  return $rc
}
rc=0
case "$f" in
  load_apply.sql)
    mkdir "$HERE/runs/APPLY_DISPATCHED" 2>/dev/null || { echo "REFUSED: an apply was already dispatched (runs/APPLY_DISPATCHED). Lost-reply rule L8: never re-run; run reconcile."; exit 3; }
    echo "dispatched $(date) set $set_sha" > "$HERE/runs/APPLY_DISPATCHED/when"
    run load_apply.sql || rc=$?
    echo "== reconcile right after the apply (apply exit $rc). Lost-reply rule L8: never re-run."
    run reconcile.sql || true
    v="$(verdict "$LAST_LOG")"
    if [ "$v" = COMMITTED ]; then
      echo "== FIRST CHECK COMMITTED. Run reconcile again in 5 minutes (L8) before anything else."; exit 0
    fi
    echo "== NOT CONFIRMED: reconcile said '${v:-no complete result}' ($LAST_LOG). Follow L8; do not re-run."; exit 5 ;;
  load_dryrun.sql)
    run load_dryrun.sql || rc=$?
    if check_dry "$LAST_LOG"; then echo "== DRY RUN OK (rolled back): this log can back the apply"; exit 0; fi
    echo "== DRY RUN NOT OK (exit $rc): see $LAST_LOG"; exit 5 ;;
  reconcile.sql)
    run reconcile.sql || rc=$?
    v="$(verdict "$LAST_LOG")"
    echo "== VERDICT ${v:-none (no complete result; transport exit $rc)}"
    [ "$v" = COMMITTED ] && exit 0 || exit 5 ;;
esac
