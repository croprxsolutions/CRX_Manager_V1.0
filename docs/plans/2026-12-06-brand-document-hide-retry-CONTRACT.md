# Behavior contract: refuse a brand document create retry after a hide (#2552)

Facts read from `20270306170000_brand_document_links.sql` (staging, unchanged since) and the parked change.

## Outcome and authority
- Outcome: a lost-reply retry of "add a manufacturer document link" must not quietly bring back a web address an admin hid after the first save.
- Smallest change: replace the body of `change_brand_document_links` (same signature, same grants, same SECURITY DEFINER and `search_path`). No new table, lock, timer or job. Two screens (Product Detail links editor, Setup workbook panel) recognise the new refusal and reload.
- Who may act is unchanged: signed-in active profile; non-admins may only report. The replay path still re-checks admin for non-report changes.
- Screen sends only locators and the request key; the server derives the actor and compares the exact request intent.

## State and failure
- Rule: a retry (same key, same request) of a create whose normalized web address was hidden after the original save is refused with `BRAND_DOCUMENT_HIDDEN`. An unchanged retry with no hide returns the original response. A fresh key (an intentional re-add) still works.
- New receipts remember which matching hidden rows existed at the original save (`hidden_link_ids`), so only hides made later count.
- Existing rows: receipts written before this change have no `hidden_link_ids`; they fall back to "hidden after the receipt's creation time". A hide and create in one request share a transaction timestamp, so that case still replays. Known limit: a hide whose transaction began before the save and committed after it can have an earlier timestamp and be missed, for those old receipts only (receipts expire after 24 hours).
- Timing: the first save holds the brand row lock. Two simultaneous retries of one key serialise on that lock exactly as before this change; the loser gets the existing stale-version refusal. Not changed here.
- Edits and report actions are not create-only replays and are untouched.
- No undo or history change: refusal writes nothing.

## Delivery
- One database change plus two screens that only add a recognised message. Screens are compatible with the old function (it never returns the new message), so order does not matter. The function must be applied live before the refusal is visible.
- Rollback: restore the previous body from `20270306170000_brand_document_links.sql` in a forward migration; receipts keep working because the old reader ignores the extra field.

## Proof cases
- When a create is saved, an admin hides that address, and the same request key is retried, then the retry is refused and the link stays hidden.
- When the same retry happens with no hide, then the original response returns.
- When a fresh key adds the same address after a hide, then it succeeds, and retrying that second request is also not refused.
- When a receipt predates the change and a hide came after it, then the retry is refused.
- When a non-admin retries a non-report change, then it is still `ADMIN_REQUIRED`.
- Proof: `node scripts/smoke/prove-brand-document-link-followups-real-schema.mjs` on disposable Docker Postgres, plus the screen tests.

## Open business decisions
None. Refusing (rather than silently re-adding) a hidden address is the recorded intent of #2552.

## Cold challenge (Astra) dispositions
- Old-receipt timing, both directions (findings 2, 3, 12): accepted and narrow. It affects only receipts written before this change, which expire within 24 hours. The missed-hide direction is today's behavior; a false refusal asks the admin to reload and re-add with a fresh key, which always works. Named in the migration record.
- Mixed batch (4): a replayed batch holding a create is refused as a whole by design. Product Detail sends one change per request; the workbook asks for a fresh preview and download before saving again.
- Hide history (7): the save, report, hide and dismiss actions have no restore path (checked in the function), so a hidden row stays hidden and its ID is stable evidence.
- Concurrent retries (5) and a hide during a receipt hit (6): lock behavior is unchanged; a hide committed after the replay read is a later event.
- Screen recovery (9, 10, 13, 14): both screens recognise the message, reset the key and reload (screen tests). Old screens against the new function show the generic error and nothing is written. A same-key retry stays refused after someone else re-adds; the reload shows the current link.
- Rollback (15): restoring the old body restores the old behavior; accepted.
- Replay authorization (11) and URL spellings (8): unchanged from the existing function; the check reuses the helper's own URL normalizer.
- Smaller design (17): rejected; the stored hidden-ID list is already the smaller design (no new table or lock).
- Proof (16): the real-schema Docker proof passes. Two-connection ordering tests not added; lock ordering is unchanged from the existing function.
