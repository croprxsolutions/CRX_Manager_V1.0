## 2026-12-04 - Customer contact Add retry recovery

CustomerContacts now keeps one client id for each open Add form and blocks overlapping saves. After an Add receives a unique violation, a customer-scoped read determines whether the original insert landed. Matching rows are recognized without another write, pending Primary requests remain explicit, and changed or inactive rows open in Edit with their saved values explained. Failed Add attempts refresh the contact list, and `contact_added` activity includes the contact id.

The local proof lane in `scripts/smoke/prove-customer-contact-add-retry-local.mjs` targets localhost and uses a disposable customer to check duplicate-id refusal, the exact retry error, customer-scoped recovery reads, one saved contact per successful role probe, and the office insert refusal. Admin and sales-rep probes exercise the retry path; the office probe confirms its insert remains denied.
