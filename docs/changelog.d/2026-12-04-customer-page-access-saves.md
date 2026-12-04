## 2026-12-04 - Enforce Customers Page Access on saves

#2976: the database now checks Settings > Page Access on customer creation and edits. An active admin can still save. An active sales rep needs Customers enabled, including when retrying an earlier save. Existing role, self-assignment and read rules still apply.

Address and contact writers are confined to Customer screens, so their existing write policies also check Customers access. Call Lists reads contacts and saves interactions separately. Contact deletes still have no policy. The app has no direct address-table write rights (only `save_customer` writes addresses), so the address policy gates are backup protection: the proof shows the save-function refusal and the postflight checks the address policy text, but no direct address write can reach those policies today.

The shared error formatter now turns every Page Access refusal (`PAGE_ACCESS_DENIED: <page>`) into a readable message; a Customers save refusal says nothing was saved. Direct updates that affect zero rows already show the existing permissions message.

Migration `20270417005000_page_access_customers` (not applied live). Proof: `node scripts/smoke/prove-page-access-customers-real-schema.mjs` replays the full migration chain in a disposable database and passes before/after checks for denied reps, allowed reps, admins, Office, applicators and a retried save after access is revoked.

Not covered (follow-up): customer documents and customer facts on the Customer screen still save for a rep with Customers hidden; #2976 named the customer record, its save function and direct update rules only.
