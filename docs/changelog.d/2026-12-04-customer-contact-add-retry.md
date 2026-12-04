## 2026-12-04 - Customer contact Add retry recovery

CustomerContacts now keeps one client id for each open Add form and blocks overlapping saves. After an Add receives a unique violation, a customer-scoped read determines whether the original insert landed. Matching rows are recognized without another write, pending Primary requests remain explicit, and changed or inactive rows open in Edit with their saved values explained. Failed Add attempts refresh the contact list, and `contact_added` activity includes the contact id.

The component tests cover lost replies, both contact id constraints, the plain PostgREST error envelope, scoped recovery filters, promotion retries, changed and inactive rows, error classification, overlapping saves and refresh after a lost reply. The local role proof script was added but was not run; live database behavior remains for the local proof run.
