## 2026-12-24 — Three live database jobs still run on Mason's personal token

**Severity:** MED. **Area:** live database access, agent tooling. **Status:** OPEN.
**Owner:** Mason (credentials), unassigned (code). **Tracked:** the `Database health checks` PR.

The money and stock health checks now run in GitHub with their own read-only login
(`crx_sweeps_ro`, `.github/workflows/db-health-checks.yml`). Three other live jobs still need
Mason's personal Supabase token from his Windows Credential Manager, so they work only on his PC
and stop if that token changes:

1. Applying a reviewed migration live (`scripts/apply-migration-file.mjs`).
2. The live smoke chains (`npm run smoke:live`).
3. The schema registry refresh (`node scripts/regenerate-schema-registry.mjs --live`).

Each needs its own narrow credential or a move into a GitHub workflow. Also open: the merge guard
does not yet check for a green `Database health checks` run after a live apply; the lander starts
and watches it by hand (`.claude/commands/ship.md` Step 5 item 7).
