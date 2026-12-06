## 2026-12-06 - Team note stamp proof: check IPv6 listeners as well

Part of #3086 (item 2, first tidy-up). No effect on the app; this is local proof tooling only.

What changed: before it touches the local test database, `scripts/local-app/team-note-edit-stamp-proof.mjs` checks that the API and database ports belong to this checkout. It read only `netstat -p tcp`, which on Windows lists IPv4 listeners only, so a listener on `[::]` was missed. It now reads IPv4 and IPv6, through a new shared `allTcpListeners` helper in `scripts/local-app/target.mjs` that `app.mjs` also uses (it already read both).

Proof: a new test in `scripts/local-app/target.test.mjs` checks that both families are read and that an IPv6 listener on the database port is refused. Lint and `node --check` are clean. The other tests in that file give the same results as on staging; 23 of them start the local app and fail the same way in this cloud checkout, which has no Windows or Docker.

Not verified: not run on Windows against a live local database.
