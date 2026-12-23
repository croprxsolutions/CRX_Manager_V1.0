# Safe-save rollout: batch list and ledger

Every save found in the app, and what happens to it. Follows `2026-12-22-safe-save-PLAN.md` (steps 3 and 5 to 8 now, step 4 later).

- **Re-checked:** 2026-12-22 against staging `1bb8e97e4a`, by scanning `src/` for every database function call and table write: 408 saves in 151 files. The plan's "about 380" was an estimate.
- **How sure:** the list of saves is from the code. Which batch an issue belongs to was read from its title, except the ones in P1, which were read in full. Each later batch re-reads its own code and issues before its contract.
- **Merging:** nothing merges while the rollout is paused. See "To resume".

## Paused on 2026-12-23

The rollout is paused by Mason's decision. No new batch starts, and the P1 pull request stays open without landing. The trial's screens (pull request 4499) carry on separately, from their own session. Whoever picks this up may change it or drop it.

**Built (P1 only, the Inventory page).** Three stacked branches:

| Branch | Holds | Where |
|---|---|---|
| `claude/safe-save-inventory-db` | Migration `20270502160000`, its undo, smoke test and database proof | Pull request 4642, head `005ee0da1e` |
| `claude/safe-save-inventory-screen` | The above, plus the Inventory page, its tests and browser cases, and this ledger | On GitHub, no pull request |
| `claude/safe-save-rollout` | The above, plus the lint rule and its list of 304 existing calls | On GitHub, no pull request |

**Proven.** Database proof passed and Sol clean at `005ee0da1e`. The final screen code is `85e5c30d89`; only docs changed after it. On it the full suite passed (14206 passed, 124 skipped, 0 failed), and so did the 20 browser cases on a local copy (`f477b40b93` on the rollout branch). 36 guards were broken on purpose, one at a time, over the last two versions. The tests caught 35. The other, the Add window's own busy flag, backs up a lock in `useSafeSave`.

**Not proven.**

- Nothing has been applied to staging or production, and nothing was tried on staging.
- The screen branch has had no Sol review. A fresh Claude reviewer read it in four rounds on 2026-12-23: no BLOCKER or HIGH, 4 MED and 27 LOW. All were fixed that day, except the ones written down as accepted limits in the contract or in the follow-ups file. The fixes for the last five, all LOW, were tested but not reviewed again.
- Issues 4334 and 4639 are still open. The screen branch is built to fix them, but their steps have not been re-run on staging.
- Mason has not looked at the Inventory page's new messages.
- Batches P2 onward are only a list: no contract, no code.

**To resume.** Mason wants this to land later in the `Dev` branch, not in staging (2026-12-23). Staging is only for Taha's release until then. On that day both unfinished branches merged into `Dev` and staging without conflicts.

1. Get Mason's go-ahead and Max's answer: inventory is his team's area, and he was asked whether to take this over, change it or drop it. Check that nobody else is changing the Inventory page.
2. `Dev` must accept pull requests first (pull request 4652), and someone must have decided who merges into it.
3. The trial's screens (4499) go in first, wherever this goes. If they are dropped, stop: P1 needs their hook, `src/hooks/useSafeSave.ts`.
4. Point pull request 4642 at `Dev`. Bring `Dev` into its branch only if it conflicts. Restamp the migration if `Dev` has a newer one. The migration refuses to run if any of the 18 functions it relies on has changed; if so, re-read those functions before updating the pins.
5. Run the database proof again, then Sol: its clean result from 2026-12-23 lasts 24 hours. Land the database half.
6. Bring `Dev` into the screen branch. Run the full suite, the browser cases and Sol, then open its pull request. Land it soon after the database half.
   - Sol counts every earlier run on the code a branch contains, the trial's and the database half's included. On 2026-12-23 the screen branch already stood at round 6, so Sol refuses to start until Mason says yes to another run and that is recorded as `docs/reference/sol-proof-mechanics.md` describes.
7. Then the lint rule. Regenerate its list first, since new saves will have been added.
8. Re-run the steps of 4334 and 4639 on a test copy of the app, then close them.

**To drop it.** Close pull request 4642 and delete the three branches. Nothing is applied anywhere, so there is nothing to undo. Issues 4334, 4639 and 4640 stay open: they describe the page as it is today.

## Where it stands

While the rollout is paused, "Waiting" below means not started.

| Batch | What | Saves | Status |
|---|---|---|---|
| Trial | Blend Recipes, New Delivery | 3 | Database half (4491) on staging; screens (4499) open |
| P1 | Inventory page: Add Inventory, Release a hold, Delete an item | 3 | Paused: built and tried on a local copy; database half open as 4642 |
| P2 | Purchase order actions: submit, cancel, close short, correct cost, reverse a receipt | 7 | Waiting |
| P3 | Purchase order save: new and edit | 3 | Waiting |
| P4 | Cycle counts, stock clean-up, tote fill, inline reorder points | 12 | Waiting |
| F1 | Field work: loader worksheets, applied records, lots, review | 17 | Waiting |
| F2 | Job Detail, crews, job batches and tags | 22 | Waiting |
| F3 | Deliveries: edit, cancel, reassign, complete, quick delivery | 23 | Waiting |
| F4 | Fields, field setup, markers, blend tickets | 20 | Waiting |
| S1 | Settings, money settings first | 5 | Waiting |
| S3 | Vendors, vehicles, licenses, team notes | 21 | Waiting |
| S2 | Products, chemistry, labels, supplier pricing | 72 | Waiting |
| C1 | Customers: details, documents, facts, interactions | 12 | Waiting |
| C2 | Returns: create, approve, reject, cancel, receive | 6 | Waiting |
| Held | Quotes and orders | 39 | Held until the December 29 release |
| Held | Invoices, payments, vendor bills, commissions, closing | 76 | Held until the December close and the year-end release |
| Left alone | See the reasons below | 67 | Done: nothing to move |

**Overlap on 2026-12-22.** The open pull requests to staging (4491, 4487, 4479, 4472, 4471, 4341) do not touch the P1, P2, P3 or P4 screens.

**The automatic check (step 3)** is built: a lint rule, next to the repeat-bug checks that landed in pull request 4437, refuses any new save outside `useSafeSave`. The saves that exist today are on a list that may only shrink. It goes in after P1's screen, because the list is counted with P1 moved.

## What P1 still has to do

Done 2026-12-23, after the trial's database half merged: branches up to date, migration restamped to `20270502160000`, its own checks and the reverse's made stricter, database proof and browser cases run again.

1. Database half first, screen half soon after. Ask people to refresh open tabs.
2. Re-run issue 4334's steps on staging, then close it.
3. The rest is in `docs/manual/known-issues.d/2026-12-23-safe-save-inventory-followups.md`.

## What the automatic check does not see

It catches the ordinary way of writing a save. A reviewer still has to look for these:

- A changing function that takes no request key (the hard rules require one), and direct table writes.
- A call whose function name is a variable, when its arguments show no request key.
- A `send` function in a file that uses the hook, but never handed to it.
- One listed save swapped for another in the list. The total stays the same, but the change shows in the list file.

## Batches

An issue is closed only after its own steps are re-run on the finished screen.

### P1: Inventory page: Add Inventory, Release a hold, Delete an item

Built. Contract: `2026-12-22-safe-save-inventory-CONTRACT.md`. Database half first.

Issues: #4334.

| File | Saves |
|---|---|
| `pages/InventoryPage.tsx` | `release_inventory_hold`, `manual_inventory_add`, `retire_inventory_item` |

### P2: Purchase order actions: submit, cancel, close short, correct cost, reverse a receipt

Cancel and submit are tied to the exact request already. Check that nothing else reads the reversal receipt first.

Issues: #4279, #4285, #4387.

| File | Saves |
|---|---|
| `components/receiving/ReceivingLogPanel.tsx` | `reverse_receiving_record` |
| `pages/PurchaseOrderDetail.tsx` | `reverse_receiving_record`, `set_purchase_order_item_costs`, `submit_purchase_order`, `cancel_purchase_order`, `close_purchase_order_short` |
| `pages/PurchaseOrders.tsx` | `cancel_purchase_order` |

### P3: Purchase order save: new and edit

`save_purchase_order` must first be tied to the exact request, and must refuse when someone else changed the order (#2681). Largest of the purchasing batches.

Issues: #2475, #2681, #3612, #3914, #3916, #3919, #3811, #4283, #4395, #4398, #4399, #4428, #4429.

| File | Saves |
|---|---|
| `pages/NewPurchaseOrder.tsx` | `save_purchase_order`, `submit_purchase_order` |
| `pages/PurchaseOrderDetail.tsx` | `save_purchase_order` |

### P4: Cycle counts, stock clean-up, tote fill, inline reorder points

Inline reorder points are direct table writes in a loop, so they need a database function first.

Issues: none found.

| File | Saves |
|---|---|
| `components/integrity/IntegrityCleanupPanel.tsx` | `reconcile_negative_inventory`, `mark_inventory_row_verified`, update on `integrity_alerts` |
| `lib/toteFill.ts` | `fill_tote_from_bulk`, `reverse_tote_fill` |
| `pages/CycleCounts.tsx` | `create_cycle_count`, `update_cycle_count_item`, `complete_cycle_count` ×2, `cancel_cycle_count`, `reverse_completed_cycle_count` |
| `pages/InventoryPage.tsx` | update on `inventory` |

### F1: Field work: loader worksheets, applied records, lots, review

Loader worksheets are direct table writes. Unpushed work for #3922 is in `C:\CRX_wt\on-3922`: resume it. Wait for pull request 4479 (lots).

Issues: #3888, #3895, #3925, #3929, #4000, #4474.

| File | Saves |
|---|---|
| `components/jobs/AppliedRecordsManager.tsx` | `save_job_applied_record`, delete on `job_applied_records` |
| `components/jobs/FieldWorkReview.tsx` | `close_field_remaining_acres`, `link_field_work_pass_field`, `close_field_job`, `review_field_work_pass`, `end_field_job_unsprayed` |
| `components/jobs/LoaderWorksheetsPanel.tsx` | update on `job_loader_worksheets` ×6, insert on `job_loader_worksheets`, delete on `job_loader_worksheets` |
| `components/jobs/TankMismatchFlags.tsx` | `accept_field_tank_mismatch` |
| `lib/lotRpc.ts` | `set_application_record_lots` |

### F2: Job Detail, crews, job batches and tags

Issues: #2459, #2909, #3921, #3966, #3967, #4390, #4401, #4486, #4490, #3727.

| File | Saves |
|---|---|
| `components/jobs/GroundCrewsManager.tsx` | insert on `ground_crews`, update on `ground_crews`, delete on `ground_crews`, insert on `ground_crew_members`, delete on `ground_crew_members` |
| `components/jobs/JobBatchAssignModal.tsx` | insert on `job_batches` |
| `components/jobs/JobBatchesManager.tsx` | insert on `job_batches`, update on `job_batches`, delete on `job_batches` |
| `components/jobs/JobTagsManager.tsx` | insert on `job_tags`, update on `job_tags`, delete on `job_tags` |
| `pages/JobDetail.tsx` | `record_job_pre_notifications`, `confirm_job_notification_sent` ×2, `record_job_post_notifications`, `assign_job_applicator`, `save_job`, `start_job` ×2, `complete_job`, `save_blend_recipe` |

### F3: Deliveries: edit, cancel, reassign, complete, quick delivery

Issues: #2923, #3375, #3376, #3475, #3664, #4169, #4172, #4173, #4393, #4408, #4448, #4450, #4462.

| File | Saves |
|---|---|
| `components/deliveries/FixDeliveryModal.tsx` | `fix_delivery` ×2 |
| `components/deliveries/QuickDeliveryModal.tsx` | `create_quick_delivery` |
| `lib/deliveryBrands.ts` | `set_delivery_brands` ×2, `correct_delivery_brands` ×2, `review_typed_brand` |
| `lib/receiptsToCheck.ts` | `close_delivery_receipt` |
| `pages/Deliveries.tsx` | `start_and_complete_delivery`, `batch_cancel_deliveries`, `batch_reschedule_deliveries`, `reassign_delivery` |
| `pages/DeliveryDetail.tsx` | `edit_delivery`, `cancel_delivery`, `void_delivery`, `reassign_delivery`, `create_followup_delivery`, `confirm_delivery`, `complete_delivery` |
| `pages/DeliveryRemainders.tsx` | `create_followup_delivery` |
| `pages/FieldStop.tsx` | `confirm_delivery`, `complete_delivery` |

### F4: Fields, field setup, markers, blend tickets

Wait for pull request 4487 (blend tickets).

Issues: #3094, #4354, #4355.

| File | Saves |
|---|---|
| `components/blendtickets/ManualTicketCreate.tsx` | `create_blend_ticket` |
| `lib/fieldMarkerData.ts` | insert on `field_obstacles`, update on `field_obstacles`, delete on `field_obstacles` |
| `pages/BlendTicketDetail.tsx` | `save_blend_ticket`, `batch_approve_blend_tickets`, `batch_reject_blend_tickets`, `save_blend_ticket_fields`, `create_application_record_from_blend_ticket`, `reverse_application_record` |
| `pages/BlendTickets.tsx` | update on `blend_tickets`, `batch_approve_blend_tickets`, `batch_reject_blend_tickets` |
| `pages/FieldDashboard.tsx` | `save_field_crop_history` |
| `pages/Fields.tsx` | delete on `fields`, `link_fields_to_parent` |
| `pages/FieldSetup.tsx` | `set_field_billing_split`, `save_field`, `set_field_boundary`, `set_field_override_acres` |

### S1: Settings, money settings first

Direct table writes. Unpushed work for #3792, #3793 and #3795 is in `C:\CRX_wt\on-3793`: resume it.

Issues: #3085, #3792, #3793, #3795.

| File | Saves |
|---|---|
| `pages/SettingsPage.tsx` | insert on `app_settings`, update on `app_settings`, upsert on `app_settings`, `admin_update_profile` ×2 |

### S3: Vendors, vehicles, licenses, team notes

Issues: none found.

| File | Saves |
|---|---|
| `components/dashboard/CallbackAssignmentModal.tsx` | update on `team_notes` |
| `components/team/CallbackOutcomeModal.tsx` | `record_team_callback_outcome` |
| `components/team/CommentsSection.tsx` | insert on `team_note_comments`, update on `team_note_comments` ×2 |
| `components/team/saveTeamNote.ts` | insert on `team_notes`, update on `team_notes` |
| `components/team/TagsManager.tsx` | insert on `note_tags`, insert on `team_note_tags`, delete on `team_note_tags` |
| `pages/Compliance.tsx` | update on `applicator_licenses`, insert on `applicator_licenses` |
| `pages/TeamBoard.tsx` | update on `team_notes` ×2, `complete_team_note` |
| `pages/VehicleDetail.tsx` | insert on `vehicles`, update on `vehicles` |
| `pages/Vehicles.tsx` | delete on `vehicles` |
| `pages/Vendors.tsx` | `save_vendor`, `delete_vendor`, `reactivate_vendor` |

### S2: Products, chemistry, labels, supplier pricing

Pull request 4341 touches `ProductDetail.tsx`.

Issues: #3368, #3930, #3944, #4007, #4313.

| File | Saves |
|---|---|
| `components/brandVsGeneric/ReferencePanel.tsx` | `set_cmp_generic_parent`, `set_cmp_copy`, `set_cmp_reference_generic` |
| `components/products/LabelAdjuvantsModal.tsx` | `set_registration_adjuvants` |
| `lib/brandDocuments.ts` | `change_brand_document_links` |
| `lib/epaProposals.ts` | `start_epa_lookup`, `set_epa_registration`, `commit_epa_proposal`, `commit_epa_proposal_batch`, `reject_epa_proposal` |
| `lib/epaRegistrationSeed.ts` | `seed_epa_registrations` |
| `lib/marginFloors.ts` | `set_product_margin_floors` |
| `lib/productBrands.ts` | `upsert_parent_brand`, `upsert_product_brand` |
| `lib/productChemistry.ts` | `set_parent_chemistry`, `correct_parent_chemistry`, `correct_parent_chemistry_from_label`, `set_parent_cost_reference`, `save_active_ingredient`, `retire_active_ingredient`, `reactivate_active_ingredient`, `commit_weights_tab`, `commit_ingredients_tab`, `promote_chemistry_proposal`, `set_active_ingredient_modes` |
| `lib/productParentProposals.ts` | `hold_product_parent_group`, `reject_product_parent_group`, `approve_product_parent_groups` |
| `lib/productParents.ts` | `create_product_with_parent`, `add_product_size`, `update_product_parent`, `set_parent_rates`, `correct_parent_rates`, `move_product_size`, `correct_product_parent_identity`, `commit_parent_rate_cutover` |
| `lib/productPricing.ts` | `create_pricing_workbook_export`, `approve_pricing_change_set`, `apply_product_cost_basis_change_set` |
| `lib/productRateLock.ts` | `set_product_rate_lock`, `correct_product_rates` |
| `lib/productSetup.ts` | update on `products` |
| `lib/productSetupWorkbook.ts` | `set_product_rates`, `apply_product_setup` |
| `lib/productUseTimings.ts` | `add_use_timing_option`, `set_use_timing_option_active` |
| `lib/productVendors.ts` | `link_product_vendor`, `unlink_product_vendor` |
| `lib/productWeights.ts` | `correct_parent_density`, `set_parent_density`, `correct_size_net_weight`, `set_size_net_weight`, `approve_weights`, `submit_liquid_density_draft`, `approve_liquid_density_draft`, `reject_liquid_density_draft` |
| `lib/rateReviewWorkbook.ts` | `commit_rate_review` |
| `lib/supplierPricing.ts` | `upsert_product_supplier_link`, `stage_supplier_price_import`, `approve_supplier_price_import`, `reject_supplier_price_import`, `stage_vendor_alias`, `review_vendor_alias`, `correct_supplier_price_observation` |
| `pages/LabelDataQuality.tsx` | update on `products` ×3 |
| `pages/LabelReview.tsx` | `commit_label_draft`, `create_label_draft` |
| `pages/ProductDetail.tsx` | `create_label_draft` |
| `pages/Products.tsx` | `set_product_active`, update on `products` |

### C1: Customers: details, documents, facts, interactions

`save_customer` must first be tied to the exact request.

Issues: #3833, #4361.

| File | Saves |
|---|---|
| `components/customers/CustomerDocuments.tsx` | update on `customer_documents`, `soft_delete_customer_document` |
| `components/customers/CustomerFacts.tsx` | `log_customer_fact`, `review_customer_fact`, `supersede_customer_fact` |
| `components/customers/LogInteractionModal.tsx` | `log_customer_interaction` |
| `pages/CustomerDetail.tsx` | `save_customer`, update on `customers` ×3 |
| `pages/Customers.tsx` | update on `customers`, `assign_customers_sales_rep` |

### C2: Returns: create, approve, reject, cancel, receive

Issue Credit is held with the money screens.

Issues: none found.

| File | Saves |
|---|---|
| `pages/Returns.tsx` | `create_return`, `approve_return`, `reject_return`, `cancel_return`, `receive_return`, update on `returns` |

### Held: quotes and orders: Quotes and orders

Taha's areas until the December 29 release.

Issues: #2319, #2810, #3441, #3444, #3536, #3560, #3565, #3647, #3653, #3661, #3715, #3731, #3754, #3755, #3756, #3796, #3845, #3861, #3868, #3933, #3949, #3950, #3951, #3952, #3954, #4119, #4140, #4159, #4214, #4229, #4231, #4235, #4423, #4433.

| File | Saves |
|---|---|
| `components/orders/LineBillSplit.tsx` | insert on `order_item_shares`, delete on `order_item_shares` |
| `components/quotes/RolloverClosePrompt.tsx` | `close_rolled_over_source` |
| `lib/orderSalesRep.ts` | `set_order_salesman` |
| `lib/quoteLifecycleRpc.ts` | `create_quote_version` ×2, `convert_quote_to_order` ×2, `restore_quote_version` ×2 |
| `pages/BlendTicketDetail.tsx` | `set_blend_ticket_product_quote_price` |
| `pages/CropPrograms.tsx` | update on `app_settings`, insert on `app_settings` |
| `pages/CustomerDetail.tsx` | `duplicate_quote` |
| `pages/OrderDetail.tsx` | `update_order_items`, update on `orders`, `set_order_sales_tax`, `cancel_order_with_notice`, `void_order`, insert on `order_shares`, delete on `order_shares`, insert on `order_item_field_allocations`, delete on `order_item_field_allocations`, `create_split_invoices_from_order`, `price_order` |
| `pages/Orders.tsx` | update on `orders` |
| `pages/QuoteBuilder.tsx` | `save_quote`, `create_planned_holds`, `save_quote_template`, `create_quote_from_template`, `rollover_quote_to_season`, update on `quotes`, `close_quote_as_applied`, `close_quote_as_short`, `revert_quote_status`, `create_job_from_quote_section`, `draw_down_quote` |
| `pages/Quotes.tsx` | `duplicate_quote`, update on `quotes` |

### Held: money: Invoices, payments, vendor bills, commissions, closing

Plan step 4. Waits for the December close and the year-end release.

Issues: #2793, #2794, #2824, #2912, #2914, #3697, #3699, #3700, #3702, #3771, #3982, #4075, #4076, #4084, #4265, #4267, #4309, #4310, #4311, #4316, #4317, #4439, #4440, #4444, #4445, #4461, #4470.

| File | Saves |
|---|---|
| `components/field-invoices/FieldInvoicesPostedPanel.tsx` | `unpost_invoice` |
| `components/field-invoices/FieldInvoicesUnpostedPanel.tsx` | `post_invoice` |
| `components/field-invoices/UnbilledApplicationsPanel.tsx` | `transfer_job_to_invoice` |
| `components/integrity/IntegrityCleanupPanel.tsx` | `create_invoice_for_unbilled_delivery` |
| `components/invoices/EarlyPayDiscountDialog.tsx` | `set_invoice_early_pay_discount` |
| `components/invoices/FinanceChargePreviewModal.tsx` | `generate_finance_charges` |
| `components/invoices/StandingDiscountControl.tsx` | `set_invoice_standing_discount` |
| `components/invoices/WriteOffModal.tsx` | `apply_write_off` |
| `components/jobs/PayerProgramLinks.tsx` | `set_job_payer_program_link` |
| `components/prepay/PrepaymentManagerPanel.tsx` | `edit_prepay_credit`, `delete_prepay_credit`, `create_prepay_check_splits`, `apply_remaining_prepayments`, `batch_apply_all_prepayments` |
| `components/prepay/PrepayWorkspacePanel.tsx` | `batch_apply_prepayments` |
| `components/prepay/useRefundOrReturn.ts` | `record_outside_refund`, `record_returned_check` |
| `lib/applicationServiceBilling.ts` | `admin_save_application_service` |
| `lib/invoicePostVersion.ts` | `post_invoice_group`, `post_invoice` |
| `lib/openingBalances.ts` | `record_opening_balance` |
| `pages/ApplicationServiceDetail.tsx` | insert on `customer_application_rates`, delete on `customer_application_rates` |
| `pages/ApplicationServices.tsx` | delete on `application_services` |
| `pages/ARaging.tsx` | insert on `ar_reminder_tracking` |
| `pages/BlendTicketDetail.tsx` | `create_invoice_from_blend_ticket` |
| `pages/CommissionPayments.tsx` | `create_commission_payment`, `post_commission_payment`, `void_commission_payment` |
| `pages/DeliveryDetail.tsx` | `create_invoice_for_unbilled_delivery` |
| `pages/FieldApplicationInvoice.tsx` | insert on `activity_feed`, `save_field_app_invoice` ×2, `update_field_app_applied_info`, `update_field_app_invoice_billing`, `post_invoice_group`, `post_invoice`, `unpost_invoice_group`, `unpost_invoice`, `void_invoice`, `delete_invoices`, `record_job_post_notifications`, `confirm_job_notification_sent`, `transfer_invoice_to_job` |
| `pages/FieldAppSplitInvoiceEditor.tsx` | `save_field_app_split_invoice`, `post_invoice_group` |
| `pages/InvoiceDetail.tsx` | `save_invoice`, `post_invoice_group`, `post_invoice`, `void_invoice`, `void_invoice_group`, `unpost_invoice_group`, `unpost_invoice`, `transfer_invoice_to_job`, `allocate_payment`, `apply_credit_memo_to_invoice`, `reverse_write_off` |
| `pages/Invoices.tsx` | `batch_void_invoices`, `delete_invoices` |
| `pages/JobDetail.tsx` | `transfer_job_to_invoice` |
| `pages/MonthEndClose.tsx` | `close_accounting_period`, `reopen_accounting_period` |
| `pages/OfficeCockpit.tsx` | `post_invoice` |
| `pages/PaymentAllocation.tsx` | `allocate_payment` |
| `pages/PaymentHistory.tsx` | `void_payment` |
| `pages/Rebates.tsx` | update on `rebate_programs`, insert on `rebate_programs`, `create_rebate_claim`, `transition_rebate_claim`, `delete_rebate_program`, delete on `rebate_claims` |
| `pages/Reports.tsx` | `create_commission_payment` |
| `pages/Returns.tsx` | `issue_return_credit` |
| `pages/VendorBillDetail.tsx` | `update_vendor_bill`, `void_vendor_payment`, `void_vendor_bill` |

### Trial

Issues: #3136, #3139, #3143, #4357, #4369.

| File | Saves |
|---|---|
| `pages/BlendRecipes.tsx` | `save_blend_recipe` ×2 |
| `pages/NewDelivery.tsx` | `create_delivery_with_items` |

## Left alone

| File | Saves | Why |
|---|---|---|
| `components/customers/BulkCustomerImport.tsx` | `save_customer` | an import or loop with partial success: stays in the screen |
| `components/customers/CustomerContacts.tsx` | `set_primary_customer_contact` | one preference, flag or tick; pressing again sets the same value |
| `components/dispatch/DispatchWizard.tsx` | `dispatch_location_with_notices` | already on its own strong recovery (useUncertainMutationIntent, usePaymentRecovery or a frozen request) |
| `components/field-app/applicatorPhoneApi.ts` | `save_field_work_pass`, `set_field_job_done` | already on its own strong recovery (useUncertainMutationIntent, usePaymentRecovery or a frozen request) |
| `components/field-app/mixerTabletApi.ts` | `confirm_field_load`, `correct_field_load`, `record_field_load_leftover` | already on its own strong recovery (useUncertainMutationIntent, usePaymentRecovery or a frozen request) |
| `components/fields/BulkFieldImport.tsx` | `save_field`, `set_field_boundary`, `set_field_override_acres` | an import or loop with partial success: stays in the screen |
| `components/inventory/BatchAdjustModal.tsx` | `adjust_inventory` | already on its own strong recovery (useUncertainMutationIntent, usePaymentRecovery or a frozen request) |
| `components/jobs/JobTagsBulkModal.tsx` | upsert on `job_tag_assignments`, delete on `job_tag_assignments` | one preference, flag or tick; pressing again sets the same value |
| `components/jobs/PrintOptionsDialog.tsx` | upsert on `app_settings` | one preference, flag or tick; pressing again sets the same value |
| `components/orders/BulkOrderImport.tsx` | `bulk_import_order` | an import or loop with partial success: stays in the screen |
| `components/products/BulkProductImport.tsx` | `apply_product_setup` | already on its own strong recovery (useUncertainMutationIntent, usePaymentRecovery or a frozen request) |
| `components/products/ProductStockSplit.tsx` | `split_product_stock` | already on its own strong recovery (useUncertainMutationIntent, usePaymentRecovery or a frozen request) |
| `components/purchase-orders/BulkPOImport.tsx` | `save_purchase_order` | an import or loop with partial success: stays in the screen |
| `components/quotes/BulkQuoteImport.tsx` | `save_quote` | an import or loop with partial success: stays in the screen |
| `components/receiving/QuickReceivePanel.tsx` | `receive_po_items` | already on its own strong recovery (useUncertainMutationIntent, usePaymentRecovery or a frozen request) |
| `components/receiving/ReceivingHubPanel.tsx` | `receive_po_items` | already on its own strong recovery (useUncertainMutationIntent, usePaymentRecovery or a frozen request) |
| `components/team/NoteAttachments.tsx` | delete on `team_note_attachments` | an upload or its record: outside the shared piece |
| `components/team/NotePhotoUpload.tsx` | insert on `team_note_attachments` | an upload or its record: outside the shared piece |
| `components/team/NotificationsPanel.tsx` | update on `notifications` ×2, delete on `notifications` | one preference, flag or tick; pressing again sets the same value |
| `components/watchdog/WatchdogFlagBanner.tsx` | `dismiss_watchdog_flag` | one preference, flag or tick; pressing again sets the same value |
| `hooks/useUncertainMutationIntent.ts` | `retire_uncertain_request` | part of the recovery itself |
| `lib/activityLogger.ts` | insert on `activity_feed`, insert on `notifications` ×2 | a background log or alert, not something a person pressed Save on |
| `lib/creditLimit.ts` | `send_direct_order_credit_notice` | a background log or alert, not something a person pressed Save on |
| `lib/customerDocumentUploads.ts` | insert on `customer_documents` | an upload or its record: outside the shared piece |
| `lib/deliveryEvidence.ts` | insert on `delivery_photos` | an upload or its record: outside the shared piece |
| `lib/editJobs.ts` | `edit_jobs` | Mason's choice: mass editing jobs sends a new request on every click |
| `lib/jobAttachmentsData.ts` | insert on `job_attachments`, delete on `job_attachments` | an upload or its record: outside the shared piece |
| `lib/notificationTriggers.ts` | `log_failed_notification`, `notify_damaged_receiving`, `notify_saved_delivery_completion` | a background log or alert, not something a person pressed Save on |
| `lib/offlineReceipts.ts` | `stage_offline_action`, `process_offline_action` | offline queue: stays separate |
| `lib/printStamp.ts` | `stamp_job_printed` | a background log or alert, not something a person pressed Save on |
| `pages/BlendRecipes.tsx` | update on `blend_recipes` | one preference, flag or tick; pressing again sets the same value |
| `pages/Dashboard.tsx` | `log_failed_notification` ×2, `release_expired_quote_holds` | a background log or alert, not something a person pressed Save on |
| `pages/DeliveryDetail.tsx` | insert on `delivery_photos` | an upload or its record: outside the shared piece |
| `pages/DispatchBoard.tsx` | `dispatch_location_with_notices` ×2 | already on its own strong recovery (useUncertainMutationIntent, usePaymentRecovery or a frozen request) |
| `pages/FieldStop.tsx` | insert on `delivery_photos` | an upload or its record: outside the shared piece |
| `pages/FieldView.tsx` | `start_job`, `complete_job` | already on its own strong recovery (useUncertainMutationIntent, usePaymentRecovery or a frozen request) |
| `pages/InventoryPage.tsx` | `create_inventory_hold`, `receive_po_items`, `adjust_inventory` | already on its own strong recovery (useUncertainMutationIntent, usePaymentRecovery or a frozen request) |
| `pages/JobDetail.tsx` | insert on `activity_feed` | a background log or alert, not something a person pressed Save on |
| `pages/Jobs.tsx` | upsert on `user_list_settings` | one preference, flag or tick; pressing again sets the same value |
| `pages/NewOrder.tsx` | `create_rush_order`, `create_direct_order_with_credit_notice` | already on its own strong recovery (useUncertainMutationIntent, usePaymentRecovery or a frozen request) |
| `pages/NewVendorBill.tsx` | `create_vendor_bill` | already on its own strong recovery (useUncertainMutationIntent, usePaymentRecovery or a frozen request) |
| `pages/Notifications.tsx` | update on `notifications` ×2 | one preference, flag or tick; pressing again sets the same value |
| `pages/PurchaseOrderDetail.tsx` | `receive_po_items_with_excess_notice` | already on its own strong recovery (useUncertainMutationIntent, usePaymentRecovery or a frozen request) |
| `pages/VendorBillDetail.tsx` | `record_vendor_payment` | already on its own strong recovery (useUncertainMutationIntent, usePaymentRecovery or a frozen request) |
| `pages/WatchdogExceptions.tsx` | `dismiss_watchdog_flag` | one preference, flag or tick; pressing again sets the same value |
