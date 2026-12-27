## 2026-12-27 - Claude may merge a checked PR into `Dev`

- Mason, 2026-12-27: agents land field work into `Dev` once all checks pass. Until now a person had to merge each one.
- The Claude merge guard no longer refuses `Dev`. It keeps every gate it already ran there (green checks, no open objection, exact head, Sol where required) and adds the two owner gates `staging` has: no `.github/` change, and Taha's lanes need his Approve.
- Unchanged: Codex merges only into `staging`; no agent merges into `main` or moves `Dev` into `staging`.
