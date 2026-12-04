## 2026-12-03 - retire the CodeRabbit label-gate workflow

- GitHub began enforcing its default block on `pull_request_target` in public repositories on 2026-12-02 (run annotation: "GitHub restricts `pull_request_target` on public repositories by default"). Since about 22:40 UTC that day both `pull_request_target` workflows end in `startup_failure` on every PR.
- `coderabbit-final-review.yml`, `.github/scripts/coderabbit-final-review.cjs` and its test are removed. No ruleset requires its checks (`protect-main`, `protect-staging`, `release-next` checked 2026-12-03), and since 2026-09-26 its label no longer triggers a review (`docs/reference/coderabbit-native-review.md`). CodeRabbit stays optional; agents still request a review on a `needs-coderabbit` PR by comment.
- The `.coderabbit.yaml` pin (no automatic reviews, advisory only) moves unchanged into `.github/scripts/coderabbit-config.test.cjs`, still run by `ci.yml`, with all its negative controls.
- `phase3-private-artifact-containment.yml` is kept. It needs a repository Actions policy that allows `pull_request_target` for that one workflow file; `DEPLOYMENT.md` says so.
