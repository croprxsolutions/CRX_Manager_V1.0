## 2026-12-24 - Test suite purge: dead tests out, flaky waits fixed, less start-up time

- Removed 548 dead test blocks: 26 test files deleted, 44 trimmed. Each one could not fail, repeated what the type checker proves, or checked that a removed feature was still gone. Each was judged by one agent and challenged by a second, and the result was checked by blanking every editable file and by tracing which files each test reads. Most compared an applied migration, which may never change, with a copy of its own text. Removed 21 such checks from the guard suites too.
- Plain logic tests (`*.test.ts`) now run in Node instead of a simulated browser. A `.ts` test that needs one starts with `// @vitest-environment jsdom`.
- Flaky failures: page tests waited at most 1 second for a screen to update and 5 seconds in all, which a busy runner exceeds. The limits are now 5 and 20 seconds. A wait still has to come true.
- `DeliveryDetail.completion.test.tsx` waited 3 seconds in every test for text that never appears; it now waits for text that does.
- `docs/reference/good-tests.md` lists the tests with a recorded catch in the last 30 days. `npm run check:docs` fails if one of those files disappears.
- No app code changed.
