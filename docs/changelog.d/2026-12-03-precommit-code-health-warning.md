## 2026-12-03 - Warn-only code-health preview at commit

- `.husky/pre-commit` now runs `scripts/check-code-health-staged.mjs`, which lints only staged `src/` files with the code-health size and complexity rules and baseline and prints a warning per new violation. It never blocks a commit; pre-push (`npm run check:code-health`) and CI are unchanged. Unused-export (Knip) findings are not previewed.
