## 2026-12-22 - The needs-gemini label can now start a Gemini request

GitHub runs `pull_request_target` from the default branch (`main`) whatever the pull request's base, but the
Gemini request workflow accepted label runs only from `staging`, so the label could never have worked. The label
run now expects `main` and checks separately that the pull request targets `staging`. Permissions, triggers,
once-per-commit deduping and every skip rule are unchanged. The `needs-gemini` label now exists in the repository.

This replaces the "runs from staging" statements in the 2026-12-15 record. The label starts working only after
this file reaches `main` through a release. Until then, comment `/gemini review` on the pull request.

Not verified: a real label run (it needs `main`), and whether Gemini answers a request posted by
`github-actions[bot]`.
