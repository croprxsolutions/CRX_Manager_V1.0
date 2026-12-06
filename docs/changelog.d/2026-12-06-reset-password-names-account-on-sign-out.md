## 2026-12-06 - Reset password: the "Check your new password" screen names the account it signs out

- Part of #3060 (item 3: Sign out on the check screen signs out whoever is signed in on this device now).

### What changed
- When a password reset can't be confirmed, the "Check your new password" screen offers Sign out. If another tab had since signed in a different account, Sign out would sign that account out with no warning.
- The screen now says "Signed in on this device as pat@example.com." above the button, and the button is announced as "Sign out pat@example.com". What Sign out does is unchanged.

### Proof
- New test in `src/components/auth/ResetPasswordPage.test.tsx`; it fails on the old code.
- Auth component tests pass (29); type check and lint are clean.

### Not verified
- Not checked in the browser. Items 1, 2 and 4 of #3060 are not changed here.
