# Finished docs removed - 2026-12-23

Mason asked for a docs cleanup on 2026-12-22. 147 finished or replaced documents (one is `docs/manual/MASTER_FIX_PLAN.md`) and 105 known-issue notes were removed. `docs/manual/KNOWN_ISSUES.md` now holds accepted risks only, and `docs/manual/TO_DO_LIST.md` holds only Mason's priorities. All other open work is in [GitHub issues](https://github.com/croprxsolutions/CRX_Manager_V1.0/issues).

Each file was read in full and checked against the merged pull requests, the live migration record or the current code. Codex reviewed the list and then the exact removals.

Git still holds every file. The last commit that had them is `3b63191458ad159cf7718e2b4454d6e63036d160`. To read or restore one:

```bash
git show 3b63191458ad159cf7718e2b4454d6e63036d160:<path>
```

```bash
git checkout 3b63191458ad159cf7718e2b4454d6e63036d160 -- <path>
```

Where a current document mentioned a removed file, it now says "removed 2026-12-23" and links to the old copy. Frozen history (changelog, decision log, archive, migration records and applied migrations) was left as recorded, so it still names some of these files.

Rules that were written only in a removed document are now in [the decision log](../manual/decision-log.d/2026-12-23-rules-kept-from-removed-docs.md) or in the document named below.

## Files removed

| File | What it was | Why it went | Evidence |
|---|---|---|---|
| `docs/audits/2026-07-14-offline-receipt-browser-office-resolution-proof.md` | Proof that saved offline work and office resolution of it behave safely; the database part is live. | Finished or replaced. What still matters moved to `docs/audits/2026-07-15-offline-stage1b-rollout-verification.md`. | PR #124 MERGED 2026-07-14; migration-history rows 686, 687, 688 and 693 (20260714171331, 171800, 172135, 203709) all marked applied live. |
| `docs/audits/2026-07-14-offline-receipt-concurrency-interruption-proof.md` | Database proof that offline receipts survive two-at-once and interrupted saves. | Finished or replaced. What still matters moved to `docs/audits/2026-07-15-offline-stage1b-rollout-verification.md`. | PR #124 MERGED; migration-history rows 686 and 687 applied live; its proof runner was deleted (docs/changelog.d/2026-11-08-ki96-delete-unreferenced-tooling.md:14), so its steps can no longer be run. |
| `docs/audits/2026-07-14-workflow-review.md` | July workflow review; its five findings are fixed. | Finished or replaced; nothing in it still applies. | migration-history rows 690, 691, 692 (20260714185129, 185130, 185631) applied live; docs/app-workflow-map.html no longer names create_invoice_from_delivery (0 hits); src/lib/rpcFixtureLiveDiff.test.ts exists; follow-up migration 20260714172135_offline_action_review_resolution.sql is applied live (migration-history row 688); standing check scripts/db-invariant-sweeps/predicates/commission-admin-active.sql. |
| `docs/audits/2026-07-15-graph-workflow-analysis.md` | Workflow graph review of receiving, leftovers and cancelled-order restore. | Finished or replaced. What still matters moved to GitHub issues or a kept document; see the next table. | M1 settled by a written rule: docs/workflows/INVENTORY_RULES.md Quick Receive ("Never over-receives"; admin does it on the PO page), src/pages/PurchaseOrderDetail.tsx:178. M2 and M3: no caller in src for get_customer_delivery_remainders, restore_cancelled_order, restore_cancelled_delivery. |
| `docs/audits/2026-07-20-codex-to-claude-review-wrapper-empty-result-handoff.md` | Request to find out why three Claude reviews came back empty and blocked a release. | Finished or replaced; nothing in it still applies. | PR #179 MERGED 2026-07-20 (Supplier Pricing Phase 1b plus reviewer wrapper fix); root cause and fix at scripts/run-claude-review.mjs buildClaudeCommandArgs (hooks disabled for the headless reviewer) and parseClaudeReviewJson (an empty result is never complete); migration-history rows 761 and 764 applied live. |
| `docs/audits/2026-07-26-sections-1-11-12-protected-pr-readiness.md` | Recovered July packet on whether three review branches were ready to publish. | Finished or replaced. Any item still open is in the next table. | Its one open security item is closed by 20261027080100_number_generators_active_signed_in_only (migration-history row 997, applied live 2026-10-28) after 20260903160000 (row 910, applied live); save_field fix 20260729222311 recorded in migration-history. The do-not-apply warning for the old branch is also in the gauntlet index (2026-07-29 notes). |
| `docs/audits/2026-07-27-secdef-pricing-bypass-audit-handoff.md` | Handoff to add role checks to two pricing functions. | Finished or replaced; nothing in it still applies. | supabase/migrations/20260728182141_secdef_pricing_reads_office_only.sql (both guards plus access removal at lines 130 and 206), migration-history row 831 applied live 2026-07-28; optional cleanup done at 20260728231350 line 67; standing check office-only-pricing-secdef-gates.sql. |
| `docs/audits/2026-07-29-section9-accounting-period-race-live-refresh.md` | Reported that a bill could slip into a month while that month was being closed. | Finished or replaced; nothing in it still applies. | supabase/migrations/20261103220000_period_check_takes_month_lock.sql makes every check_period_open caller take the shared month lock; migrations.d record: applied live 2026-11-03; KI-19 closed. Bill part earlier: 20260730114102. |
| `docs/audits/2026-08-04-crm-functional-and-coverage-audit.md` | Customer-records audit: two fixed defects and seven missing features. | Finished or replaced. What still matters moved to GitHub issues or a kept document; see the next table. | PR #381; add-fact is retry-safe at src/components/customers/CustomerFacts.tsx:72-81; the new-customer similar-name warning and assigning a rep on screen are built. Still open: G1, G2, the bulk-import parts of G3 and G4, and G5, all in #4603; the portal is KI-41. |
| `docs/audits/2026-08-04-pricing-and-supplier-pricing-live-audit.md` | Live test of product and supplier pricing; both findings were repaired. | Finished or replaced. What still matters moved to `docs/reference/gotchas.md`. | scripts/smoke/smoke-supplier-cost-basis-phase2-live.sql exists; wording fix pinned by src/pages/ProductDetail.pricing-flow.test.tsx:474. |
| `docs/audits/2026-08-20-codex-verdict-dryoz-guard.md` | Review of the job chemical unit guard and exact job totals. | Finished or replaced. What still matters moved to `docs/audits/2026-08-19-codex-verdict-chem-unit.md`. | PR #436 MERGED 2026-08-25; 20260820120000 puts the unit check and server-made totals in save_job (migration-history row 891, applied live); 20260903150000_job_chemicals_persist_driver applied live 2026-09-03 (closes F06). |
| `docs/audits/2026-10-15-goal4-row-limit-inventory.md` | First list of every screen and report that stops reading at a fixed number of records. | Finished or replaced. What still matters moved to `docs/audits/2026-10-20-goal4-row-limit-inventory-refresh.md`. | The 10-20 refresh keeps every ID with its current status, place and plan. Side findings checked: over-received PO check fixed (src/components/integrity/IntegrityCleanupPanel.tsx:204-210), long scans are now refused with a message (src/lib/documentOCR.ts:46-74), dead low-stock helper is gone from src. Blend-ticket billing now uses the quote price staff picked first (20270409200000, about line 1026). The open paging work (old To-Do rows 10.1, 10.3 and 10.4) is in #4609. |
| `docs/audits/2026-10-27-shipped-work-reconciliation.md` | One-time check of 68 merged pull requests against the working lists. | Finished or replaced; nothing in it still applies. | docs/reference/migration-history.md records the migrations in its ledger table as applied live (searched each; the last-charged-prices one is filed under its live name 20261027060000). The items it left open have their own entries: KI-16, KI-30, KI-47, KI-52 and KI-72 are in KNOWN_ISSUES.md; KI-84 is in the archive. The pending email migration 20261027070000 is recorded applied. |
| `docs/audits/2026-10-28-chicago-payment-date.md` | Design and proof for dating payments by the Chicago calendar. | Finished or replaced. What still matters moved to `docs/reference/migration-history.md`. | PR #1179 merged 2026-10-31; docs/reference/migration-history.md:24 records 20261029160200 applied live 2026-10-31. The shared season helper it left on UTC time was fixed by 20261103120000, recorded applied live in docs/reference/migrations.d. TO_DO_LIST row 6.7 marks it built and live. |
| `docs/audits/2026-11-22-to-do-completed-items.md` | Original wording and proof for four finished to-do rows. | Finished or replaced. What still matters moved to `docs/audits/2026-10-28-to-do-completed-items.md`. | PRs #1387 and #1513 merged (checked). docs/reference/migration-history.md records 20261027070000 applied live. docs/reference/migrations.d has the 20261110140000 record. Row 11.7 is a Mason decision recorded in KNOWN_ISSUES KI-73. |
| `docs/audits/2026-11-26-report-bugs-ki126-129-130-proof.md` | Re-check that three month-end and profit report bugs were fixed. | Finished or replaced; nothing in it still applies. | PRs #2149 and #2242 merged. Migrations 20270206110000, 20270224120000 and 20270301180000 are on origin/main. KI-126, KI-129 and KI-130 are closed in the known-issues archive. |
| `docs/audits/2026-11-26-team-board-followups.md` | Team Board improvements left after the November redesign. | Finished or replaced. What still matters moved to GitHub issues or a kept document; see the next table. | PRs #2888 and #3001 merged 2026-12-03 (retry, reminders, announcement expiry). src/pages/TeamBoard.tsx:112 and :1662 and src/components/team/QuickTaskModal.tsx:174 ask before discarding typed text; TeamBoard.tsx :153 reads every page. Still open in code: "Paste entity UUID" at :1509. |
| `docs/audits/2026-12-02-removed-finished-docs.md` | List of docs removed on 2026-12-02 with restore commands. | Finished or replaced. What still matters moved to `docs/audits/2026-10-28-removed-finished-docs.md`. | Same kind of record as the 2026-10-28 list, which stays. Restore commit is b699e3e6c. |
| `docs/audits/2026-12-02-to-do-completed-items.md` | Original wording and proof for three finished to-do rows. | Finished or replaced. What still matters moved to `docs/audits/2026-10-28-to-do-completed-items.md`. | PRs #2149, #2210 and #2330 merged (checked); 20270206110000 is on origin/main; KI-195 is closed in the known-issues archive. |
| `docs/audits/2026-12-06-removed-retired-docs.md` | Record of one removed doc with its restore command. | Finished or replaced. What still matters moved to `docs/audits/2026-10-28-removed-finished-docs.md`. | One table row and one restore commit (24393dce9eaf41fd02f2da61660a86c3ee41740f); no other doc points here. |
| `docs/audits/2026-12-09-issue-2916-parked-draft.md` | Parked plan to stop an old blend ticket being saved onto a new one. | Finished or replaced; nothing in it still applies. | PR #3424 merged 2026-12-10 and fixes #2916 (closed). src/pages/BlendTicketDetail.tsx:103 now opens each ticket as a fresh editor. |
| `docs/audits/2026-12-09-parked-issues-handoff.md` | Status note for issues parked on 2026-12-09. | Finished or replaced. Any item still open is in the next table. | Checked every issue and PR it names except #3305, #3342, #3146 and #3358, which it cites only as overlaps or proof: PRs #3343, #3345, #3346, #3347, #3348, #3362 and #3365 merged 2026-12-10; issues #2916, #2928, #2969, #3225, #3222, #3057, #2948, #3221, #3356, #3357, #3359, #3360 and #3364 are closed. |
| `docs/audits/business-workflow-review-2026-07/journeys.md` | Seven day-in-the-life walkthroughs from July 2026 that fed the workflow findings. | Finished or replaced. What still matters moved to `docs/audits/business-workflow-review-2026-07/report.md`. | Main pains fixed: src/pages/FieldView.tsx:712,833; src/pages/FieldStop.tsx:571,944; src/components/dispatch/DispatchWizard.tsx:662; src/pages/JobDetail.tsx:118-120; src/components/layout/Sidebar.tsx:105-219. |
| `docs/audits/business-workflow-review-2026-07/live-app-anchors.md` | Notes from clicking through the live app during the July 2026 review. | Finished or replaced. What still matters moved to GitHub issues or a kept document; see the next table. | src/components/UpdatePrompt.tsx (update notice); src/components/layout/Sidebar.tsx:105-219 (menu regrouped); src/pages/Deliveries.tsx:2047-2057 (customer filter is still a plain dropdown). |
| `docs/audits/business-workflow-review-2026-07/proposals.md` | Proposed menu, home-screen and workflow redesigns from the July 2026 review. | Finished or replaced. What still matters moved to `docs/audits/business-workflow-review-2026-07/report.md`. | src/components/layout/Sidebar.tsx:105-237 (nine groups plus applicator and driver menus); src/components/auth/RoleLanding.tsx:16-31 and src/App.tsx:121 (role home screens); src/components/layout/TopBar.tsx:15-23 (New menu). |
| `docs/audits/gauntlet/2026-06-17-sections-02-15-full-gauntlet.md` | First full audit run over sections 2 to 15, June 2026. | Finished or replaced. Any item still open is in the next table. | src/lib/wpsNoticePdf.test.ts exists; migration 20260617210000 drops create_invoice_from_delivery; package.json:40 db-sweeps:live replaces the strict sweep. Its negative stock rows (KI-29) are gone: every live stock figure was zero on 2026-12-22. The opening count is in #4627. |
| `docs/audits/gauntlet/2026-07-18-sections-02-06-adversarial-loop.md` | July 18 adversarial audit of sections 2 to 6; every fix landed except one stock-shortage gap. | Finished or replaced. What still matters moved to GitHub issues or a kept document; see the next table. | Fix migrations on disk: 20260718152837, 20260718153744, 20260718154810, 20260718174018, 20260718174859, 20260718175641, 20260718203206, 20260726190515, 20260908130000, 20260911120000. Still open: src/pages/OrderDetail.tsx:597-650 and src/pages/Orders.tsx:382,406-411,454. |
| `docs/audits/gauntlet/2026-07-19-section-01-security-roles-rls-secdef-refresh.md` | July 19 refresh of the security and roles audit. | Finished or replaced; nothing in it still applies. | Both findings fixed by migrations 20260728231350 (with 20260903160000) and 20260729222311, recorded in migration-history.md:733,742. |
| `docs/audits/gauntlet/2026-07-22-section-03-inventory-holds-prebooks-deliveries-receiving-refresh.md` | July 22 refresh of the inventory audit. | Finished or replaced; nothing in it still applies. | Fixed by migration 20260722122651; guarded by src/lib/gauntletSection3InventoryGuards.test.ts. |
| `docs/audits/gauntlet/2026-07-25-section-11-pdfs-compliance-documents-refresh.md` | July 25 refresh of the PDF and compliance-document audit; some test gaps remain. | Finished or replaced. What still matters moved to `docs/audits/2026-08-04-test-coverage-analysis.md`. | src/pages/JobDetail.tsx:1492-1520 refuses a worker-protection notice with missing label data; src/lib/masterMixSummaryWeights.test.ts covers the mix summary. No direct tests found for chemicalSummaryReportPdf or projectedUseReportPdf. |
| `docs/audits/gauntlet/2026-07-25-section-14-testing-prevention-refresh.md` | July 25 refresh of the testing audit; browser tests and the live database sweep still do not run in CI. | Finished or replaced. What still matters moved to GitHub issues or a kept document; see the next table. | .github/workflows/ci.yml:856-878 (browser-test job still off); package.json:40 (live sweep is manual only); .claude/hooks/session-staleness.mjs:39-47 (backup false alarm fixed). |
| `docs/audits/gauntlet/2026-07-26-section-04-quote-order-delivery-invoice-payment-lifecycle-refresh.md` | July 26 refresh of the quote-to-payment audit; it reported no findings. | Finished or replaced; nothing in it still applies. | No findings to carry. The 2026-08-05 rerun of the same section found issues and they were fixed by migrations 20260805211951 to 20260806023048. |
| `docs/audits/gauntlet/2026-07-28-section-14-testing-prevention-refresh.md` | July 28 refresh of the testing audit. | Finished or replaced; nothing in it still applies. | package.json:9 (lint allows zero warnings) and package.json:110 (react-router-dom ^7.18.8). |
| `docs/audits/gauntlet/2026-07-28-section-15-documentation-drift-refresh.md` | July 28 refresh of the documentation-drift audit; one low finding about the workflow map. | Finished or replaced. Any item still open is in the next table. | scripts/generate-workflow-map.mjs:125,259 now handles redirect-only and orphan pages. |
| `docs/audits/gauntlet/2026-08-05-section-02-money-invoices-payments-ar-refresh.md` | August 5 refresh of the money, invoices and payments audit. | Finished or replaced; nothing in it still applies. | Fixed by migrations 20260805151605 and 20260805171334, recorded in migration-history.md:2008-2009. |
| `docs/audits/gauntlet/2026-08-05-section-04-quote-order-delivery-invoice-payment-lifecycle-refresh.md` | August 5 refresh of the quote-to-payment audit. | Finished or replaced; nothing in it still applies. | Fixed by migrations 20260805211951 to 20260806023048, recorded in migration-history.md from line 2010. |
| `docs/audits/gauntlet/2026-08-06-section-05-database-drift-refresh.md` | August 6 refresh of the database-drift audit; one low finding. | Finished or replaced; nothing in it still applies. | scripts/db-invariant-sweeps/predicates/overloads.sql now groups first and skips only functions wholly owned by extensions. |
| `docs/audits/gauntlet/2026-08-06-section-06-idempotency-double-submit-refresh.md` | August review of retry keys and double-submit safety; its screen findings are fixed. | Finished or replaced. Any item still open is in the next table. | src/pages/CycleCounts.tsx sends p_expected_item_revision (CycleCounts.completionRace.test.tsx:252); src/components/fields/BulkFieldImport.perCallKey.test.tsx; src/pages/BlendRecipes.tsx:515; src/components/integrity/IntegrityCleanupPanel.tsx:552; src/lib/notificationTriggers.ts:257; keyless maintenance functions are listed with reasons in src/lib/rpcContracts.test.ts:3296. |
| `docs/audits/gauntlet/2026-08-09-section-07-commissions-splits-payouts-voids-refresh.md` | August review of commissions and payouts; both high findings were fixed. | Finished or replaced. Any item still open is in the next table. | migration-history rows 867 (20260811130000, payout retries bound to the request) and 994 (20260903150100, history-backed commission report), both applied live. |
| `docs/audits/gauntlet/2026-08-26-section-09-ap-safety-remediation-handoff.md` | Handoff for the supplier-bill safety fixes, which shipped. | Finished or replaced. What still matters moved to GitHub issues or a kept document; see the next table. | PR #500 (landed 2026-09-01); migration-history rows 901 and 902. Leftover confirmed in src/hooks/useUncertainMutationIntent.ts:670-676, which keeps the whole request when marking it resolved. |
| `docs/audits/gauntlet/2026-11-14-chemical-sales-quoting-invoicing.md` | November test run of chemical sales from quote to invoice. | Finished or replaced. Any item still open is in the next table. | Issue #1881 (its three low findings) closed 2026-11-24; the rebuild/test procedure is in scripts/local-app/README.md:93-107. |
| `docs/audits/gauntlet/sections-2-15-remediation-LEDGER.md` | July ledger of fixes from gauntlet sections 2 to 15; all agent work shipped. | Finished or replaced. Any item still open is in the next table. | Owner item MED-3 (negative stock rows, KI-29) is gone: every live stock figure was zero on 2026-12-22, and the opening count is in #4627; MED-2 (database login for strict sweeps) is covered by the two run modes in scripts/db-invariant-sweeps/README.md:141-180. |
| `docs/audits/sell-side-excellence-audit-prompt.md` | One-time instructions for the June sell-side audit. | Finished or replaced; nothing in it still applies. | Its report exists (docs/audits/2026-06-10-sell-side-excellence-audit.md). Both features it called fixed requirements are built: partial booking draws (20260610145253_partial_quote_draw_down, used at src/pages/QuoteBuilder.tsx:698) and ship now, price later (20260614144252, docs/reference/migration-history.md:1195-1200 records the batch applied live; filter at src/pages/Orders.tsx:756). |
| `docs/audits/sweeps/sweep-2026-07-26.md` | A partial first database sweep from July that came back clean. | Finished or replaced; nothing in it still applies. | Its open number-generator item was fixed by 20261027080100 (migration-history row 997, applied live 2026-10-28); newer sweeps exist (docs/manual/sweeps/bug-sweeps-2026-11-10.md). |
| `docs/loops/field-app-w1-paperwork.md` | Work brief for the printed applicator and loader sheets. | Finished or replaced. Any item still open is in the next table. | gh shows PRs 2468, 2458, 2455, 2456 and 2466 (groups 1 to 5) MERGED. Group 6 is parked and recorded in docs/plans/field-application/PROGRESS.md:152; review leftovers are at PROGRESS.md:85-89. |
| `docs/loops/owner-decisions-2026-07.md` | Six July decision packets for the owner, with the answers recorded at the top. | Finished or replaced. What still matters moved to `docs/manual/DECISION_LOG.md`. | PR 195 MERGED (payment terms); migration 20260702152000_payment_method_wire.sql is in the repo; KNOWN_ISSUES.md records the KI-30 category and vendor clean-up as completed. |
| `docs/loops/product-master-morning-report.md` | Morning report from the second Product Master night run on 2026-11-02. | Finished or replaced. What still matters moved to `docs/manual/DECISION_LOG.md`. | gh shows PRs 1266, 1272 and 1276 MERGED; KNOWN_ISSUES.md:5 records migration 20261103100000 applied live 2026-11-02. |
| `docs/manual/MASTER_FIX_PLAN.md` | 2026-11-21 snapshot of every open flaw | Finished or replaced. What still matters moved to GitHub issues or a kept document; see the next table. | Owner decision 2026-12-22; no script, hook, test or CI file reads it. Every row was matched one by one. |
| `docs/operations/2026-06-10-negative-inventory-rebase-worksheet.md` | Blank count sheet for 17 products that showed negative stock in June. | Finished or replaced; nothing in it still applies. | PR 1770 MERGED and migration 20270103150000 (KI-108) corrected the suspect table; the later negative rows (KI-29) are gone: every live stock figure was zero on 2026-12-22. The opening count is in #4627. |
| `docs/plans/2026-08-18-product-data-model-MASTER-RECORD.md` | August reasoning record behind the product data model: 43 issues, owner decisions, rejected ideas and corrected claims. | Finished or replaced. What still matters moved to `docs/plans/2026-10-29-product-GRAND-PLAN.md`. | PR #1617 (weights) and PR #1634 (chemistry) merged to main 2026-11-07/08; PRs #3947 and #3993 (Brand vs Generic) merged 2026-12-15 and are in origin/main. The remaining stages are restated in docs/plans/2026-10-29-product-GRAND-PLAN.md Stages 5-9. The parked label fields (rainfast, plant-back, 24(c)) are now in #4586. Tank-mix companions and a successor pointer were considered and declined in the grand plan. |
| `docs/plans/2026-08-18-product-data-model-PRD.md` | August requirements list for the product data model; it says itself that the build plan wins where they differ. | Finished or replaced. What still matters moved to `docs/plans/2026-10-29-product-GRAND-PLAN.md`. | PRs #1617, #1634 merged to main; #3947 and #3993 in origin/main. Unbuilt requirements (families, returns, clean-up, images) are restated in docs/plans/2026-10-29-product-GRAND-PLAN.md Stages 7, 8, 9. |
| `docs/plans/2026-10-02-sol-skip-for-low-risk-changes.md` | Old rule letting documentation-only changes skip the Sol review. | Finished or replaced; nothing in it still applies. | Commit a444831b25 is in origin/main; replaced by docs/reference/sol-required-paths.md; the decision and its later narrowing are in docs/manual/DECISION_LOG.md:3050-3053 and :2562. |
| `docs/plans/2026-10-28-product-data-model-REFRESH.md` | October refresh of the weight and ingredient plans against the code; both parts are built. | Finished or replaced. What still matters moved to `docs/plans/2026-10-29-product-GRAND-PLAN.md`. | PR #1617 merged 2026-11-07 and PR #1634 merged 2026-11-08, both to main; migrations 20261207100000_product_weights and 20261209100000_product_chemistry. |
| `docs/plans/2026-10-28-product-master-setup-edits-BACKLOG.md` | Original list of 43 product setup edits, later turned into the build sheet packages. | Finished or replaced. What still matters moved to `docs/plans/2026-10-28-product-master-BUILD-SHEET.md`. | Compared by reading both: each item maps to a package in docs/plans/2026-10-28-product-master-BUILD-SHEET.md. State of the work is in docs/manual/TO_DO_LIST.md:132 (row 2.10). |
| `docs/plans/2026-10-29-product-master-START-HERE.md` | Start guide and paste-in prompt for the Product Master loop, last updated 2026-11-03. | Finished or replaced. What still matters moved to `docs/plans/2026-10-29-product-GRAND-PLAN.md`. | The work went ahead through ordinary PRs, for example #1617 and #1634 on main. Decisions are in docs/manual/DECISION_LOG.md, which the document itself calls authoritative. |
| `docs/plans/2026-11-13-brand-paperwork-CONTRACT.md` | Rules for printing the delivered brand and its amounts on load sheets, receipts and invoices. | Finished or replaced. Any item still open is in the next table. | Commit 91b0fb9c67 (PR #1879, closes #1853) is in origin/main; wording is held by src/lib/brandPaperPdf.render.test.ts:70 and src/lib/invoiceBrandWarnings.test.ts:242. Base PR #1848 merged 2026-11-13. |
| `docs/plans/2026-11-13-priority-integrity-followups-CONTRACT.md` | Batch of small database integrity fixes for rates, brands and purchase orders. | Finished or replaced; nothing in it still applies. | PR #1880; docs/reference/migrations.d/20270120100000 applied live 2026-11-21; issues #1804 #1846 #1698 #1722 closed on 2026-11-24 with reasons. |
| `docs/plans/2026-11-13-rate-review-followups-CONTRACT.md` | Safe retry and re-confirm behaviour for the rate review workbook. | Finished or replaced; nothing in it still applies. | PR #1867; src/lib/rateReviewWorkbook.ts:52-56,210-216 (reconfirm); narrower hand-check rule superseded in docs/manual/DECISION_LOG.md:1679. |
| `docs/plans/2026-11-13-setup-chemistry-tabs-CONTRACT.md` | Chemistry tabs on the product setup workbook. | Finished or replaced. What still matters moved to GitHub issues or a kept document; see the next table. | PR #1891; issue #1796 closed; src/components/products/SetupWorkbookChemistryPreview.tsx:69 (missing CAS warning); docs/manual/DECISION_LOG.md:1674. |
| `docs/plans/2026-11-14-dry-ounce-preview-CONTRACT.md` | Rounding fix for the dry-ounce preview. | Finished or replaced; nothing in it still applies. | PR #1889; issue #1762 closed. |
| `docs/plans/2026-11-14-quote-preview-ownership-CONTRACT.md` | Quote cost previews add up in exact cents, and only the quote creator or an admin can edit a draft. | Finished or replaced. What still matters moved to `docs/plans/2026-12-13-quote-sales-rep-CONTRACT.md`. | PR #1892 checked MERGED 2026-11-17 and on main; src/pages/QuoteBuilder.tsx:490 uses computeQuoteTotals (src/lib/quoteCalc.ts:413); test src/pages/QuoteBuilder.test.tsx:596 keeps draft edits creator/admin-only. The sent/revised edit leftover is open issue #3560. |
| `docs/plans/2026-11-14-rate-retry-records-CONTRACT.md` | Keep and recover a rate review save that never got an answer. | Finished or replaced; nothing in it still applies. | PR #1886; issue #1829 closed; src/components/products/RateReviewWorkbookModal.tsx:11,84-88,151 and src/lib/pendingRetry.ts:45-55; docs/manual/DECISION_LOG.md:1679. |
| `docs/plans/2026-11-14-sales-gauntlet-CONTRACT.md` | Local browser test of the whole chemical sales journey. | Finished or replaced; nothing in it still applies. | PR #1882; scripts/local-app/README.md:96; scripts/local-app/target.mjs:35; scripts/local-app/e2e/chemical-sales.spec.ts. |
| `docs/plans/2026-11-16-sol-staging-base-CONTRACT.md` | Compare feature branches to staging in the Sol review. | Finished or replaced; nothing in it still applies. | PR #1915; both follow-ups are done: scripts/luna-review.mjs:4-5 uses staging, and .claude/hooks/codex-push-lib.mjs:1889 plus pr-merge-guard.mjs:675 check the merge base (#1913). |
| `docs/plans/2026-11-17-stock-unit-keeps-history-CONTRACT.md` | A product with any history keeps its stock unit; the database refuses the change. | Finished or replaced. What still matters moved to `docs/manual/DECISION_LOG.md`. | docs/reference/migrations.d/20270121120000_stock_unit_keeps_history.md: applied live 2026-11-21; migration is in origin/main; released in PR #1990. |
| `docs/plans/2026-11-18-ki145-bulk-customer-import-CONTRACT.md` | Fix bulk customer import for reps and for misread files. | Finished or replaced. What still matters moved to GitHub issues or a kept document; see the next table. | PR #1993; src/components/customers/BulkCustomerImport.tsx; KNOWN_ISSUES.md:1884 closes KI-145 with code lines. |
| `docs/plans/2026-11-20-grower-share-rep-cover-check-CONTRACT.md` | A rep may save a grower-share invoice only when its price covers the chemical cost. | Finished or replaced. Any item still open is in the next table. | PR #2068; docs/reference/migrations.d/20270201180000 applied live 2026-11-28 and states the whole-invoice and 51-cent rules; KNOWN_ISSUES.md KI-171 (line 1205) holds the accepted limits and follow-ups. |
| `docs/plans/2026-11-21-owner-decline-findings-PLAN.md` | Let Mason skip a Sol finding with a simple reply. | Finished or replaced; nothing in it still applies. | PR #2199; rules in docs/manual/DECISION_LOG.md:710-714 and docs/manual/decision-log.d/2026-11-24-sol-skip-exact-replies.md; docs/reference/agent-guardrails.md:186-189. |
| `docs/plans/2026-11-21-pnl-month-end-report-fixes-CONTRACT.md` | Profit and Month-End reports count commission only on the part billed. | Finished or replaced; nothing in it still applies. | PRs #2149 and #2242 checked MERGED, on main; 20270206110000 and 20270224120000 recorded applied live 2026-11-28. KI-125, KI-126, KI-129, KI-130 closed in KNOWN_ISSUES; the return leftover is open as KI-184. |
| `docs/plans/2026-11-22-sol-skip-carry-same-finding-CONTRACT.md` | Carry a skipped Sol finding forward when Sol repeats it. | Finished or replaced; nothing in it still applies. | PR #2336; .claude/hooks/sol-accept-lib.mjs:56-59; docs/reference/sol-proof-mechanics.md:48; docs/manual/decision-log.d/2026-11-23-sol-skip-carry-forward.md. |
| `docs/plans/2026-11-23-one-command-restamp-CONTRACT.md` | One command to renumber a waiting migration. | Finished or replaced; nothing in it still applies. | PR #2384; scripts/restamp-migration.mjs; docs/reference/sol-proof-mechanics.md:32; .claude/commands/ship.md:168. |
| `docs/plans/2026-11-24-better-product-labels-PLAN.md` | Original plan for manufacturer label links, SDS links and accurate weights. | Finished or replaced. What still matters moved to `docs/plans/2026-11-24-better-product-labels-CONTRACT.md`. | PRs #2507, #2564, #2633, #2688 and #2689 merged; 20270306170000_brand_document_links applied live 2026-11-28. CDMS and Greenbook refusal is at supabase/migrations/20270306170000_brand_document_links.sql:152. |
| `docs/plans/2026-11-24-better-product-labels-STEP-0.md` | Findings from the read-only check done before the label work. | Finished or replaced. Any item still open is in the next table. | The one thing it asked for, a printable blend ticket, exists: src/pages/BlendTicketDetail.tsx:2034 (BlendTicketPrintButton). Links built in PRs #2507 and #2564. |
| `docs/plans/2026-11-25-below-cost-prompt-lists-every-line-CONTRACT.md` | The below-cost approval box lists every below-cost line in a save. | Finished or replaced. What still matters moved to GitHub issues or a kept document; see the next table. | PR #2610 merged; docs/reference/migrations.d/20270310210000_below_cost_prompt_lists_every_line.md: applied live 2026-11-28, with the undo script named there. Binding the approval to what was shown was then built: 20270315073100, applied live 2026-11-28. |
| `docs/plans/2026-11-25-pricing-audit-top4-CONTRACT.md` | Pricing audit fixes: cost chart in one unit, near-cost and under-1% margin confirmation, and export pricing mode. | Finished or replaced. What still matters moved to `docs/manual/DECISION_LOG.md`. | PR #2540 merged 2026-11-25 and released in v0.2.0 (PR #2727); follow-ups in issue #2599 are closed, with leftovers in open issue #3367. |
| `docs/plans/2026-11-25-role-access-CONTRACT.md` | Send Watchdog screen changes through checked database calls. | Finished or replaced; nothing in it still applies. | PR #2636; docs/reference/migrations.d/20270310140000 applied live 2026-11-28. |
| `docs/plans/2026-11-25-supplier-quote-price-jump-warning-CONTRACT.md` | Warns when a new supplier price is more than 40% away from the approved price. | Finished or replaced; nothing in it still applies. | PR #2546 checked MERGED 2026-11-25, on main; rule and Mason date recorded in code at src/pages/SupplierPricing.tsx:157-171 and :230. Supplier Pricing follow-ups are in open issue #3368. |
| `docs/plans/2026-11-26-credit-workflow-notices-CONTRACT.md` | Sends the over-credit-limit notice from the saved order, not from the screen. | Finished or replaced. What still matters moved to GitHub issues or a kept document; see the next table. | PR #2690 checked MERGED 2026-11-29, on main; docs/reference/migrations.d/20270315150000 records it applied live 2026-12-03. Lost-reply logging is open issue #2810. |
| `docs/plans/2026-11-26-delivery-completion-notices-CONTRACT.md` | Send delivery completion notices from the server. | Finished or replaced; nothing in it still applies. | PR #2698; migration 20270315140000 applied live 2026-12-03; all three screens opt in: src/pages/Deliveries.tsx:833, src/pages/DeliveryDetail.tsx:1489, src/pages/FieldStop.tsx:669. |
| `docs/plans/2026-11-26-location-dispatch-notices-CONTRACT.md` | Send field dispatch notices from the server. | Finished or replaced. What still matters moved to GitHub issues or a kept document; see the next table. | PR #2644; docs/reference/migrations.d/20270310180000 applied live 2026-11-28; src/components/dispatch/DispatchWizard.tsx:327. |
| `docs/plans/2026-11-26-map-swap-CONTRACT.md` | Swap the map engine to MapLibre. | Finished or replaced; nothing in it still applies. | PR #2703 (commit 74839dc168); src/components/fields/ImportPreviewMap.tsx:2; docs/reference/gotchas.md:11-12. |
| `docs/plans/2026-11-26-rebate-link-validation-CONTRACT.md` | Checks that a rebate claim names a customer who was billed on the order. | Finished or replaced. What still matters moved to `docs/manual/decision-log.d/2026-11-25-rebate-claim-access.md`. | PR #2706 checked MERGED 2026-12-03, on main; docs/reference/migrations.d/20270416010000 records it applied live 2026-12-10. Follow-ups open in #2721 and #3025. |
| `docs/plans/2026-11-26-receiving-damage-notices-CONTRACT.md` | Admins get one damage notice built from the saved receipt. | Finished or replaced; nothing in it still applies. | docs/reference/migrations.d/20270310150000_receiving_damage_notices_from_receipts.md: applied live 2026-11-28, with walkthrough, proof and undo steps; called at src/lib/notificationTriggers.ts:250 in origin/main. |
| `docs/plans/2026-11-26-receiving-excess-notices-CONTRACT.md` | Admins get a notice when a receipt goes over the ordered quantity. | Finished or replaced; nothing in it still applies. | PR #2646 merged; docs/reference/migrations.d/20270311110000_receive_po_items_with_excess_notice.md: applied live 2026-11-28, with undo steps; the screen uses it at src/pages/PurchaseOrderDetail.tsx:732 in origin/main. |
| `docs/plans/2026-11-26-vehicle-logbook-registration-CONTRACT.md` | Keep aircraft registration on the logbook reports while vehicle access is tightened. | Finished or replaced. What still matters moved to GitHub issues or a kept document; see the next table. | PR #2665; migration 20270312110000 applied live 2026-11-28. |
| `docs/plans/2026-11-26-whole-order-cancellation-notice-CONTRACT.md` | Send the whole-order cancellation notice from the server. | Finished or replaced. Any item still open is in the next table. | PR #2680; migration 20270317140000 applied live 2026-12-03; src/pages/OrderDetail.tsx:866. |
| `docs/plans/2026-11-27-confirmed-program-acres-CONTRACT.md` | Reporting rule: Today and Program Tracker count only confirmed sprayed acres. | Finished or replaced. What still matters moved to GitHub issues or a kept document; see the next table. | PR #2724 merged and on main; migration 20270315180000 recorded applied live 2026-12-03. |
| `docs/plans/2026-11-27-staging-stock-split-CONTRACT.md` | Test-only trial of splitting stock into another size, since replaced by the real feature. | Finished or replaced. What still matters moved to `docs/plans/2026-12-01-split-stock-real-products-CONTRACT.md`. | PR #2797 in main; replaced by migration 20270416060000 (live 2026-12-10); no StagingStockSplit screen left in src. The two trial functions from 20270409160000 have no drop in supabase/. |
| `docs/plans/2026-11-27-today-sales-followups-CONTRACT.md` | Sales follow-ups panel on the Today page. | Finished or replaced; nothing in it still applies. | PR #2725; the panel is extended by PR #2729. |
| `docs/plans/2026-11-28-load-out-bill-navigation-CONTRACT.md` | Starting a vendor bill from a purchase order opens a clean form for that order. | Finished or replaced; nothing in it still applies. | PR #3193 checked MERGED 2026-12-07, on main. Screen only, no database change. |
| `docs/plans/2026-11-28-load-out-snapshot-CONTRACT.md` | Read To Ship supply and demand in one consistent snapshot. | Finished or replaced; nothing in it still applies. | PR #2744; migration 20270316140000 applied live 2026-12-03; src/pages/ToShip.tsx:251-254. |
| `docs/plans/2026-11-28-manager-followups-CONTRACT.md` | Manager view of overdue and unassigned callbacks on Today. | Finished or replaced; nothing in it still applies. | PR #2729; docs/manual/decision-log.d/2026-11-29-pr2729-sol-round5.md records the owner choice. |
| `docs/plans/2026-11-29-field-stock-path-retry-CONTRACT.md` | Small fix so a retried job save keeps its stock path. | Finished or replaced; nothing in it still applies. | PR #2769 merged and on main; migration 20270413210000 recorded applied live 2026-12-10. |
| `docs/plans/2026-11-30-paying-farm-confirmed-acres-CONTRACT.md` | Staff can link a job field to the paying farm plan so that farm gets credit for confirmed acres. | Finished or replaced. What still matters moved to GitHub issues or a kept document; see the next table. | PRs #2819 and #2823 merged and on main; migration 20270410160000 recorded applied live 2026-12-03; src/components/jobs/PayerProgramLinks.test.tsx; src/pages/ProgramTracker.tsx:72. |
| `docs/plans/2026-12-02-field-app-unit-gaps-CONTRACT.md` | Field invoice pricing for grams, milligrams and mismatched units. | Finished or replaced. Any item still open is in the next table. | PR #3204 merged and on main; migrations 20270419190000/190100/190200; src/pages/FieldApplicationInvoice.tsx:303. Decisions in docs/manual/decision-log.d/2026-12-06-pr3204-metric-rounding-tradeoffs.md. Sold-unit price follow-up was issue #3252, closed; remainder in open #3702. |
| `docs/plans/2026-12-02-field-billing-vendor-decides-CONTRACT.md` | On batch jobs the supplier picked decides whether a line is customer supplied. | Finished or replaced; nothing in it still applies. | PRs #2886 and #3331 merged and on main; withVendorDecidedSupply in src/lib/jobChemicalPayload.ts. Rule in docs/manual/decision-log.d/2026-12-02-field-vendor-decides-who-pays.md. |
| `docs/plans/2026-12-02-followup-delivery-remainders-CONTRACT.md` | Put undelivered items back on the list when a follow-up delivery is cancelled. | Finished or replaced. Any item still open is in the next table. | docs/reference/migrations.d/20270419200200 applied live 2026-12-10 and states each owner rule; docs/manual/decision-log.d/2026-11-22-ki188-followup-newest-first.md; PR #3239. |
| `docs/plans/2026-12-03-signin-reset-and-profile-loop-CONTRACT.md` | Fix reset-password links and the sign-in loop for unavailable accounts. | Finished or replaced. Any item still open is in the next table. | PR #3062; issues #2977 and #2978 closed; src/components/auth/AccountUnavailable.tsx. |
| `docs/plans/2026-12-03-team-board-edit-version-CONTRACT.md` | Stop two people overwriting each other on a Team Board note. | Finished or replaced; nothing in it still applies. | PR #3049; migration 20270416130000 applied live 2026-12-10. |
| `docs/plans/2026-12-04-2951-lot-save-CONTRACT.md` | Stops a stale lot editor from overwriting newer lots on an application record. | Finished or replaced. Any item still open is in the next table. | PR #3066 in main; migration 20270417025000 live 2026-12-10; src/lib/lotRpc.ts:29; rule at docs/reference/rpc-functions.md:270; #2951 closed. |
| `docs/plans/2026-12-04-customer-contact-add-retry-CONTRACT.md` | Safely retry adding a customer contact. | Finished or replaced. Any item still open is in the next table. | PR #3079; issue #2994 closed. |
| `docs/plans/2026-12-04-customer-page-access-CONTRACT.md` | Enforce the Customers page setting in the database and let Office edit customers. | Finished or replaced. What still matters moved to GitHub issues or a kept document; see the next table. | Commit 19d5566844; docs/reference/migrations.d/20270417091500 applied live 2026-12-10; issue #2976 closed. |
| `docs/plans/2026-12-04-cycle-count-reviewed-revision-CONTRACT.md` | Completing a stock count refuses if another tab changed a line since you reviewed it. | Finished or replaced. What still matters moved to `docs/workflows/INVENTORY_RULES.md`. | PR #3065 in main; src/pages/CycleCounts.tsx:277,663-665; src/pages/CycleCounts.completionRace.test.tsx; #2949 closed. |
| `docs/plans/2026-12-04-epa-change-clears-label-values-CONTRACT.md` | What happens to label values when a product EPA number changes; part 1 shipped, part 2 was dropped by the owner. | Finished or replaced. What still matters moved to `docs/plans/2026-12-22-epa-job-label-snapshot-CONTRACT.md`. | PR #3081 in main; src/pages/LabelDataQuality.tsx:157-207; issue #2952 closed 2026-12-22 as not needed (owner decision). |
| `docs/plans/2026-12-04-gh-2955-virtual-row-thresholds-CONTRACT.md` | Refuse saving stock limits on products that have no stock row yet. | Finished or replaced; nothing in it still applies. | Commit 8e5d9e02e4; issue #2955 closed; src/pages/InventoryPage.tsx:359,1250. |
| `docs/plans/2026-12-04-manual-add-admin-CONTRACT.md` | Only an administrator may add inventory by hand. | Finished or replaced; nothing in it still applies. | Migration 20270417035000 applied live 2026-12-10; issue #2950 closed. |
| `docs/plans/2026-12-04-product-detail-stale-save-CONTRACT.md` | Stops an old product page from overwriting a newer save. | Finished or replaced; nothing in it still applies. | PR #3074 in main; src/pages/ProductDetail.tsx:986; #2953 closed; limits recorded in docs/manual/known-issues.d/2026-12-04-product-detail-stale-save-followups.md. |
| `docs/plans/2026-12-04-settings-users-stale-save-CONTRACT.md` | Stop an old Settings form overwriting newer user changes. | Finished or replaced. Any item still open is in the next table. | Migration 20270416235000 applied live 2026-12-10; issues #2975 and #2980 closed; src/lib/rpcContracts.test.ts:212. |
| `docs/plans/2026-12-04-team-workload-active-caller-CONTRACT.md` | Show team workload only to people with an active account. | Finished or replaced; nothing in it still applies. | Migration 20270417045000 applied live 2026-12-10; issue #2962 closed. |
| `docs/plans/2026-12-06-brand-document-hide-retry-CONTRACT.md` | A retried save cannot bring back a brand document link that was hidden. | Finished or replaced; nothing in it still applies. | PR #3174 in main; migration 20270418120000 live 2026-12-10; src/lib/brandDocuments.ts:54; rule in docs/reference/rpc-functions.md; #2552 closed. |
| `docs/plans/2026-12-06-field-maps-groups-CONTRACT.md` | Field grouping refuses nested parents. | Finished or replaced. Any item still open is in the next table. | PR #3168 merged and on main; migration 20270418100200 recorded applied live 2026-12-10; issues #2931 and #2934 closed. |
| `docs/plans/2026-12-07-quote-builder-action-plan.md` | The first quote page upgrade plan, replaced by the master list. | Finished or replaced. What still matters moved to `docs/plans/2026-12-07-quote-page-master-list.md`. | The master list is the later scope authority. Work landed on staging in #3657, #3507, #3656, #3740, #3799, #3592, #3567, #3568, #3650; of these I viewed #3507 and #3567 on GitHub (both MERGED), the rest come from the commit history. |
| `docs/plans/2026-12-09-manual-delivery-partial-CONTRACT.md` | Make the hand-sent confirmation say it was a partial delivery. | Finished or replaced. What still matters moved to GitHub issues or a kept document; see the next table. | PR #3493 (commit ab6b9422e0) did part 1 only; supabase/functions/_shared/deliveryReceiptHtml.ts:103 still adds "Remaining items will be delivered separately." to the automatic receipt. |
| `docs/plans/2026-12-09-near-cost-followups-2599-CONTRACT.md` | A report of products priced close to cost, and exact margins in the price sheet. | Finished or replaced. What still matters moved to GitHub issues or a kept document; see the next table. | PR #3369 checked MERGED 2026-12-10; docs/reference/migrations.d/20270421100200 records it applied live 2026-12-14; issue #2599 closed. Leftover margin digits are open issue #3367. |
| `docs/plans/2026-12-09-sales-report-distinct-orders-CONTRACT.md` | The Sales Reports order card counts each order once. | Finished or replaced. Any item still open is in the next table. | PRs #3494 (database) and #3523 (screen) checked MERGED; docs/reference/migrations.d/20270423150000 records it applied live 2026-12-14; src/pages/SalesReports.tsx:287; issue #2969 closed. |
| `docs/plans/2026-12-09-supplier-jump-approved-quantity-2561-CONTRACT.md` | Show the approved package size when a supplier price jumps. | Finished or replaced. Any item still open is in the next table. | PR #3370; docs/reference/migrations.d/20270422130000 applied live 2026-12-14; src/pages/SupplierPricing.tsx:192,208; issue #2561 closed. |
| `docs/plans/2026-12-10-blend-detail-recovery-CONTRACT.md` | Blend Ticket detail recovers from failed reads and ignores late replies from another ticket. | Finished or replaced. Any item still open is in the next table. | PR #3498 merged and on main; src/pages/BlendTicketDetail.tsx:305-515; issues #3421 to #3423 closed. |
| `docs/plans/2026-12-10-blend-ticket-save-CONTRACT.md` | Opening another blend ticket starts a fresh editor so old replies cannot mix. | Finished or replaced; nothing in it still applies. | PR #3424 merged and on main; stale-reply guard at src/pages/BlendTicketDetail.tsx:305-307. |
| `docs/plans/2026-12-10-field-margin-2948-CONTRACT.md` | Field Profitability margin per acre leaves out unassigned fields. | Finished or replaced; nothing in it still applies. | PR #3417 merged and on main; src/lib/fieldProfitabilityTotals.ts used by src/pages/FieldProfitability.tsx:9; rule in docs/manual/decision-log.d/2026-12-10-field-margin-2948.md; issue #2948 closed. |
| `docs/plans/2026-12-10-job-cost-3330-CONTRACT.md` | Job lines keep their exact original cost basis; what happens to cost when the supplier changes. | Finished or replaced. What still matters moved to `docs/manual/decision-log.d/2026-12-11-issue3330-sol-round6.md`. | PR #3548 merged and on main; issue #3330 closed; src/lib/jobChemicalPayload.ts:89-109. |
| `docs/plans/2026-12-10-jobs-row-print-CONTRACT.md` | Printing one job row does not block the others on the Jobs list. | Finished or replaced; nothing in it still applies. | PR #3454 merged and on main; src/pages/Jobs.tsx:303-304; issue #3429 closed. |
| `docs/plans/2026-12-10-office-completion-weather-CONTRACT.md` | Fix weather checks when Office completes a job. | Finished or replaced; nothing in it still applies. | PR #3440; issue #3323 closed. |
| `docs/plans/2026-12-10-password-recovery-CONTRACT.md` | Make the password reset steps recover from slow or lost replies. | Finished or replaced. Any item still open is in the next table. | PR #3418; src/lib/passwordRecovery.ts; the five issues it names are closed. |
| `docs/plans/2026-12-10-phone-job-completion-version-CONTRACT.md` | A phone form opened on an older version of a job refuses to complete. | Finished or replaced. Any item still open is in the next table. | PR #3531 merged and on main; migration 20270424030000 recorded applied live 2026-12-14; phone sends the version at src/pages/FieldView.tsx:835; issue #3271 closed. |
| `docs/plans/2026-12-10-product-setup-sweep-CONTRACT.md` | Reviewed a safety-scan warning on the product setup save and recorded it as safe. | Finished or replaced. Any item still open is in the next table. | PR #3566 in main; review recorded at scripts/db-invariant-sweeps/allowlist.json:903-910. |
| `docs/plans/2026-12-10-quote-add-crop-program-CONTRACT.md` | Lets a rep add a saved crop program to a quote as Just quoting sections. | Finished or replaced. What still matters moved to `docs/plans/2026-12-07-quote-page-master-list.md`. | PR #3507 checked MERGED 2026-12-12, on main; src/lib/quoteProgramImport.test.ts:62-79 and :481 test staff-only notes and no Jobs paths. #3550-#3552 closed; follow-ups open in #3801, #4117, #4127. |
| `docs/plans/2026-12-10-sales-summary-actor-sweep-CONTRACT.md` | Review one group of database sweep findings about sales summaries. | Finished or replaced. Any item still open is in the next table. | PR #3566 (merge 704b72f5e0, per issue #3324). |
| `docs/plans/2026-12-10-settings-page-access-round-trip-CONTRACT.md` | Keep page access choices correct when a user is saved in Settings. | Finished or replaced; nothing in it still applies. | PR #3516; issue #3392 closed. |
| `docs/plans/2026-12-10-signout-timeout-CONTRACT.md` | Clear this device when sign-out hangs. | Finished or replaced. Any item still open is in the next table. | PR #3411; src/lib/db.ts:15,43; issue #3057 closed. |
| `docs/plans/2026-12-12-quote-product-reselection-CONTRACT.md` | Switching the product on a quote line loads the new product rate and says so. | Finished or replaced; nothing in it still applies. | PR #3567 checked MERGED 2026-12-13, on main; issues #3563 and #3564 closed. The product-switch rule is also written in the kept PR 7 contract (2026-12-11-quote-building-passes). |
| `docs/plans/2026-12-12-supplier-po-receiving-CONTRACT.md` | Safer receiving of supplier orders: usable goods only, unit warnings and safe retries. | Finished or replaced. What still matters moved to `docs/workflows/INVENTORY_RULES.md`. | PRs #3625 and #3638 in main; migrations 20270424080000 and 20270424090000 live 2026-12-14; src/lib/usableReceiving.ts:16-21; docs/workflows/INVENTORY_RULES.md:280; docs/manual/decision-log.d/2026-12-12-supplier-receiving.md. |
| `docs/plans/2026-12-13-epa-docs-retries-CONTRACT.md` | Safe retries for EPA lookups and customer document uploads. | Finished or replaced. What still matters moved to GitHub issues or a kept document; see the next table. | PR #3829 in main; src/components/products/EpaLookupPanel.tsx:268,350; #3468 and #3461 closed. |
| `docs/plans/2026-12-13-shared-job-allowance-CONTRACT.md` | Jobs and orders share one quoted-price balance per booking and product; how stock holds and Purchasing count them. | Finished or replaced. What still matters moved to `docs/manual/decision-log.d/2026-12-13-just-quoting-demand.md`. | PR #3751 merged, on main and in release v0.5.0; migrations 20270429050000, 20270429060000, 20270429070000; issues #3546 and #3503 closed. |
| `docs/plans/2026-12-14-quote-finite-rate-CONTRACT.md` | A bad rate leaves the price per acre blank instead of a wrong number. | Finished or replaced; nothing in it still applies. | PR #3972 checked MERGED 2026-12-15; src/lib/quoteCalc.ts:198 finiteQuoteRate. Undo steps are in docs/reference/migrations.d/20270428230900_quote_per_acre_finite_rate.md. Leftover is open issue #3970. |
| `docs/plans/sprayer-packet-feature-todo.md` | Old wish list for a printable sprayer packet, mostly covered by the Applicator Field Sheet. | Finished or replaced. What still matters moved to GitHub issues or a kept document; see the next table. | The sheet exists in src/lib/applicatorSheetPdf.ts. The line-by-line comparison and the owner check are still to do, in #4599. |
| `docs/research/2026-09-04-agent-instruction-architecture.md` | September review that made the agent instruction files short. | Finished or replaced; nothing in it still applies. | The result is in place: AGENTS.md holds the routing table, package.json:71 runs scripts/check-agent-guidance.mjs, and docs/reference/claude-model-tuning.md:9 and :55 hold the startup-context rule. |
| `docs/research/2026-11-17-bookings-flow-audit/sol-blind-report.md` | Raw 38-finding model audit of the bookings flow that the folder README checked and summarised. | Finished or replaced. What still matters moved to `docs/research/2026-11-17-bookings-flow-audit/README.md`. | Read against the folder README finding by finding; Phase A built and live: docs/reference/migrations.d/20270127110000_booking_timing_purchasing_plan.md (APPLIED LIVE 2026-11-21). README itself holds the checked findings A1 to F3. |
| `docs/research/2026-11-24-map-provider-options.md` | Comparison of map providers and engines that led to MapLibre with Google pictures. | Finished or replaced. What still matters moved to `docs/research/2026-11-24-google-maps-design.md`. | The choice is made and the map engine is built: package.json:103 (maplibre-gl), src/components/map/googleTileSession.ts; PRs #2594 and #2465 checked MERGED. The rest of the Google design, printed maps included, is still to build; the kept design lists it. |
| `docs/research/2026-12-03-usage-efficiency-review/00-brief.md` | The brief given to the helpers for the usage and efficiency review. | Finished or replaced. What still matters moved to `docs/research/2026-12-03-usage-efficiency-review/20-final-report.md`. | Review finished and acted on: PRs #3017, #3020, #3023, #3040, #3043, #3056, #3059, #3080 and #3103 all checked MERGED; what remains is in issues #3089, #3090 and #3102, all checked OPEN. |
| `docs/research/2026-12-03-usage-efficiency-review/01-usage-cost.md` | Raw notes on token use and cost for the efficiency review. | Finished or replaced. What still matters moved to `docs/research/2026-12-03-usage-efficiency-review/20-final-report.md`. | Review finished and acted on: PRs #3017, #3020, #3023, #3040, #3043, #3056, #3059, #3080 and #3103 all checked MERGED; what remains is in issues #3089, #3090 and #3102, all checked OPEN. |
| `docs/research/2026-12-03-usage-efficiency-review/02-guards-hooks-gates.md` | Raw notes on which guards and hooks slowed work down. | Finished or replaced. What still matters moved to `docs/research/2026-12-03-usage-efficiency-review/20-final-report.md`. | Review finished and acted on: PRs #3017, #3020, #3023, #3040, #3043, #3056, #3059, #3080 and #3103 all checked MERGED; what remains is in issues #3089, #3090 and #3102, all checked OPEN. |
| `docs/research/2026-12-03-usage-efficiency-review/03-github-ci-release.md` | Raw notes on GitHub checks and release steps. | Finished or replaced. What still matters moved to `docs/research/2026-12-03-usage-efficiency-review/20-final-report.md`. | Review finished and acted on: PRs #3017, #3020, #3023, #3040, #3043, #3056, #3059, #3080 and #3103 all checked MERGED; what remains is in issues #3089, #3090 and #3102, all checked OPEN. |
| `docs/research/2026-12-03-usage-efficiency-review/04-codex.md` | Raw notes on Codex use and review rounds. | Finished or replaced. What still matters moved to `docs/research/2026-12-03-usage-efficiency-review/20-final-report.md`. | Review finished and acted on: PRs #3017, #3020, #3023, #3040, #3043, #3056, #3059, #3080 and #3103 all checked MERGED; what remains is in issues #3089, #3090 and #3102, all checked OPEN. |
| `docs/research/2026-12-03-usage-efficiency-review/05-skills-rules-memory.md` | Raw notes on skills, rules and memory size. | Finished or replaced. What still matters moved to `docs/research/2026-12-03-usage-efficiency-review/20-final-report.md`. | Review finished and acted on: PRs #3017, #3020, #3023, #3040, #3043, #3056, #3059, #3080 and #3103 all checked MERGED; what remains is in issues #3089, #3090 and #3102, all checked OPEN. |
| `docs/research/2026-12-03-usage-efficiency-review/06-taha-and-building.md` | Raw notes on working with Taha and on build flow. | Finished or replaced. What still matters moved to `docs/research/2026-12-03-usage-efficiency-review/20-final-report.md`. | Review finished and acted on: PRs #3017, #3020, #3023, #3040, #3043, #3056, #3059, #3080 and #3103 all checked MERGED; what remains is in issues #3089, #3090 and #3102, all checked OPEN. |
| `docs/research/2026-12-03-usage-efficiency-review/10-combined-suggestions.md` | Combined suggestion list before the outside challenge. | Finished or replaced. What still matters moved to `docs/research/2026-12-03-usage-efficiency-review/20-final-report.md`. | Review finished and acted on: PRs #3017, #3020, #3023, #3040, #3043, #3056, #3059, #3080 and #3103 all checked MERGED; what remains is in issues #3089, #3090 and #3102, all checked OPEN. |
| `TODO.md` | Pointer page to the to-do list; its section map goes stale once that list is shortened | Finished or replaced; nothing in it still applies. | File says "moved"; every item folded into TO_DO_LIST.md on 2026-10-22 |

## Unfinished items and where they went

| From | Item | Now in |
|---|---|---|
| `audits/2026-07-14-offline-receipt-browser-office-resolution-proof.md` | Phone does not discover an office resolution by itself | #4603 |
| `audits/2026-07-14-offline-receipt-browser-office-resolution-proof.md` | Office cannot see old receipts stuck at "received"; review-list paging and count polish | #4603 |
| `audits/2026-07-14-offline-receipt-browser-office-resolution-proof.md` | Stale-tab release-note wording | #4603 |
| `audits/2026-07-14-offline-receipt-concurrency-interruption-proof.md` | No storage watch or archiving plan for permanent successful offline receipts | #4603 |
| `audits/2026-07-15-graph-workflow-analysis.md` | get_customer_delivery_remainders has no caller: use it or remove it | #4623 |
| `audits/2026-07-15-graph-workflow-analysis.md` | restore_cancelled_order and restore_cancelled_delivery have no screen: build one or retire them (KI-10 only notes the delivery one has no app caller) | #4623 |
| `audits/2026-07-15-graph-workflow-analysis.md` | Same receiving condition-badge code copied in four files (QuickReceivePanel:120, ReceivingLogMobileCards:5, ReceivingLogPanel:39, PurchaseOrderDetail:80) | #4623 |
| `audits/2026-07-15-graph-workflow-analysis.md` | Decide who may restore a cancelled order or delivery before building a screen | #4623 |
| `audits/2026-07-26-sections-1-11-12-protected-pr-readiness.md` | Correct the gauntlet index, which still calls the number generators open | corrected in this cleanup |
| `audits/2026-08-04-crm-functional-and-coverage-audit.md` | License visibility, pre-quote pipeline, duplicate check in bulk import, rep in file import, logging sent email | #4603 |
| `audits/2026-08-04-crm-functional-and-coverage-audit.md` | Customers still need reps and contact data | #4602 |
| `audits/2026-08-04-crm-functional-and-coverage-audit.md` | Merging duplicate customers | #4627 |
| `audits/2026-08-04-crm-functional-and-coverage-audit.md` | Customer type, lifecycle stage and tags (G7, low) | #4603 |
| `audits/2026-08-20-codex-verdict-dryoz-guard.md` | F07, F08, F15, F16 still named open, and exact whole-number job totals from end to end | #4583 |
| `audits/2026-10-15-goal4-row-limit-inventory.md` | reconcile_prepay_balances checks only active customers, so prepay drift on an inactive customer is never found (supabase/migrations/20260305200000_audit_safety_fixes.sql:729; newest definition found) | #4550 |
| `audits/2026-10-15-goal4-row-limit-inventory.md` | Real paging and search for the Quotes and Invoices lists | #4609 |
| `audits/2026-10-28-chicago-payment-date.md` | Prove the December 31 case in the rehearsal | #4616 |
| `audits/2026-11-26-team-board-followups.md` | Search box to link a record, workload drill-down, photo upload recovery | #2715 |
| `audits/2026-11-26-team-board-followups.md` | Picking the exact coworker in a mention: it still matches typed @words (src/components/team/CommentsSection.tsx:151) | #4605 |
| `audits/2026-11-26-team-board-followups.md` | The two open tables (tag refresh, record types, keeping the current view, who gets notices, cleanup must not delete a saved photo) are copied word for word into a comment on the issue | #2715 |
| `audits/2026-12-02-removed-finished-docs.md` | Signed-in upload and scan smoke test for the Edge Functions section | `docs/audits/gauntlet/live-foundation-gauntlet-index.md` |
| `audits/2026-12-02-to-do-completed-items.md` | Fresh check of the return approval click on the deployed app | fixed, nothing to move |
| `audits/2026-12-09-parked-issues-handoff.md` | Blend recipe duplicates | #3136 |
| `audits/2026-12-09-parked-issues-handoff.md` | Recipe editor leftovers | #3139 |
| `audits/2026-12-09-parked-issues-handoff.md` | Personal names in repo files | #3220 |
| `audits/2026-12-09-parked-issues-handoff.md` | One failing test script | #2488 |
| `audits/2026-12-09-parked-issues-handoff.md` | Older tab removes a crop | #2972 |
| `audits/business-workflow-review-2026-07/journeys.md` | Hand-made field invoice is not linked to its job | #4525 |
| `audits/business-workflow-review-2026-07/journeys.md` | Opening a job on a phone loads every customer, field and product | #4603 |
| `audits/business-workflow-review-2026-07/journeys.md` | Schedule Job carries no date or applicator | #4555 |
| `audits/business-workflow-review-2026-07/live-app-anchors.md` | Junk customer records seen in live data. | #4627 |
| `audits/business-workflow-review-2026-07/live-app-anchors.md` | The customer filter on Deliveries is still a plain dropdown with no search (minor). | #4569 |
| `audits/business-workflow-review-2026-07/proposals.md` | Schedule Job from a quote still carries over no date or applicator (same as findings.json). | #4555 |
| `audits/gauntlet/2026-06-17-sections-02-15-full-gauntlet.md` | Negative stock rows in live data. | cleared by the 2026-11-23 live data reset; read again 2026-12-23: no negative stock rows |
| `audits/gauntlet/2026-07-18-sections-02-06-adversarial-loop.md` | The order pick-list shortage flag ignores inventory holds: it uses available minus prebooked, so held stock looks free to pick. The same page uses the full stock position elsewhere (OrderDetail.tsx:484). | #4568 |
| `audits/gauntlet/2026-07-25-section-11-pdfs-compliance-documents-refresh.md` | No direct tests for the chemical summary and projected use report PDFs; the invoice summary PDF is only mocked in list tests. | #4622 |
| `audits/gauntlet/2026-07-25-section-11-pdfs-compliance-documents-refresh.md` | No test of the worker-protection notice button on Job Detail (only the helper at src/lib/jobSaveHelpers.test.ts:48). | #4622 |
| `audits/gauntlet/2026-07-25-section-11-pdfs-compliance-documents-refresh.md` | The audit never opened the finished PDFs in a real browser. | #4622 |
| `audits/gauntlet/2026-07-25-section-14-testing-prevention-refresh.md` | Browser tests are switched off in CI. | #4618 |
| `audits/gauntlet/2026-07-25-section-14-testing-prevention-refresh.md` | The live database sweep is manual and never runs in CI. | #4618 |
| `audits/gauntlet/2026-07-25-section-14-testing-prevention-refresh.md` | LOW-14.4: narrow the noisy frontend-validator warnings; the manual live database sweep | #4622 |
| `audits/gauntlet/2026-07-28-section-15-documentation-drift-refresh.md` | The app map still lists redirect-only pages as orphans | #4622 |
| `audits/gauntlet/2026-08-06-section-06-idempotency-double-submit-refresh.md` | Remainder reminders retry key | #3664 |
| `audits/gauntlet/2026-08-09-section-07-commissions-splits-payouts-voids-refresh.md` | Prove the commission as-of report on live | #4632 |
| `audits/gauntlet/2026-08-26-section-09-ap-safety-remediation-handoff.md` | Finished supplier-payment and receiving requests keep their full details in browser storage; trim or expire them (MED, non-blocking). | #4578 |
| `audits/gauntlet/2026-11-14-chemical-sales-quoting-invoicing.md` | Order void does not flag an overdue or paid invoice | #4521 |
| `audits/gauntlet/sections-2-15-remediation-LEDGER.md` | Negative stock rows need physical counts | cleared by the 2026-11-23 live data reset; read again 2026-12-23: no negative stock rows |
| `loops/field-app-w1-paperwork.md` | Print Unknown for a registered product with no EPA number (KI-206) | `docs/plans/field-application/PROGRESS.md` |
| `loops/owner-decisions-2026-07.md` | Deleting true junk records needs line-by-line approval | #4627 |
| `loops/owner-decisions-2026-07.md` | The specific junk list in packet 3 (test recipes, customers with no links, a junk vendor, bad emails) is only here | #4627 |
| `loops/owner-decisions-2026-07.md` | Exact junk-record list: 8 RTJ Recipe rows, 3 Test Mfg products, 3 Test Vendor products (confirm fake), 1 purchase order for vendor "we", about 5 invalid customer emails, zero-link customers | #4627 |
| `loops/product-master-morning-report.md` | Three behaviours the report asked the owner to confirm; no answer was found | #4628 |
| `loops/product-master-morning-report.md` | The three exact outcomes to confirm | #4628 |
| `plans/2026-08-18-product-data-model-MASTER-RECORD.md` | Parked label fields never recorded in the grand plan: rainfast, grazing, plant-back, carrier volume, mix order, PPE, 24(c)/SLN, temperature limits | #4586 |
| `plans/2026-08-18-product-data-model-MASTER-RECORD.md` | Over-label-rate warning does little until label rates are filled | #2532 |
| `plans/2026-08-18-product-data-model-MASTER-RECORD.md` | Label fields also parked: feeding restrictions, rotational crop intervals, tank-mix compatibility | #4586 |
| `plans/2026-08-18-product-data-model-PRD.md` | Return policy bulk-set options (0b.4, 0b.5) and the earlier supplier-pricing return-policy migration as the pattern to follow | `docs/plans/2026-10-29-product-GRAND-PLAN.md` |
| `plans/2026-10-28-product-data-model-REFRESH.md` | Weight per brand (one weight per group today) | #4579 |
| `plans/2026-10-28-product-master-setup-edits-BACKLOG.md` | Two products with a blank SKU, which Mason types | #4627 |
| `plans/2026-10-29-product-master-START-HERE.md` | Mason's product data checklist (section 3) | #4627 |
| `plans/2026-11-13-brand-paperwork-CONTRACT.md` | The email function must be redeployed before emailed invoice PDFs match | #2286 |
| `plans/2026-11-13-brand-paperwork-CONTRACT.md` | Not confirmed that the statement prints the delivered brand's number | #4615 |
| `plans/2026-11-13-setup-chemistry-tabs-CONTRACT.md` | Copy and paste in real desktop Excel was not verified | #4632 |
| `plans/2026-11-18-ki145-bulk-customer-import-CONTRACT.md` | No retry of unconfirmed rows, no recovery after a reload, no undo of a whole import | #4603 |
| `plans/2026-11-18-ki145-bulk-customer-import-CONTRACT.md` | Customer import cannot read a quoted value that spans several lines | #4603 |
| `plans/2026-11-20-grower-share-rep-cover-check-CONTRACT.md` | Chemicals without a catalog product are outside the check, plus older save gaps | #4594 |
| `plans/2026-11-20-grower-share-rep-cover-check-CONTRACT.md` | "13 scope checks" follow-up in the field-app save | #4594 |
| `plans/2026-11-24-better-product-labels-PLAN.md` | Later, only if hand entry is too slow: read the weight from the SDS automatically, with a person still approving | `docs/plans/2026-11-24-better-product-labels-CONTRACT.md` |
| `plans/2026-11-24-better-product-labels-STEP-0.md` | One-time review of multi-brand liquid groups | #4579 |
| `plans/2026-11-25-below-cost-prompt-lists-every-line-CONTRACT.md` | After a quantity cut in the same save, the prompt can overstate the shortfall (never understates) | #2619 |
| `plans/2026-11-25-below-cost-prompt-lists-every-line-CONTRACT.md` | Second refusal, overlapping prompts and double logging | #2618 |
| `plans/2026-11-25-below-cost-prompt-lists-every-line-CONTRACT.md` | Very large saves not measured | #2619 |
| `plans/2026-11-25-below-cost-prompt-lists-every-line-CONTRACT.md` | Blend tickets: leftovers parked for Taha | #4535 |
| `plans/2026-11-25-pricing-audit-top4-CONTRACT.md` | Older cost rows were copied into the per-unit field without checking their old unit (finding 17) | #4583 |
| `plans/2026-11-25-pricing-audit-top4-CONTRACT.md` | Possible read-only report of products already priced wrongly (finding 38); a Near-Cost Prices report now exists in src/pages/Reports.tsx and may cover it | #3367 |
| `plans/2026-11-26-credit-workflow-notices-CONTRACT.md` | Browser screens may still write notifications directly; the contract leaves closing that until every notice path has moved to the database. | #4606 |
| `plans/2026-11-26-location-dispatch-notices-CONTRACT.md` | Some staff notices are still written by the browser (src/lib/activityLogger.ts:57,103); tightening who may write notices waits for that | #4606 |
| `plans/2026-11-26-location-dispatch-notices-CONTRACT.md` | Whole-job dispatch notices are still sent by the browser (src/pages/JobDetail.tsx:3841,4011-4045) | #4606 |
| `plans/2026-11-26-whole-order-cancellation-notice-CONTRACT.md` | Tightening who may write notices | #4606 |
| `plans/2026-11-27-confirmed-program-acres-CONTRACT.md` | Contract asked for a full read-only sweep after the release applied; I found no record that it was run | #4632 |
| `plans/2026-11-27-staging-stock-split-CONTRACT.md` | Retire the two leftover trial functions (preview_staging_fixture_stock_split, split_staging_fixture_stock) and their special case in .github/scripts/db-apply.mjs, with the smoke scripts and rpc-functions.md:215 entry. The removed contract says to do this before a new database baseline is made. | #4623 |
| `plans/2026-11-27-staging-stock-split-CONTRACT.md` | Check whether known-issues 2026-11-30-staging-split-stock-button-polish and -replay-after-corrections can close; the trial screen they describe is gone. | corrected in this cleanup |
| `plans/2026-11-30-paying-farm-confirmed-acres-CONTRACT.md` | Hardening follow-ups | #2818 |
| `plans/2026-11-30-paying-farm-confirmed-acres-CONTRACT.md` | Plan picker polish | #2822 |
| `plans/2026-12-02-field-app-unit-gaps-CONTRACT.md` | Dry chemical lines with no product | #1933 |
| `plans/2026-12-02-followup-delivery-remainders-CONTRACT.md` | Stale-row cleanup, Fix Delivery preview, driver visibility and address copy | #3254 |
| `plans/2026-12-03-signin-reset-and-profile-loop-CONTRACT.md` | Remaining sign-in edge cases | #3060 |
| `plans/2026-12-04-2951-lot-save-CONTRACT.md` | Remaining lot follow-ups | #4000 |
| `plans/2026-12-04-2951-lot-save-CONTRACT.md` | Remaining lot follow-ups | #4474 |
| `plans/2026-12-04-2951-lot-save-CONTRACT.md` | Remaining lot follow-ups | #4475 |
| `plans/2026-12-04-customer-contact-add-retry-CONTRACT.md` | Contact activity-history gaps | Accepted; copied word for word into `docs/manual/KNOWN_ISSUES.md` |
| `plans/2026-12-04-customer-page-access-CONTRACT.md` | Ask Mason whether Office should also edit payment terms, finance charge settings and the parent account; KI-120 only settles it for reps | #4604 |
| `plans/2026-12-04-customer-page-access-CONTRACT.md` | Customer documents and facts were left out of the Customers page setting; confirm whether they should follow it | #4604 |
| `plans/2026-12-04-epa-change-clears-label-values-CONTRACT.md` | known-issues.d/2026-12-04-epa-change-label-values-followups.md still says the part 2 decision is pending; update it and keep its accepted limits. | corrected in this cleanup |
| `plans/2026-12-04-epa-change-clears-label-values-CONTRACT.md` | The 2026-12-22 snapshot plan still described clearing the label values (its PR C), which Mason dropped on 2026-12-22. Its PR B, keeping label values on past work, is still needed: #4580. | corrected in this cleanup |
| `plans/2026-12-04-settings-users-stale-save-CONTRACT.md` | Older open apps can still save without the check | #2997 |
| `plans/2026-12-06-field-maps-groups-CONTRACT.md` | Wider enforcement | #3229 |
| `plans/2026-12-09-manual-delivery-partial-CONTRACT.md` | Automatic receipts still promise the remaining items will be delivered separately, which Mason decided against. #2928 covered the hand-sent confirmation and is closed; this part is still open | #4526 |
| `plans/2026-12-09-sales-report-distinct-orders-CONTRACT.md` | Large-scale timing, response size, browser decoding and a heavy Bill Split history were not verified | #4608 |
| `plans/2026-12-09-supplier-jump-approved-quantity-2561-CONTRACT.md` | Unit mismatches and very large package sizes | #3368 |
| `plans/2026-12-10-blend-detail-recovery-CONTRACT.md` | Small leftover timing items on the same screen | #4353, #4348 |
| `plans/2026-12-10-job-cost-3330-CONTRACT.md` | Job cost and invoice cost can differ after a catalog change | #4536 |
| `plans/2026-12-10-job-cost-3330-CONTRACT.md` | Inactive-product cost prompts and cost edit checks | #3547 |
| `plans/2026-12-10-job-cost-3330-CONTRACT.md` | Other job editor follow-ups | #4589 |
| `plans/2026-12-10-password-recovery-CONTRACT.md` | Some uncertain password saves are not reported | #3060 |
| `plans/2026-12-10-phone-job-completion-version-CONTRACT.md` | Very old phone builds do not send the version | #3708 |
| `plans/2026-12-10-phone-job-completion-version-CONTRACT.md` | Office acres boxes; planned acres are billed until then | #3269 |
| `plans/2026-12-10-phone-job-completion-version-CONTRACT.md` | Office form sends no version | #3806 |
| `plans/2026-12-10-product-setup-sweep-CONTRACT.md` | Other scan findings | #3324 |
| `plans/2026-12-10-quote-add-crop-program-CONTRACT.md` | The one saved crop program had five products that no longer matched and an admin must re-link them. Not checked in live data. | nothing to move: live check 2026-12-23, all 276 crop program products match |
| `plans/2026-12-10-sales-summary-actor-sweep-CONTRACT.md` | About 48 cost flags still need review | #3324 |
| `plans/2026-12-10-signout-timeout-CONTRACT.md` | Fallback sign-out can act on a newer sign-in | #3060 |
| `plans/2026-12-12-supplier-po-receiving-CONTRACT.md` | Receiving follow-up | #3610 |
| `plans/2026-12-12-supplier-po-receiving-CONTRACT.md` | Receiving follow-up | #3644 |
| `plans/2026-12-12-supplier-po-receiving-CONTRACT.md` | Receiving follow-up | #3613 |
| `plans/2026-12-12-supplier-po-receiving-CONTRACT.md` | Receiving follow-up | #3635 |
| `plans/2026-12-12-supplier-po-receiving-CONTRACT.md` | Receiving follow-up | #3624 |
| `plans/2026-12-12-supplier-po-receiving-CONTRACT.md` | Receiving follow-up | #3622 |
| `plans/2026-12-12-supplier-po-receiving-CONTRACT.md` | Receiving follow-up | #3611 |
| `plans/2026-12-12-supplier-po-receiving-CONTRACT.md` | docs/reference/rpc-functions.md:138 and :221 still call this a local candidate although it is live. | corrected in this cleanup |
| `plans/2026-12-13-epa-docs-retries-CONTRACT.md` | Lookup or document follow-up | #3835 |
| `plans/2026-12-13-epa-docs-retries-CONTRACT.md` | Lookup or document follow-up | #3833 |
| `plans/2026-12-13-epa-docs-retries-CONTRACT.md` | Lookup or document follow-up | #4360 |
| `plans/2026-12-13-epa-docs-retries-CONTRACT.md` | Lookup or document follow-up | #4361 |
| `plans/2026-12-13-shared-job-allowance-CONTRACT.md` | Existing stored holds and legacy wrong-unit rows need owner review; no bulk recalculation was done | #3692 |
| `plans/2026-12-13-shared-job-allowance-CONTRACT.md` | Remaining follow-ups | #3577, #3827 |
| `plans/sprayer-packet-feature-todo.md` | Compare line by line with the Field Sheet and have the owner confirm; the applicator signature line may be missing | #4599 |
| `research/2026-11-17-bookings-flow-audit/sol-blind-report.md` | Finding 20: planned or partly drawn bookings may still be drawn after their quoted expiry date. Not mapped in the README and no fix found; needs a check against the current draw function, then a business decision (block, warn or allow). | #4562 |
| `research/2026-11-17-bookings-flow-audit/sol-blind-report.md` | Finding 27: one owner's per-acre price override versus the line totals. Not mapped in the README. PR #2239, which was to retire per-acre pricing, was closed without landing, so check whether it still applies. | #4562 |
| `research/2026-12-03-usage-efficiency-review/03-github-ci-release.md` | The e2e-smoke check is still switched off (.github/workflows/ci.yml 856 to 874, if: false): turn it on or remove it. | #4618 |
| `research/2026-12-03-usage-efficiency-review/03-github-ci-release.md` | Revive the browser suite against staging (Mason, 2026-11-04); do not delete it | #4618 |

5 more items are not described here. Mason keeps those.

## Known-issue notes removed

All were in `docs/manual/known-issues.d/`. 7 more notes are not listed; Mason keeps their open items, and Git has the files.

| Note | Now |
|---|---|
| `2026-11-22-carry-merge-local-git-config.md` | Accepted; copied word for word into `docs/manual/KNOWN_ISSUES.md` |
| `2026-11-23-taha-lane-sql-scanner-gaps.md` | Accepted; copied word for word into `docs/manual/KNOWN_ISSUES.md` |
| `2026-11-24-2324-tiny-line-beside-real-lines.md` | Fixed and live |
| `2026-11-24-2341-kept-epa-first-live-invoice.md` | #4587 |
| `2026-11-24-2381-return-credit-usage-epa.md` | #4520 |
| `2026-11-24-codex-delivery-automation.md` | Fixed and live |
| `2026-11-24-m9-bounce-after-refund.md` | Accepted; copied word for word into `docs/manual/KNOWN_ISSUES.md` |
| `2026-11-25-applicator-crew-read-deferred.md` | Accepted; copied word for word into `docs/manual/KNOWN_ISSUES.md` |
| `2026-11-25-field-setup-2558-followups.md` | #4588 |
| `2026-11-25-liquid-weight-production-hold.md` | #4579 |
| `2026-11-25-supplier-pricing-unit-floor-followups.md` | #3368 |
| `2026-11-26-delivery-assignment-client-transition.md` | #4566 |
| `2026-11-26-par1-epa-open-work-gaps.md` | Accepted; copied word for word into `docs/manual/KNOWN_ISSUES.md` |
| `2026-11-26-proof-bound-to-load-deferrals.md` | Accepted; copied word for word into `docs/manual/KNOWN_ISSUES.md` |
| `2026-11-27-applicator-crew-lockdown-review-notes.md` | Accepted; copied word for word into `docs/manual/KNOWN_ISSUES.md` |
| `2026-11-27-mapbox-feedback-link-position.md` | #2876 |
| `2026-11-29-manager-followups-2729-deferrals.md` | #4558 |
| `2026-11-30-a1-recosted-lines-not-repaired.md` | Accepted; copied word for word into `docs/manual/KNOWN_ISSUES.md` |
| `2026-11-30-blend-belowcost-2743-deferrals.md` | #4535 |
| `2026-11-30-quote-acres-2713-deferrals.md` | #4557 |
| `2026-11-30-staging-split-stock-button-polish.md` | #2998 |
| `2026-11-30-staging-split-stock-replay-after-corrections.md` | Fixed and live |
| `2026-12-01-d8-15-draft-price-limits.md` | Accepted; copied word for word into `docs/manual/KNOWN_ISSUES.md` |
| `2026-12-01-m5-early-pay-known-limits.md` | Accepted; copied word for word into `docs/manual/KNOWN_ISSUES.md` |
| `2026-12-01-maps-2761-sol-round6-minor-items.md` | Accepted; copied word for word into `docs/manual/KNOWN_ISSUES.md` |
| `2026-12-01-new-order-lost-reply-edit-second-sale.md` | Fixed and live |
| `2026-12-01-office-post-version-apply-path.md` | Accepted; copied word for word into `docs/manual/KNOWN_ISSUES.md` |
| `2026-12-01-undo-filing-create-invoice-lock-order.md` | Accepted; copied word for word into `docs/manual/KNOWN_ISSUES.md` |
| `2026-12-01-x3x7-payment-history-month-end.md` | Fixed and live |
| `2026-12-02-order-create-rep-rollback-receipts.md` | Accepted; copied word for word into `docs/manual/KNOWN_ISSUES.md` |
| `2026-12-02-split-stock-lock-order-retry.md` | #3378 |
| `2026-12-02-unbuilt-designs-not-marked-parked.md` | #4626 |
| `2026-12-03-rebates-claim-retry.md` | #4577 |
| `2026-12-04-customer-contact-add-retry-followups.md` | Accepted; copied word for word into `docs/manual/KNOWN_ISSUES.md` |
| `2026-12-04-epa-change-label-values-followups.md` | #4580 |
| `2026-12-04-m14-opening-balance-limits.md` | Accepted; copied word for word into `docs/manual/KNOWN_ISSUES.md` |
| `2026-12-04-office-calls-returned-unbilled-followups.md` | #4565 |
| `2026-12-04-product-detail-stale-save-followups.md` | #4581 |
| `2026-12-04-rollover-draw-order-remainder.md` | Fixed and live |
| `2026-12-04-rollover-levels-stale-before-send.md` | Fixed and live |
| `2026-12-04-rollover-old-booking-keeps-hold.md` | Fixed and live |
| `2026-12-04-rollover-undated-firm.md` | Fixed and live |
| `2026-12-04-settings-users-phone-edge-cases.md` | #2997 |
| `2026-12-04-team-comment-mention-alert-edges.md` | #4605 |
| `2026-12-06-followup-all-stale-remainders-message.md` | #3254 |
| `2026-12-06-mixer-recipe-panel-deferred.md` | #3215 |
| `2026-12-06-mixer-tablet-skipped-sol-findings.md` | Accepted; copied word for word into `docs/manual/KNOWN_ISSUES.md` |
| `2026-12-06-price-history-unit-check-followups.md` | #3238 |
| `2026-12-07-idempotency-round3-migration-syntax.md` | Fixed and live |
| `2026-12-07-seasonal-turned-off-product-in-template.md` | Fixed and live |
| `2026-12-07-tank-total-use-database-check.md` | Fixed and live |
| `2026-12-08-m15-chemical-sale-history-limits.md` | #4607 |
| `2026-12-08-rollover-b7-sol-r3-followups.md` | #4564 |
| `2026-12-08-rollover-close-open-work-race.md` | #4564 |
| `2026-12-08-rollover-draft-job-holds.md` | #4564 |
| `2026-12-08-rollover-legacy-chain-sibling.md` | Accepted; copied word for word into `docs/manual/KNOWN_ISSUES.md` |
| `2026-12-08-rollover-prorate-and-missing-price.md` | #3659 |
| `2026-12-08-rollover-rollback-window-copy.md` | Accepted; copied word for word into `docs/manual/KNOWN_ISSUES.md` |
| `2026-12-10-activity-feed-writes-not-server-only.md` | #3641 |
| `2026-12-10-batch-report-extra-field-print-limits.md` | #3472 |
| `2026-12-10-cmp2-label-corrections-epa-history-limits.md` | Accepted; copied word for word into `docs/manual/KNOWN_ISSUES.md` |
| `2026-12-10-job-editor-follow-ups-3330.md` | #4589 |
| `2026-12-10-job-invoice-cost-parity.md` | #4536 |
| `2026-12-10-m10-invoice-pdf-known-limits.md` | Accepted; copied word for word into `docs/manual/KNOWN_ISSUES.md` |
| `2026-12-10-rollover-expiry-season.md` | #3846 |
| `2026-12-10-season-acres-payer-after-split-change.md` | #4590 |
| `2026-12-10-vendor-bill-po-during-save.md` | #4576 |
| `2026-12-12-quote-rate-notices.md` | #4554 |
| `2026-12-13-menu-disabled-reason-keyboard.md` | #4611 |
| `2026-12-13-po-edit-late-response.md` | #3919 |
| `2026-12-13-po-excess-reason.md` | #4574 |
| `2026-12-13-po-import-already-saved-short.md` | #4575 |
| `2026-12-13-po-import-mixed-layout.md` | #3759 |
| `2026-12-13-po-import-price.md` | #3758 |
| `2026-12-13-po-import-replacement.md` | Fixed and live |
| `2026-12-13-po-import-reset.md` | Fixed and live |
| `2026-12-13-po-import-saving.md` | Fixed and live |
| `2026-12-13-po-pack-count.md` | #3757 |
| `2026-12-13-po-receipt-time.md` | #4574 |
| `2026-12-13-quote-deleted-job-section-remove.md` | #3710 |
| `2026-12-14-cmp2-comparison-followups.md` | #4582 |
| `2026-12-14-quote-price-unit-server-check.md` | #3913 |
| `2026-12-14-remaining-emoji-icons.md` | #4611 |
| `2026-12-15-comparison-manual-forms.md` | #4582 |
| `2026-12-15-gemini-activation.md` | #4625 |
| `2026-12-15-invoice-void-receipt-lock-order.md` | #4537 |
| `2026-12-15-rollover-draft-saved-on-present-and-book.md` | #4229 |
| `2026-12-16-quoting-release-round6.md` | #4555 |
| `2026-12-17-quoting-screens-followups.md` | #4554 |
| `2026-12-17-seller-complete-booking-job.md` | #3806 |
| `2026-12-20-po-import-catalog.md` | #3783 |
| `2026-12-21-brand-vs-generic-evidence-limits.md` | Accepted; copied word for word into `docs/manual/KNOWN_ISSUES.md` |
| `2026-12-21-contact-promote-retry-after-confirmed-lost-reply.md` | #4600 |
| `2026-12-21-delivery-edit-version-optional.md` | #4319 |
| `2026-12-21-rebates-form-leftovers.md` | #4577 |
| `2026-12-22-quote-one-line-swap-on-order.md` | #4422 |
| `2026-12-22-repeat-bug-checks-grandfathered.md` | #4527 |
| `2026-12-22-return-legacy-credit-units.md` | #4352 |

## Kept on purpose

- `docs/plans/field-application/NEXT-STEPS-2026-12-07.md`, `docs/plans/2026-11-04-inventory-costing-phase1-build-plan.md`, `docs/plans/2026-12-13-field-job-followups-CONTRACT.md`: on the first list, but still in use.
- `docs/audits/gauntlet/2026-08-23-section-09-purchase-orders-receiving-vendor-bills-ap-refresh.md`, `docs/audits/gauntlet/2026-07-14-full-gauntlet-codex-only-remediation.md`: on the first list; the Codex review did not agree. The Section 9 review still needs its re-run, and the July cleanup table has rows not checked again since the November data reset.
- Eight notes in `docs/manual/known-issues.d/` written after the list was made: `2026-12-21-no-cost-item-blend-tickets.md`, `2026-12-21-no-cost-item-commission-and-charging.md`, `2026-12-21-no-cost-item-inventory-value.md`, `2026-12-21-no-cost-item-split-billing.md`, `2026-12-22-no-cost-item-review-notes.md`, `2026-12-22-no-cost-item-sol-round-2.md`, `2026-12-22-watchdog-label-rate-units.md`, `2026-12-23-t2-1-statement-followups.md`.
- `2026-12-10-blend-ticket-page-access.md` in the same folder: it changed after the review, and the new detail is not in #3497 yet.
- Documents that nobody could prove finished, and any file that an applied migration, a test, a script or CI names.

## Where each old To-Do row went

Older documents still cite these row numbers. For a row that is not listed, ask Mason.

| Now in | Old rows |
|---|---|
| Finished | 0.4, 0.5, 0.6, 0.9, 0.10, 1.3, 1.7, 1.14, 2.4, 2.6, 2.12, 2.15, 3.9, 3.10, 5.1, 5.2, 6.1, 6.2, 6.3, 6.5, 6.6, 6.7, 6.8, 6.9, 7.5, 7.6, 9.1, 9.5, 9.9, 10.8, 11.3, 11.12, 13.3, 15.5 |
| #4627 | 0.1, 0.2, 0.8, 2.1, 2.2, 2.7, 2.9, 2.10, 2.11, 7.4, 9.2, 9.4, 10.2, 11.9, 13.2, 13.4, 13.5, 14.1, 14.3, 14.5, 15.1, 15.2, 15.3, 15.4, 16.3, 16.5, 16.6, 16.7, 16.8, 16.9, 16.10 |
| #4615 | 0.3, 1.1, 1.2, 1.4, 1.10, 1.11, 1.12, 1.13, 1.16, 2.8, 2.17, 3.1, 3.2, 3.3, 3.4, 3.5, 4.1, 4.2, 4.3, 4.4, 5.8, 6.4, 6.10, 7.1, 8.1, 9.6, 11.2, 11.4, 11.10 |
| Accepted; see `docs/manual/KNOWN_ISSUES.md` | 0.7, 0.11, 4.5, 5.6, 11.11, 13.1 |
| #4628 | 14.2, 14.4, 16.1, 16.2, 16.4 |
| #4616 | 12.1, 12.2, 16.11, 16.12 |
| #4531 | 8.3, 8.4, 8.5 |
| #4609 | 10.1, 10.3, 10.4 |
| #4551 | 9.3, 9.8 |
| #4610 | 10.5, 10.9 |
| #4532 | 10.6, 10.7 |
| #4548 | 12.3, 18.4 |
| #4522, #4571, #4583 | 0.17 |
| #4559 | 1.8 |
| #4560 | 1.9 |
| #3509 | 1.15 |
| #4470 (part of it; ask Mason for the rest) | 2.3 |
| #4372 | 2.5 |
| #1718 | 2.13 |
| #4585 | 2.14 |
| #4546 | 4.6 |
| #3268 | 5.3 |
| #3267 | 5.4 |
| #4542 | 5.5 |
| #2177 | 5.7 |
| #4534 | 7.2 |
| #4533 | 7.3 |
| #4595 | 11.6 |
| #4619 | 13.6 |
| #4618 | 13.7 |
| #4588 | 18.1 |
| #4608 | 18.2 |
| #4601 | 18.3 |
| #4552 | 18.6 |

The unnumbered entries ("Later features" and "What Mason needs to decide") went to #2075, #4009, #4523, #4599, #4612, #4613, #4614, #4627, #4628, or are finished.

## Where each Master Fix Plan item went

| Now in | Items |
|---|---|
| See its KI number in `docs/manual/KNOWN_ISSUES.md` | R-08, W3-56, W2-51, W1-09, W2-01, W2-02, W3-02, W3-03, W3-04, W1-10, W2-04, W2-05, W2-06, W2-07, W3-05, W1-11, W2-08, W2-09, W2-10, W2-11, W3-07, W3-09, W3-10, W3-11, W3-14, W3-15, D-04, W2-14, W2-15, W2-16, W2-17, W2-18, W3-18, W3-19, W3-20, W3-21, W2-20, W3-24, D-02, W2-21, W2-22, W2-23, W1-03, W1-04, W1-07, W2-27, W2-28, W2-29, W2-49, W3-28, W3-29, W3-30, W1-08, W2-30, W2-32, W3-34, W3-35, W3-36, W3-37, W2-34, D-03, D-05, W2-54, W1-12, W2-37, W2-38, W2-39, W2-40, W2-41, W2-42, W3-39, W3-41, W3-42, W3-44 |
| Finished | R-01, R-02, R-03, R-04, R-05, R-06, R-07, R-09, R-10, R-11, R-12, R-13, R-14, R-15, R-16, W2-52, W2-45, D-01, W2-13, W3-08, W3-12, W3-16, W3-17, W3-51, W2-19, W2-47, W2-48, W3-23, W3-52, W3-53, W1-13, W2-53, W1-01, W2-24, W3-26, W3-27, W1-02, W1-06, W2-26, W3-32, W3-33, W3-54, W2-31, W2-33, W2-35, W2-36, W3-38, R2-01, R2-02, R2-03, R2-04, R2-05, R2-06, R2-07, R2-08, R2-09, R2-10, R2-11, R2-12, R2-13, W2-43, W3-40, W3-43, W3-45, W3-46 |
| Accepted | W3-48, W3-50, W2-12, W3-22, W3-31, W2-44, W3-55 |
| #2075 | W2-03 |
| #2129 | W3-47 |
| #1970 | W3-49 |
| #2082 | W2-46 |
| #2255 | W3-25 |
| #2061 | W1-05 |
| #2177 | W2-25 |
| #1933 | W2-50 |
