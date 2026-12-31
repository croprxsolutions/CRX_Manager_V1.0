## 2026-12-24 - Test suite purge: dead tests out, flaky waits fixed, slowest files sped up

- Removed 548 dead test blocks: 26 test files deleted, 44 trimmed. Each one could not fail, repeated what the type checker proves, or checked that a removed feature was still gone. Each was judged by one agent and challenged by a second, and the result was checked by blanking every editable file and by tracing which files each test reads. Most compared an applied migration, which may never change, with a copy of its own text. Removed 21 such checks from the guard suites too.
- Vitest now uses its `vmForks` pool: the simulated browser is loaded once per process instead of once per file, and each file still gets its own window and modules. Four files that replace `window.location`, delete `window` or hook Node's loader keep a process of their own (`ownProcessTests` in `vite.config.ts`). A new test that fails with "Cannot redefine property: location" belongs on that list.
- `QuoteBuilder.test.tsx` (415 tests, longer than any other CI work) runs as four parallel parts, `0-quote-builder-1` to `-4`. Each test runs in exactly one part and shows as skipped in the other three, so the skipped count rises by 1,245. The file itself is unchanged.
- `NewOrder.priceMismatch.test.tsx`: an order still saving from one test made the next one fail. Each test now waits for its own order.
- React no longer records a debug trace for every element it draws in tests. That was about a third of the time in `QuoteBuilder.test.tsx`, the file the slowest CI job waited on.
- Flaky failures: page tests waited at most 1 second for a screen to update and 5 seconds in all, which a busy runner exceeds. The limits are now 5 and 20 seconds, and 108 hard-coded waits shorter than that are gone. A wait still has to come true.
- `ErrorBoundary.test.tsx` could end while the crash report it triggered was still loading, which fails a run in the shared process; each test now waits for that load.
- The two Excel round-trip test files no longer scramble the sheet password 100,000 times per sheet (51s to 13s together).
- `docs/reference/good-tests.md` lists the tests with a recorded catch in the last 30 days. `npm run check:docs` fails if one of those files disappears.
- No app code changed.
