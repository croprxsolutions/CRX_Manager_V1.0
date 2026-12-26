## 2026-12-26 - CI runs lint and the type check side by side

The `Lint, Type Check, Build` job ran `npm run lint` and then `npm run typecheck`. They now run at the same
time in one step, on the same machine. The step waits for both, prints both logs in full, and passes only if
both exit 0. The commands are unchanged and every other step still runs; the code-health check now comes
after the type check instead of before it.

**Proof:** `scripts/classify-ci-scope.test.mjs` runs the real shell from `ci.yml` with stand-in commands:
both pass, either one fails (first or last to finish), both fail, one is killed, and the logs cannot be
written. It also fails if the two stop overlapping. Timings are in the pull request.
