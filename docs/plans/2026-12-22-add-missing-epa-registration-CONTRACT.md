# Add a missing EPA registration (issue 3436) - behavior contract

Read at `origin/staging` c3b170b102. No migration.

## Outcome and authority
- An admin whose product has an EPA number with no `epa_registrations` row can add that row from the product's EPA lookup panel, then run the lookup.
- Reuses `set_epa_registration(p_epa_registration, NULL, p_changes, p_reason, NULL, p_idempotency_key)`. Only definition: `20261231200000_epa_registration_tools.sql` (searched all migrations; later files call it, none redefine it).
- Server enforces: admin only (`_product_parent_require_admin`), idempotency key required, registrations already set up (`EPA_REGISTRATION_NOT_SEEDED`), reason required and at most 1000 characters, number format, `rup_status` required on create, `label_url` must be `https://...` (table CHECK). An existing row is never overwritten: a create racing another create returns the existing-row refusal from `_epa_registration_insert`.
- Screen sends only: the number the product already carries (a locator), `rup_status`, optional `label_url`, reason. Never `registration_status`, dates, rates or chemistry (server defaults: status `unknown`, nothing else set). The panel is already admin-only; the server is the real gate.
- Other ways in: the seed page (one-time, closed once seeded) and `set_epa_registration` itself. Nothing else writes `epa_registrations` (table grants deny direct writes). This change adds no new rule about who may write.

## State and failure
- Restricted-use answer defaults to "Not sure" (`unknown`); never guessed from EPA. "Yes" may report posted sales under this number that have no restricted-use record: the screen shows the count in plain words and does nothing automatically (same as the database's own edit path).
- Existing rows: unchanged. Posted invoices are not touched.
- Retries: one key per (number, answer, link, reason); a lost reply retried with the same content replays the same key; changed content mints a new key. Definitive refusal drops the key.
- Refusals shown in plain words: already exists ("someone added it; reload"), not admin, invalid number, reason problems, bad link, not seeded.
- After success the panel re-reads and the Run lookup button appears for that number.

## Proof cases
1. When an admin starts a lookup on an unregistered number, the row offers "Add registration"; a sales rep never reaches this panel (existing admin gate) and the database refuses a rep's call.
2. When the form is saved with answer Not sure, no link and a reason, the RPC receives `p_expected_version` null, `p_changes = {rup_status:'unknown'}`, the reason, and a key; the row then shows Run lookup.
3. When the same save is retried after a lost reply, the same key is sent; when the answer changes, a new key.
4. When the reason is blank, nothing is sent. When the database refuses (already exists, bad link), the form stays open with a plain message.
5. When saving "Yes" returns posted sales needing records, the screen says how many.
6. Live: on local as admin the row appears in `epa_registrations` with a `created` event; as a rep the RPC is refused.

## Open business decisions
None. (Not building an editor; label link is `label_url` text, `p_label_draft_id` stays null.)

## Cold challenge (Astra, high) and how each group was settled
78 findings; grouped:
- Number not tied to a product on the server (shared registration), and any admin can create any valid number: accepted. The screen only offers the number a product carries and only after the database said it is missing; admin-only; the row is shared by design (a registration belongs to the EPA number, not a product). Adding a server check would need a migration; not needed for the outcome.
- "Sales" count: the database returns posted invoice LINES; the screen now says lines.
- Posting while unknown: checked in `20270106110000_invoice_brands_rup.sql`: a missing row already reads as `unknown` (COALESCE), so adding with Not sure changes no posting result; Yes makes later postings capture restricted use, which is the purpose.
- Live definition: read-only check found exactly one `set_epa_registration`, the seed has run, 373 registrations exist.
- Timing: Save is blocked while in flight, the form cannot be closed mid-save, a retry of identical content reuses its key, changed content takes a new key, a late reply after the panel closed is ignored.
- Correction/undo: no editor is in scope (per the request); a wrong answer is corrected through the lookup proposal or a later edit tool. Listed as a follow-up.
- Look up all with missing numbers: each missing number keeps its own row message and Add button; nothing is added automatically.
- Not adopted: proactive missing-row scan, monitoring plan, extra rollback procedure (the database function and its audit event already exist; removing the screen leaves rows, which is intended history).
