# Keep the newer tank retry reference after a late response (#4109)

## Outcome and evidence

In Chrome on staging 0615d8204d, two tabs for an invented operator opened before either stored a reference. A recorded tank A, then B recorded tank B. B survived a reload until A cleared its reference. B then reloaded empty. Only the real storage hook was exercised. No stock movement was tested.

Keep the existing one unresolved ID per operator per browser ([December 6 decision](../manual/decision-log.d/2026-12-06-mixer-tablet-tank-id-and-blank-amounts.md)). This ID locates a tank and supplies its stable retry key. It does not store amounts. Typed rows live in the form. A failed confirmation while the page stays open keeps the form. A reload rebuilds rows from the recipe. No new persistence of form contents.

## Decision and scope

Mason approved both rules on December 20, 2026. One login shares one pending tank across tabs on a tablet. The first successful save wins. A second form must show the saved load before another tank starts. Block new confirmations when the reference cannot be stored or tabs cannot coordinate. Explain how to recover without re-entering a possibly saved tank.

Keep the same per-login UUID and key format. Update useUnsettledLoadId.ts, MixerTablet.tsx its browser-only type in src/types/index.ts and tests. No separate draft storage. No changes to quantities, server writes, permissions or stock. Migration 20270413210000_field_loads_and_stock.sql checks the actor, role and job scope, binds requests to a retry key and records load and stock together. Production was not queried.

## Timing and failure

Use exclusive Web Locks per login in secure browsers, only during mix preparation or confirmation. A competing action gets a busy message immediately. Never hold the lock while a person edits. Read storage fresh inside the lock. Before opening the form, reuse the earlier free ID or create one only for an empty slot. Check the expected value again after asynchronous reads. Write and read back the reference before opening and before confirmation. An unsupported browser, denial, failed storage, invalid reference or missing profile stops the action.

On Confirm recheck the slot after plan reads. If it differs, try to display the original saved load. If unresolved, refuse the stale submission and keep typed rows visible. Changed plans check for a saved tank even after reload. Only remove the matching reference after success or established retirement. A failed cleanup must not turn confirmed success into failure. An uncertain response retains the same reference and key. Closing a tab releases its lock. Server replay protection covers a request still in flight.

## Verification and rollout

Prove matching and mismatched clears, stale forms, storage exceptions, unsupported browsers, competing actions and separate logins in automated tests. Use MixerTablet.test.tsx plus two tabs in local Chrome with simulated data. Check an outstanding save, failure, retry, navigation away and reload. Verify the saved tank opens before allowing another and late results preserve newer work. No real stock mutations.

Existing builds cannot honor new locks. Before rollout or rollback reconcile pending loads and close older mixer tabs on each tablet. Refresh every tablet and check storage and Web Locks support. The same key remains readable by either build.

## Recheck resolution

This applies to every Mixer Tablet login, including office staff using that screen. The lock spans network work for one button press. Other tabs do not wait. If a request hangs, staff can close that tab and reopen the mixer to check the retained tank. Do not time out the lock while its request can still finish.

On a conflicting confirmation show saved details alongside the still-mounted draft. Never state the new amounts were saved or allocate a second ID for them automatically. Return to jobs deliberately for a separate tank. Only a known billed or out-of-scope load retires a reference. Unknown errors preserve it. Invalid storage requires office reconciliation before clearing browser data. A cleanup failure after success leaves the saved load authoritative.

Supported targets in vite.config.ts are Chrome and Edge 107, Firefox 104 and Safari 16. Test secure localhost Chrome and simulate missing Web Locks. Plain HTTP on a LAN must block. Before any rollout verify whether field loading is enabled, reconcile active devices if so and check that cached tabs have actually updated. This draft authorizes no rollout.

## Receipt recovery during navigation

A tab may return to Jobs before another finishes saving, or sit idle while other tabs settle several tanks. Clearing the shared pending ID alone hid those receipts. Remembering only the first ID a tab saw also failed: the tab showed that older receipt, then opened a fresh tank without knowing a later one was saved.

**Rule:** before a tab may open a new ID, it must show every tank this login opened in this browser since the tab last looked.

- **Shared log.** `crx-mixer-unsettled-load:<login>:log` in localStorage lists the last 20 tank IDs, oldest first. An ID is written there, and read back, before its form opens. A log starts with one random entry that is never a tank, so an erased log is not mistaken for an empty one.
- **Each tab's place.** `...:seen` in sessionStorage is the last log entry this tab's operator has seen. It survives Back and reload. A new tab starts at the end of the log, or just before the last tank if that is pending or no operator has left its receipt yet (`...:shown` in localStorage). Earlier entries were already shown, because a tab must show them before it opens the next tank.
- **At each start.** Inside the lock, look up every later entry plus the shared pending ID. Show the saved ones together. When the server has no receipt, only the shared pending ID may be reused. If that ID was erased, the last tank in the log takes its place with the same ID and retry key, so a late save still counts once. Any other missing receipt stops for reconciliation, and never leads to a fresh ID in that tab. This compares storage directly and does not need storage events, so throttled, restored and reloaded tabs follow the same path.
- **What counts as seen.** The operator leaving the receipt with Back to jobs or tapping "I checked these loads", not the reply arriving. Closing the dialog any other way shows the tanks again. A tab reloaded or discarded first shows it again. Leaving by the menu also shows it once more. A billed or out-of-scope tank uses the same dialog and button.
- **Falling behind.** If the tab's place is no longer in the log (20 or more later tanks, or erased storage), stop. Staff check the saved loads, close that tab and open a new one.

Log IDs are for receipt lookup only, with one exception: when the shared pending ID was erased and the server has no receipt for the last logged tank, that same ID becomes the pending tank again. The shared pending ID keeps its key and format.

Not covered: another browser or device, erasing browser data while a save is unanswered and its tab is closed, and an older build still open in another tab.

Simulated two-tab Chrome reproduced a new form after Back on 11e75352f. The regression test now requires the saved load to open instead. MixerTablet.test.tsx simulates two tabs with separate sessionStorage to cover the later-tank sequence, with and without storage events. Compare tank code, saved products, gallons and leftover disposition with the draft. A busy message covers both a competing tab and a request continuing after leaving the page.
