## 2026-12-10 - Enforce Luna's round cap in detached and overlapping reviews

Whole-branch Luna reviews in detached checkouts count by commit. A second review on the same branch must wait for the first to save its result. Both worktrees use the counter in their shared Git folder. The existing guard and Sol-list caps still apply. See #3332.
