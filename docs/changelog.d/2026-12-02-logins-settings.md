## 2026-12-02 — Sign-in and Settings fixes

- User edits send only changed fields and refuse stale saves. The form stays open while the list refreshes. Clearing a phone removes it, and retries keep separate keys per user and change.
- A password reset requires a valid recovery link. Sign-in offers Retry and Sign Out when the account profile cannot load or is inactive.
- Company saves only the edited fields and keeps the draft when another admin saved a newer value.
- Local migration `20270415100000_admin_update_profile_stale_check.sql` adds the optional profile timestamp check and preserves existing callers. Deploy database first, then app.
