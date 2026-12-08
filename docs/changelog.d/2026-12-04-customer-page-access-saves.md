## 2026-12-04 - Enforce Customers Page Access and enable Office saves

#2976: the database checks Settings > Page Access on customer creation and edits. Active admins can still save. Active sales reps and Office staff need Customers enabled, including when retrying an earlier save. Sales reps still self-assign on create.

#2971: Office can add and edit customers and manage contacts from the existing screens. New Office customers start unassigned, on the Settings Default Tier. Only an admin can set the sales rep, change the default commission split, price tier or credit limit. Direct prepay edits are refused for Office. The approved payment and prepay functions retain their authorization.

Customer updates and contact and address writes check Customers access. Address policies provide backup protection because the app writes addresses through `save_customer`. Contact promotion and sync use the same caller permissions. Reads, cost access, other page gates and delete policies retain their existing rules.

A negative finance-charge grace period or rate is now refused for every role, on the customer screen and on direct edits, whenever it is entered or finance charges are turned on, so the monthly finance-charge run cannot bill current invoices. An existing negative value does not block other edits to that customer, as long as finance charges stay as they were.

The shared error formatter explains Customers access refusals and tells Office staff to ask an admin for a sales rep assignment.

Migration `20270417091500_page_access_customers` is an unapplied candidate. `node scripts/smoke/prove-page-access-customers-real-schema.mjs` checks Office and the other roles before and after the migration in disposable PostgreSQL; it printed `PAGE_ACCESS_CUSTOMERS_PROOF_PASS` on 2026-12-04. The migration also pins the prior write-policy texts and sets a 5-second lock timeout.

Customer documents and facts remain a separate follow-up.
