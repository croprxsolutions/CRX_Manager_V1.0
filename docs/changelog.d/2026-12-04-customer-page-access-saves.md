## 2026-12-04 - Enforce Customers Page Access on saves

#2976: the database now checks Settings > Page Access on customer creation and edits. An active admin can still save. An active sales rep needs Customers enabled, including when retrying an earlier save. Existing role, self-assignment and read rules still apply.

Address and contact writers are confined to Customer screens, so their existing write policies also check Customers access. Call Lists reads contacts and saves interactions separately. Contact deletes still have no policy, and the existing address table grants continue to route screen edits through the save function.

The shared error formatter explains Customers access refusals in the save and import flows. Direct updates that affect zero rows already show the existing permissions message.

Migration `20270417005000_page_access_customers` (not applied live). Proof: `node scripts/smoke/prove-page-access-customers-real-schema.mjs` replays the full migration chain in a disposable database and passes before/after checks for denied reps, allowed reps, admins, Office, applicators and a retried save after access is revoked.
