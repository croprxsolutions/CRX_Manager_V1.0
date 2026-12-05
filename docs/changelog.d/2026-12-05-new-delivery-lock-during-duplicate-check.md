## 2026-12-05 - New Delivery locks the form during the duplicate-delivery check

- `src/pages/NewDelivery.tsx`: pressing Schedule Delivery now locks the form (fieldset disabled, button reads "Scheduling...") before the duplicate-delivery lookup, not after it. On a slow connection, an edit typed during the lookup was shown on screen but not saved. The form unlocks again if the lookup fails or finds an active delivery, so the warning can be answered. A thrown lookup error now also unlocks it.
- Proof: new `NewDelivery.duplicateCheckLock.test.tsx` (3 tests) holds the lookup open; the lock test fails on the old code and passes now. All 10 NewDelivery tests, tsc and eslint pass.
- Not verified: a real slow network in the browser.
- Closes #2925.
