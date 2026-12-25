# Good tests

Tests with a record of catching a real mistake. Each one went red on a pull request or in local
agent work between 2026-11-24 and 2026-12-24, the app code (or migration) it covers was then
changed, and it went green. That is strong evidence, not proof: the reason for each red run was
read from its log, and some logs were cut short.

**Before you delete or loosen one of these, say in the pull request what now catches the same mistake.**
The list is a floor. A test that is not on it has not been shown to be useless; it had no recorded
catch in those 30 days.

## Orders, quotes and purchasing

| Test file | What it caught |
|---|---|
| `src/pages/QuoteBuilder.test.tsx` | Book as Order not finishing, or going ahead without a confirmed frozen quote; Mark as presented not recording a version; the next quote shown as sent; a refused save that gave no reason; a price per acre on a pass with no acres |
| `src/__tests__/replayBindingBatch2CallSites.test.ts` | New Order: a retry that could make a second order, or lose the edited form |
| `src/pages/PurchaseOrderDetail.routeRace.test.tsx` | A late reply from one PO closing the Receive Items form of another |
| `src/pages/PurchaseOrderDetail.receivingReplay.test.tsx` | Cancel and Close not reachable while another receipt holds the lock |
| `src/components/inventory/PurchasingTab.test.tsx` | A small remainder dropped from an order suggestion |
| `src/contexts/BelowCostApprovalContext.test.tsx` | A second approval prompt after a refused retry |

## Money, statements and stock

| Test file | What it caught |
|---|---|
| `src/pages/ARaging.batchSelect.test.tsx` | Statement emails sent twice or to the wrong list on a retry; a customer name sent to error reporting; a batch print that skipped a mismatched statement |
| `src/pages/InvoiceDetail.test.tsx` | A payment warning carried over to the next invoice |
| `src/lib/reconciliation.test.ts` | Stock not matching after a tote fill and its undo |
| `src/pages/SalesReports.paging.test.tsx` | A double-click making two PDFs |
| `src/lib/costFields.test.ts` | Cost columns read by a screen; new columns shipped without their read grants |
| `src/lib/commissionPayoutIntentBindingMigration.test.ts` | A database call the payout check could not see |

## Field, customers and settings

| Test file | What it caught |
|---|---|
| `src/lib/beingCorrected.test.ts` | A report that read spray records without the being-corrected mark |
| `src/pages/JobDetail.staleLoad.test.tsx` | A late reply refilling a rig the user had cleared |
| `src/components/map/useMapPicture.test.tsx` | The map switching picture at the wrong time, or not falling back |
| `src/pages/CustomerDetail.test.tsx` | "Customer updated" shown when an address was kept |
| `src/pages/SettingsPage.saving.test.tsx` | An abandoned Add User draft coming back |
| `src/lib/errorSanitizer.test.ts` | Raw database codes shown to staff |

## Contracts and agent guards

| Test file | What it caught |
|---|---|
| `src/lib/rpcContracts.test.ts` | New database actions with no double-submit protection on record |
| `.claude/hooks/codex-bot-review-lib.test.mjs` | A merge check that stopped passing on its advice |
| `.claude/hooks/migration-prerequisite-lib.test.mjs` | A live apply that did not re-check its order last |
