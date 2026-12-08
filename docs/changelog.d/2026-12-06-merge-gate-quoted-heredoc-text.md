## 2026-12-06 - merge gate: a note-only quoted here-document no longer trips the merge-plus-parenthesis rule

- `mergeNearNestedCommand` (`codex-push-lib.mjs`, used by `pr-merge-guard.mjs` and the Codex `production-action-guard.mjs`) now runs the existing `commandWithoutTextHeredocs` first. When the WHOLE command is one quoted note (`cat > FILE <<'WORD'`, `cat >> FILE` or `tee FILE`, then the note, then `WORD` as the last line), the note is not read (Mason, 2026-12-06).
- Everything else is read as before: anything before or after the note (so write-then-run is refused), `source`/`.`/`bash` here-documents, unquoted or double-quoted delimiters, `<<-`, CRLF text and a missing closing line.
- The first version of this change used its own shell reader to skip bodies inside longer commands. Reviews kept finding bypasses in it, and Taha's review of #3195 asked for this strict shape instead (2026-12-08). The reader is gone.
- Only the merge-plus-parenthesis rule changed. The merge guards' other checks and GitHub branch protection are unchanged.
