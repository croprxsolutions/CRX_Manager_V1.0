## 2026-12-22 - guard refusals now name the exact next step (wording only)

Measured from saved Claude sessions since 2026-12-08: 622 shell commands were refused by guards. The biggest group (250, 134 sessions) was the merge gate's "mentions a merge and also holds a parenthesis or backtick" rule; 213 of those 250 were not merges at all (PR comments, notes and commit text that only say gh, pr and merge). The second group (58, 53 sessions) was agents running `ls` or `cat` on review proof files just to see whether a proof exists.

- `codex-push-lib.mjs` (`MERGE_NEAR_NESTED_REASON`, shared by the Claude merge gate and the Codex production gate): the refusal now says to write the text to a file with the Write tool and pass it with `--body-file` or `git commit -F`.
- `review-proof-guard.mjs` and the Codex `production-action-guard.mjs`: the proof-file refusal now says `npm run -s pr-readiness -- <PR>` shows where a PR stands on review (its Sol line); it does not check everything the merge gate does.
- `review-proof-guard.mjs`: the "write to guard folders" refusal now says a command that only names those paths while writing elsewhere is refused too, and what to do instead.
- No rule was loosened: the same commands are refused as before. Only the text of the refusal changed.
