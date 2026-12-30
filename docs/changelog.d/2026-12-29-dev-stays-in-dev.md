## 2026-12-29 - Dev work can't be merged into staging or main

`.github/workflows/ci.yml` on `Dev` has one more step, "Dev work stays in Dev", in the check that staging
and main require ("Lint, Type Check, Test, Build"). On a pull request into any branch but `Dev` it fails.
GitHub runs a PR's own copy of the workflow, so the step travels with every branch cut from `Dev`,
whatever its name. Staging's and main's own files don't change.

Limits: it doesn't see single commits or files copied to a branch cut from staging, a repository admin can
still bypass staging's rules, and someone can delete the step on their branch. Moving finished work: cut a
branch from staging and bring over only that work.

Tests: `scripts/classify-ci-scope.test.mjs`. Not verified here: a real pull request from `Dev` into staging.
