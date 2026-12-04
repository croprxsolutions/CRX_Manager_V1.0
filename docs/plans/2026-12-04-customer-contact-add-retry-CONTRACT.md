# Customer contact Add retry contract — issue #2994

**Behavior contract, 2026-12-04, revised after the Astra cold challenge (15 findings, settled below).** Source checkout: `c4f80aa8def6af005fb0242b7d337ba90eeda361` (origin/staging).

## Outcome and authority

Pressing Save again in the same open Add Contact form, after a Save whose reply was lost, never creates a second copy of that contact and never overwrites anything. The change stays in `src/components/customers/CustomerContacts.tsx` (plus its tests and a local proof script); no migration, RPC, policy or other screen changes. `src/pages/CustomerDetail.tsx` is not touched.

- Who may act is unchanged: admins and sales reps may insert and update `customer_contacts` for any customer (`20260716124223_crm_contacts_identities.sql:150-170`, widened by `20261013220000_reps_work_any_customer.sql:3786-3790`); office users may read only (`20270405130000_m8_office_role.sql:4982`). The retry path adds only a READ, so it grants nothing new; a denied insert (42501) is shown as today and never treated as "added".
- The screen-sent `id` is a client-generated `crypto.randomUUID()` used only as a locator for "the row my own first Save created". `customer_contacts.id` is `uuid PRIMARY KEY DEFAULT gen_random_uuid()` (`20260716124223:53`); the table also has `UNIQUE (customer_id, id)`. A random v4 UUID cannot collide with an existing row in practice, so a duplicate-id refusal means this form's earlier Save landed. The recovery read is still scoped to `customer_id`.

## State and failure

- **Same operation:** one opening of the Add form. `begin()` with no contact creates the id; every Save of that open form inserts with it. Opening Add again, opening an existing contact, or a successful add replaces/clears it. Cancel, reload, switching customers or unmount lose it (recovery is promised only within the original open form; after an uncertain result the rep checks the list, which `loadContacts()` refreshes on the error path as today).
- **One Save at a time:** a ref guard makes a second `save()` return immediately while one is in flight (the disabled button is not the whole answer).
- **Lost reply, then Save again:** the retry insert is refused with Postgres `23505` on the id (either `customer_contacts_pkey` or `customer_contacts_customer_id_id_key`; which one Postgres names is not relied on). Any `23505` that does not name the primary-contact index (`customer_contacts_one_primary_per_customer_idx`, or the old `customer_contacts_customer_id_is_primary` fallback) triggers ONE scoped read: `select * where id = pendingId and customer_id = customerId`.
  - Read fails → error toast, form stays open, nothing written.
  - No row → the original error is shown (not a retry case).
  - Recovery itself NEVER writes (no update, no promotion RPC). "Matches" compares the actual outgoing `details` values with the stored row: `name`, `role`, `phone_display`, `email` exactly (trimmed draft, blank → `null`); `phone_e164` separately against `normalizePhoneE164(draft.phone_display)`; `preferred_contact_method` exactly; `can_place_orders`, `is_decision_maker`, `is_billing_contact` each exactly; plus `is_active === true`. Timestamps and fields outside the payload are ignored.
  - Matches, and Primary state agrees (form unchecked + row non-primary, or form checked + row already primary) → treated as the successful insert: `contact_added` log (with the contact id), "Contact added", close, reload. No RPC.
  - Matches, form has Primary checked, row is non-primary → the contact is saved but the promotion is outstanding. The form enters the existing #2973 state (`editing = { id, is_primary: false }`, `savedNewContactDraft = draft`), logs `contact_added` once, and shows: "Contact saved as a regular contact. Press Save to make them primary, or Cancel to keep them as a regular contact." The next Save runs only the promotion RPC through the existing path (an explicit confirmation, not an automatic write).
  - Anything else (inactive, any detail differs, or form unchecked + row primary) → nothing is written and nothing is logged. The form switches to editing that saved contact: `editing = { id, is_primary }` from the row, `savedNewContactDraft = null`, the typed draft kept, the pending add id retired. The call returns before any log, success toast or close. The info message names each differing saved field with its saved value (e.g. "Phone is saved as 555-0100"), says "This contact is inactive; saving will not reactivate it" when inactive, and when the row is primary but the form is not, says "They are the primary contact: keep Primary checked to save other details, or promote someone else." A further Save is an ordinary edit through the existing edit path and guards (its `customer_id` and `is_primary` predicates), logging `contact_updated` for that id.
  - Recovery runs only for the Add INSERT step. Edit updates, the promotion RPC, `42501` and every other error never enter it.
  - Any failed Add attempt (including a lost reply, where no id came back) refreshes the contact list, so after Cancel the rep sees a contact that did commit.
- **Error shape:** supabase-js returns PostgREST errors as plain objects (`code`, `message`, `details`, `hint`), not `Error` instances, and `checkMutationResult` rethrows them unchanged. Detection reads `code` and the constraint name from `message`/`details` of a plain object. The existing primary-conflict message ("Only one active primary contact is allowed.") must keep working for that plain-object shape (today's check reads `message` only from `Error`; this is fixed as part of the change).
- **First insert never landed:** the retry insert succeeds with the same id: one contact.
- **Promotion retry (#2973):** unchanged. After a recovered add that also asks for Primary, `editing`/`savedNewContactDraft` take over as today.
- **Existing rows / rollout:** no data change, no backfill. An already-deployed app version still inserts without an id and keeps the old duplicate-on-retry behavior until refreshed; rollback restores it. Ordinary edits of legacy contacts are unchanged; two deliberate Adds of people with the same name/phone/email stay possible (they get different ids).
- **History:** `contact_added` stays best-effort (as today); the add event now carries the contact id as `entityId`. A recovered add logs once; the "differs" branch logs nothing until the rep's edit Save logs `contact_updated`.

## Settlement of the Astra challenge

1, 2, 3 (retry overwrites a newer edit / primary / deactivation): fixed by design — recovery never writes; a difference switches to an explicit edit. 4 (RLS does not prove this form created the row): accepted and narrowed — random UUID locator plus `customer_id`-scoped read; nothing is written on recovery. 5 (two unique constraints): fixed — any non-primary-index 23505 triggers the scoped read; the read decides. 6 (plain-object errors): fixed — detection and the primary message handle plain objects; tests use the real plain-object shape. 7 (office): unchanged denial; recovery only follows 23505. 8 (overlapping saves): ref guard. 9 (history): stays best-effort, documented; add events gain the contact id. 10 (DECISION: draft changed after the lost reply): settled without a business choice — neither overwrite nor discard: switch to editing the saved contact with the typed changes kept, and the rep presses Save to apply them. 11 (Cancel/reload): promise is the open form only; stated above. 12 (promotion lost-reply message): pre-existing #2973 wording, out of scope — logged as a follow-up. 13 (rollout): stated above. 14 (proof): see below. 15 (smaller design): adopted.

## Settlement of the targeted re-check (Astra, 12 findings)

1 (automatic promotion after recovery): fixed — recovery never calls the RPC; an outstanding Primary request waits for an explicit Save through the #2973 path. 2 (what "matches" compares): fixed — full outgoing-payload comparison above. 3 (four primary cases): fixed — table above. 4 (stale per-call values): the recovered row supplies `editing` and the call returns; the next Save recomputes everything. Proof: lost insert reply → recovery into the promotion state → failed promotion → third Save retries only the RPC; one `contact_added`. 5 (switch-to-Edit state): fixed as specified above; proof presses the NEXT Save and sees one scoped update and one `contact_updated`. 6 (demotion guard vs message): fixed — the message says to keep Primary checked. 7 (DECISION: rep cannot see what differs): settled without a business choice — the message names each differing saved value and the inactive state; Save never reactivates. 8 (lost-reply fixture shape): tests resolve with the real envelope (`status: 0`, `data: null`, plain error with `code: ''`) and pass through `checkMutationResult`. 9 (error matrix): tests cover both id constraint names, unnamed 23505, both primary-index names, names only in `details`, null `details`/`hint`, the legacy fallback, and assert exactly one scoped lookup only for an eligible Add insert. 10 (decoys): component tests use decoy rows (another customer's contact with the same id is impossible, so: other contacts of this customer plus a same-id row under another customer in the mock) and assert both predicates; the role smoke asserts the specific `42501` refusal for office. 11 (ref guard proof): test keeps the first insert pending, enters `save()` twice before re-render, then fails it and proves a later Save reuses the id. 12 (refresh after lost insert): fixed above and proven.

## Proof cases

Component tests in `src/components/customers/CustomerContacts.test.tsx`, with insert/select/update mocks that keep a server-side row list and honour the filters and the payload id:
- When Add is saved, the insert carries a client id; a second Save of the same open form reuses it; Add after Cancel uses a new id.
- When the first insert commits but its reply is lost (rejects with a status-0 plain object), the second Save gets a plain-object 23505 naming `customer_contacts_pkey` (and, separately, `customer_contacts_customer_id_id_key`), reads the row, sends NO update, shows "Contact added", logs one `contact_added` with the contact id, and leaves exactly one row.
- When between the two Saves the row's phone was changed by someone else (or it was deactivated, or the rep edited the form), the second Save writes nothing, switches to Edit with the typed values kept, and shows the "already saved … differ" message.
- When the scoped read fails or finds no row, the error is shown and nothing is written.
- When a plain-object 23505 names the primary-contact index, the message is "Only one active primary contact is allowed."
- Two rapid Save calls send one insert.
- The existing #2973 promotion-retry tests still pass.

Real database (local walkthrough lane, `scripts/smoke/` proof script refusing non-localhost hosts, test customer only, cleans up): signed in as an admin AND as a sales rep, insert a contact with a client id twice through supabase-js and record the exact error object (`code`, `message`, `details`) the screen will see; the scoped read by `id` + `customer_id` returns the one row; a read scoped to a different customer returns none; only one contact row exists; an office user's insert is refused (not 23505).

## Open business decisions

None. Finding 10 was settled without choosing between the two users' values: nothing is overwritten or discarded, and the rep decides by pressing Save on an explicit edit.

## Review round 1 settlement

- Failed Add refreshes and both handled recovery refreshes now start without awaiting the list read, so a hung refresh cannot keep Save, Cancel or Escape locked.
- Parameterized recovery tests cover saved changes to `phone_display` plus `phone_e164`, `phone_e164` alone, email, preferred contact method, and all three contact-role flags; each switches to Edit without another write, RPC or activity log.
- The recovered-difference message uses the already-saved heading when only Primary differs, and reports phone once: display changes take precedence; a dialing-number difference is shown only when the display matches.
- Removed the customer-switch reset branch because `CustomerDetail` remounts this component with the customer id as its key; remounting also resets the in-flight guard.
- Added coverage for Cancel after a lost reply with a never-ending list refresh, a new Add id after Cancel, the 42501 refusal, plain-object primary conflicts on Edit and promotion, no Edit recovery on non-primary 23505, expired forms, validation retry, and disabled Save/Cancel plus Escape while saving.
- The local smoke proof checks the reported id constraint and excludes both primary constraints, rejects hosted JWTs with a `ref` claim, marks skipped role probes partial with a failing exit code, and counts every contact for the disposable customer.
- Recorded the remaining #2973 activity-history and lost-promotion-wording follow-ups in the known-issues note; the changelog describes the local proof lane without stating a run status.

## Terra round settlement

- MED (hung refresh after a successful save kept the save guard held): fixed. The post-success list refresh is no longer awaited; a test with a never-resolving refresh proves the next Add saves, and fails if the await is restored.
- MED (recovered "differs" path logs only `contact_updated`) and MED (insert, failed promotion, Cancel leaves no `contact_added`): deferred, pre-existing #2973 activity-history gaps, already named in `docs/manual/known-issues.d/2026-12-04-customer-contact-add-retry-followups.md`.
- LOW (proof labels roles without checking them): fixed. The proof now reads each account's `profiles.role` and fails on a mismatch.
