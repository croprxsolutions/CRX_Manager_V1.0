# Behavior contract: a stale who-pays save is refused once (known issue 2026-11-25, Field Setup #2558 follow-ups)

Facts (read at staging b2c25a85c): `set_field_billing_split` (`20270305190000`) takes the field row `FOR UPDATE` inside the internal writer, but never compares what the user saw. The screen compares before saving with a separate read (`FieldSetup.tsx` handleSave), so a save landing between the read and the write is not warned about. Decision (Mason, "4 stop", 2026-12-01): the database refuses a stale second save ONCE; the screen shows what changed and the user confirms to save anyway. A one-time confirm, never a hard block.

**Outcome.** `set_field_billing_split` gains `p_seen jsonb DEFAULT NULL` = `{"version_id": uuid|null, "notes": [{"customer_id", "notes"}]}`: what the user's screen last showed. NULL = no check (old tabs, new fields, Chem Man import): behaviour unchanged. The replaced function keeps its name, grants, `p_idempotency_key` replay behaviour and body; the old 6-argument form is dropped in the same migration (a second overload would make named calls ambiguous); old tabs still work because the new argument has a default.
- Under the field row lock, when `p_seen` is sent: (a) if a split is being saved and the field's newest version (highest version number) is not `version_id`, refuse `FIELD_SPLIT_CHANGED_SINCE_LOADED`; (b) for each note being saved, if the saved note differs from the seen note and from the incoming note, refuse `FIELD_PAYER_NOTE_CHANGED_SINCE_LOADED`. Same rules the screen already uses before saving.
- "Confirm" = the screen shows the change, then resends with `p_seen` set to the state it just showed. If someone saves again in between, it is refused again (a later change still warns). No override flag exists.
- Who: unchanged (admin, sales rep with Fields & Maps). The server derives everything; `p_seen` is only a comparison baseline, grants nothing and cannot widen what is written.

**Timing.** The replay lookup runs before the check, so a lost-reply retry of an own save still returns the stored result. A refused call rolls back whole (no key stored, no version, no note). Two tabs saving at once: the second waits on the field lock, then is refused if the first changed what it saw. Screen: on the refusal it re-reads, shows the existing "changed since you opened this field" dialog, and "Save mine anyway" resends with the new baseline. The retry key includes `p_seen`, so the confirmed resend is a new request (not an idempotency conflict).
**Existing rows / rollout.** No data change. Readers unaffected. Old screens send no `p_seen`.
**Small fixes in the same PR (screen only):** (1) a failed pre-save read no longer skips the warning (the database check catches it); (2) after a failed save whose refresh shows the saved state moved, earlier unconfirmed retry keys for that field are dropped, so A to B to A to B cannot replay an old result; (3) with browser storage full, a retry keeps its key (in-memory copy is read first).
**Not done (stay in the known-issues file):** one call for `save_field` plus `set_field_billing_split`; print check of the applicator-directions link.

**Proof cases (real-schema Docker harness + screen tests).**
1. Seen version = newest, then save: saves.
2. Another save lands after the user loaded: refused once, nothing written; resend with the new baseline: saves.
3. A note changed by someone else, user edits it: refused; a note equal to the user's own: saves.
4. No `p_seen`: saves as before.
5. Same key replayed after success with a now-stale baseline: returns the stored result.
6. Notes-only save ignores version movement.
7. Grants unchanged (authenticated yes, anon/service_role no); only one `set_field_billing_split` overload.
8. Screen: a database refusal shows the warning dialog and Save-anyway resends and succeeds; A-B-A-B writes the second B; full storage keeps one key.

No open business decisions (Mason decided above).

## Cold challenge (Astra, high, 2026-12-01): 48 findings, settled
- **Fixed in the contract/build:** whitespace rule now one rule on all three sides in SQL (any space, tab or newline trimmed); `clearSplitSaveKey` leaves an empty in-memory record so a stored key that could not be removed cannot come back; `p_seen` shape validated (malformed refused); the server fingerprint includes `p_seen` only when sent (old receipts unchanged); a conflict code is handled before the generic failure path (no error toast or incident report).
- **Refuted with evidence:** the check runs in the public wrapper but takes the field row `FOR UPDATE` first (same transaction), and the proof forces the race with two sessions; only the confirmed notes/version move in the baseline (`ack` is per customer, never the whole latest read); a refresh after a failed save moves only parts the user did not edit; "newest" is highest version number on both sides (`loadFieldSplit` sorts that way and versions are append-only); pricing notes are not used by Field Setup, so the guarantee is for payer notes (`notes`); other writers of versions or notes all go through the one internal writer (direct writes are revoked).
- **Accepted limits (stated in the decision record):** an old tab or the import that saves second is not checked (no `p_seen`); a note edited A to B to A after load is not detected (compared by text); a third change after a confirmation refuses again; `save_field` details commit before the split call, as today (the screen says so and retries only the split); a first split save on a brand-new field is unchecked.
- **Rollout:** the screen needs the new signature, so the staging DB job applies it on merge and the live apply precedes the merge to `main` (existing release rule); rollback is app first, then the function.
