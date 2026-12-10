## 2026-12-10 - Sol proof refuses a CLEAN that lists a current BLOCKER or HIGH (#3337)

**What changes:** `codexReviewProofVerdict()` in `scripts/write-codex-push-proof.mjs` no longer accepts a terminal `CODEX_PROOF_VERDICT: CLEAN` when the same reply lists a current BLOCKER or HIGH. It refuses on any `SOL_FINDING <n> BLOCKER|HIGH` line, any positive `SOL_FINDING_COUNT`, or (when those structured lines are absent) a Markdown line labelled BLOCKER or HIGH that names a `file:line`. Lines under the PRE-EXISTING or RELEASE FOLLOW-UPS headings are separated first with the existing `splitFollowUps`, so tagged follow-ups still pass. The full push review, the focused merge-collision check and the migration charter reviews (`write-apply-proofs.mjs`) all share this parser.

**What does not change:** a CLEAN with zero counts, MED/LOW findings only, or summary lines such as `HIGH: 0` still mints. BLOCKERS verdicts and the single-terminal-token rules are unchanged.

**Proof:** `node scripts/write-codex-push-proof.test.mjs` prints `OK - write-codex-push-proof helpers passed.`
