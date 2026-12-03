# Logins and Settings behavior contract

Verified on `origin/staging` at `18a36da6b` against SettingsPage, AuthContext, the auth routes and the latest profile migrations. The five behaviors and conflict decisions are settled in the task.

- An active admin can save only the changed user fields. After checking for an exact retry, the server locks the profile row. It returns “User not found” if the requested profile is missing and refuses a save if the loaded `profiles.updated_at` is stale. A profile write advances that timestamp. A stale save keeps the draft open and refreshes the list. Older callers can omit the timestamp and keep their existing retry fingerprint. Clearing a changed phone stores NULL.
- A company save compares each changed field with its loaded value, including whether its row existed. A conflict keeps the draft and reloads the saved values for review. Confirmed writes are recorded individually so a partial save stays consistent.
- The reset page needs Supabase's recovery event for the link that opened this document. It closes on account change or departure. The password request uses the current session's access token after confirming that the session user ID matches the recovery user ID and the recovery visit is still active.
- Login and protected routes wait for an active profile for the signed-in account. Failed or inactive profiles offer Retry and Sign Out. An older profile response cannot restore access after an account switch.

- **M1, accepted.** Older cached app bundles omit the timestamp and keep their previous save behavior until they update. The live app is currently out of real use.
- **L5, accepted.** Reloading ends the reset visit. The form stays closed and tells the user to request a new link.

Proof for this local task is focused component and migration tests, typechecking and the changed-SQL validator. Pre-delivery database proof covers concurrent saves, authorized and denied callers, a legacy request and retry, and a blank phone. Deploy database first, then app.
