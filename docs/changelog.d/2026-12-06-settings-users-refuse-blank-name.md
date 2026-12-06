## 2026-12-06 - Settings → Users: a blank full name can't be saved

- Follow-up from #3064 ("an admin can save a blank full name").

### What changed
- In Settings → Users → Edit User, clearing the Full Name (or leaving only spaces) now shows "Enter a full name.", marks the box invalid and turns Save Changes off until a name is typed.
- Only a changed name is checked, so a user whose stored name is already blank can still be edited in other ways. Who may edit users is unchanged.

### Proof
- New test in `src/pages/SettingsPage.saving.test.tsx`; it fails on the old code.
- Settings tests pass (27); type check and lint are clean.

### Not verified
- Not checked in the browser. The database still accepts a blank name from other callers.
