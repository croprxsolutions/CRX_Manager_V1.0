## 2026-12-22 - Bulk PO import test no longer fails at random (#4271)

"retains duplicate skips…" failed now and then because the test before it finished while its second save was still running, and that save used up the next test's first reply. The earlier test now waits for its whole batch. Test only; the import screen was not at fault.
