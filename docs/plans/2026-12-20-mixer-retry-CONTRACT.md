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

A tab may return to Jobs before another finishes saving. Clearing the shared pending ID alone then hid the receipt in the second tab. A per-login sessionStorage copy of an observed ID survives Back and reload within that tab. This copy authorizes only a receipt lookup. Check it before opening a fresh tank and leave any different shared ID untouched. A missing receipt with a changed shared ID stops mixing for reconciliation. Never resubmit from a tab copy.

Simulated two-tab Chrome reproduced a new form after Back on 11e75352f. The regression test now requires the saved load to open instead. Compare tank code, saved products, gallons and leftover disposition with the draft. A busy message covers both a competing tab and a request continuing after leaving the page.
