## 2026-12-06 — Merge-word guard ignores a command that is only a quoted note

**Decision (Mason, 2026-12-06; narrowed by Taha's review of #3195, applied 2026-12-08):** the 2026-12-03 rule that refuses any command holding both a merge word and a parenthesis or backtick does not read the note in a command that is ONLY `cat > FILE <<'WORD'` (or `cat >>`, `tee`) … `WORD`.
**Why:** the rule kept refusing harmless notes saved this way. A wider reader that skipped quoted bodies inside longer commands kept leaking (delimiter tail, earlier-line context, write-then-run), so the strict shape already used by the other text guards replaces it. This closes the write-then-run gap Mason had accepted on 2026-12-06.
**What this forbids/implies:** any command with something before or after the note is read in full. Do not add a general shell reader here; do not widen this without a new decision from Mason.
