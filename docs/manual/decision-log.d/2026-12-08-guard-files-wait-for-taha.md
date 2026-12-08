## 2026-12-08 — Guard-file PRs always wait for Taha

**Decision (Mason, 2026-12-08, to Taha):** guard-file PRs wait for Taha's GitHub Approve on the exact commit, with no override.
**Why:** #3196, #3200, #3228 and #3262 (hook and guard files) merged to staging without his Approve; the written promise needed a block.
**What this forbids/implies:** an agent never merges a guard-file PR on Mason's code, on an older Approve, or on a carried-over Approve. The lane block's own wiring is merged by hand only.
