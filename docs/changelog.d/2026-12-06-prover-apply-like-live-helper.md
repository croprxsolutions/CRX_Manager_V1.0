## 2026-12-06 - Provers can apply a migration exactly as the live apply does

The live apply script sends a whole migration as one message (`BEGIN; … COMMIT;`). Proof scripts
applied it statement by statement (`psql -1 -f`), so a guard could pass the proof yet refuse the real
apply. That happened on PR #3150: Taha caught it in review, after every automated review missed it.

- New `applyLikeLive()` in `scripts/smoke/undo-paths/harness.mjs` applies a candidate in the live shape.
- New self-check `scripts/smoke/undo-paths/apply-like-live.selfcheck.mjs` (Docker, about 10 seconds)
  shows the old shape lets the #3150 bug through and the new helper refuses it, and accepts the fixed guard.
- `docs/reference/gotchas.md` names the trap and the helper.

No app, database or live change.
