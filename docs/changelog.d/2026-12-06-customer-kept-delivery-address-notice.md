## 2026-12-06 - Customer page: says when a removed address was kept because a delivery uses it

- Part of #3099 (Screens: "Removing an address linked to a delivery reports 'Customer updated' but keeps the address").

### What changed
- Removing a saved delivery address that a delivery still uses, then saving, used to say "Customer updated" while the server quietly kept the address, so it came back with no explanation.
- The page now re-reads the addresses after the save and, when a removed one is still there, says: `Customer updated, but the address "East Farm" was kept because a delivery uses it.` (no advice to change the delivery: that would move a live delivery to another address)
- If the addresses cannot be re-read after such a save, it says "Customer updated, but the addresses could not be reloaded..." instead of a plain "Customer updated".
- The address remove button now has a name for screen readers ("Remove address 1").
- No database change; the server rule that keeps such addresses is unchanged.

### Proof
- Two new tests in `src/pages/CustomerDetail.test.tsx` (kept address warns, really removed address still says "Customer updated"); the first fails on the old code.
- Customer detail tests pass (60); type check and lint are clean.

### Not verified
- Not checked in the browser.
- New Delivery can still preselect a kept address (the other half of that #3099 line); not changed here.
