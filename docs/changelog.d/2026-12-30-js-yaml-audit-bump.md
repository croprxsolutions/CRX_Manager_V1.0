## 2026-12-30 - js-yaml 4.3.2 -> 4.3.3 so the npm audit gate passes

A new high-severity advisory (GHSA-2xrw-5p2q-h55j) made the audit step in "Lint, Type Check, Build" fail on every pull
request. Only ESLint uses the package, so it is not in what customers run. Lock file only; no exception was added.
