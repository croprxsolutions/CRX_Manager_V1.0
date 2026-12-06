## 2026-12-02 - docs second pass: known issues re-checked, build sheets marked BUILT, status stamps refreshed

- Live migration ledger read read-only on 2026-12-02: 1,348 rows, latest live row `20261128193152`; nothing applied after the 2026-11-28 release. `CURRENT_STATE.md` and `KNOWN_ISSUES.md` "Last verified" stamps moved to 2026-12-02 after re-checking their migration claims against it.
- `KNOWN_ISSUES.md`: the open entries pass 1 skipped were re-checked against `origin/main`, `origin/staging`, the live ledger and source. 11 more items closed (fix released and, where needed, migration live), including SOL-1..SOL-24 (release pass removed; #2201 migration live). Staging-only and partial fixes labelled; still-present items cite file:line. Summary counts recounted.
- 20 plans/build sheets got a one-line "Status (2026-12-02): BUILT" (or BUILT in part) under the title naming the live migration or released PR; bodies unchanged.
- `TO_DO_LIST.md`: rows 2.8-2.14, section 17 and 18.2-18.6 re-checked; two stale "not applied" claims corrected (both live since 2026-11-21); every migration claim in the file checked against the live ledger.
- `CURRENT_STATE.md`: CodeRabbit wording now matches AGENTS.md (only PRs labelled `needs-coderabbit`).
- No policy, code or migration changes.
