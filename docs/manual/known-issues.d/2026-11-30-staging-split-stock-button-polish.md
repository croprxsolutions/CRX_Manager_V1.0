## 2026-11-30 — Split stock button polish before widening the pilot

**Severity** MED. **Area** Product Setup staging-only synthetic Split stock pilot (button). **Status** OPEN.
**Owner:** Product Setup pilot owner, before widening the pilot beyond the fake Gen Blazer product.

Sol's review of the button found no BLOCKER or HIGH. These items only affect the fake staging product, and none of them moves stock twice or saves wrong data:

- After a split, the shared product's received-cost list still shows the cancelled original order until the page reloads. Choosing it as a cost basis is refused by the database.
- If the database refuses the split for a lasting reason (for example a bill was linked after the preview opened), the dialog keeps offering Confirm. Each try is refused with no change. Closing and reopening shows the current result.
- While a confirmation is still sending, the dialog cannot be closed until the request ends.
- The button is disabled while unrelated pick lists (such as crops) are still loading or failed to load.
- Escape after opening the dialog may not return keyboard focus to the button.
- The admin-only and current-size checks in the Product Parent panel have no direct test. The database refuses non-admins regardless.

Before widening the pilot: refresh received costs after a split, clear the preview on any lasting refusal, allow closing during a save, and add the panel-level visibility test.
