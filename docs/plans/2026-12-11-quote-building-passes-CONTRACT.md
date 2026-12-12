# Quote Page Upgrades PR 7: building passes fast (E3, E2, E1, F2), behavior contract

Status: SETTLED after challenge round 1 (Astra, 73 findings; settlement below). Facts read at `485e9f2ab2` (PR 2 branch with staging `42380ccd1b` merged). Fact sheet: `C:\Claude\quote-upgrades\pr7-facts-2026-12-11.md` (outside the repo). QB = `src/pages/QuoteBuilder.tsx`; SQ = `supabase/migrations/20270407100000_booking_confidence_switch_on.sql` (newest `save_quote`, `_booking_line_remaining`, `_sync_planned_holds`; no later migration redefines them).

Sources of the decisions: master list v3 PR 7 and action plan v2 PR C1 (`docs/plans/2026-12-07-*`; E2 = "a clean copy at Just quoting, with no booking, job or approval carried over, and priced at today's prices (the rep sees any change)"); Mason 2026-12-07 (section-name list; a copied section starts as Just quoting); Mason 2026-12-11 (order: PR 2, then 7, 8, 9, 10); booking confidence rules 2026-11-20 (rule 9: draws that name no line come off blank and Maybe lines first, then Firm).

## 1. Outcome and authority

**Result:** a rep builds a multi-pass quote faster: picks a pass name from a list, copies a pass, reorders passes, fills a pass's blank acres in one go, and sees each pass's $/acre while building.

**Smallest change:** screen only, no database change. Everything rides on the existing `save_quote` full-replace save (sections re-inserted under named ids, `sort_order` taken from the payload, SQ:767-806). A copy is exactly what "Add a section" plus picking the same products produces today; nothing new reaches the server. Expected files: `src/pages/QuoteBuilder.tsx`, one small pure helper file in `src/lib/` (section copy, move, acres fill, pass $/acre) with its test, `src/pages/QuoteBuilder.test.tsx`, `src/pages/QuoteBuilder.acresPrefill.test.tsx`, a browser spec under `scripts/local-app/e2e/`, help text where sections are described. `src/components/ui/` is not edited (hands-off).

**Who may act:** the quote's rep or an admin, on a draft or revised quote. All four editing controls (name pick list, Duplicate, Move up/down, section acres) and the existing "Add a section" button use `planningLocked` (QB:4782 = `editLocked || otherRepsQuote`), and are also disabled while the quote is loading, being revised or its program context is not installed (the `canImportProgram` / `programSaveInProgress` conditions, QB:4785-4791). Today "Add a section" checks only `readOnly` (QB:6138) although the server refuses another rep's new section (SQ:1375-1401); PR 7 aligns it. Server backstop unchanged. F2 is display only.

**What the server derives:** prices of new lines (`COALESCE(price_override, carried, tier)`, SQ:1012-1016), line identity (including its one-per-product fallback, SQ:860-936), holds (`_sync_planned_holds`), job locks. The screen sends nothing new.

## 2. Behavior

### E3 section-name pick list
- The name box keeps free typing and offers these suggestions (native suggestion list): Burndown, Pre-emerge corn, Post-emerge corn, Pre-emerge soybean, Post-emerge soybean, Fungicide corn, Fungicide soybean, Side dress, Seed treatment.
- Picking a suggestion only sets the name. Old and custom names stay as they are and stay editable.
- Locked like the other controls (today only `readOnly`; the server already refuses another rep's rename).
- The Crop Programs page's own preset list is not changed.

### E2 Duplicate section
- In the section menu. Disabled until reference data is ready (`referenceDataReady`, as `addItem` and `updateItem` require, QB:2209, 2389).
- The copy is a new section: fresh `_key` for it and each line, no `id`, `confidence` null (Just quoting), no switch-on tag, not reviewed, no job. It **adds** a pass: the quote total grows by the copy's total, as with "Add a section".
- Copied as entered: name + " (copy)" (blank name -> "Untitled section (copy)"), timing, needed-by date (and its auto-filled marker, re-keyed to the copy, so a later timing change moves it as it would the original's), field, section notes and header notes. Each line with a product: product, rate, rate unit, suggested rate, unit size, price unit, calc mode, typed quantity (`units_direct`), line notes, order, and its acres **with their acres state unchanged** (`acres_source`, `acres_prefill`, `acres_confirmed`), so a line that still needs an acres check needs it on the copy too, and old saved acres stay "source unknown".
- Not copied: line `id`, `price_override`, `use_todays_price`, `grower_confirmed_cents`, `quoted_cost`, lines with no product (they are never saved, QB:2777).
- Priced like a newly picked line: each copied line runs through `recalcItem` with no saved-line key, so it takes today's tier price and today's cost (QB:1975-2008). The baseline for the change message is the source line's price on screen at the moment of copying; if any differ (compared in cents as `applyTodaysPricesToAllLines` does), one message says how many lines changed. A copied line of a product with no tier price shows the existing "No tier N price. Type one." warning and is refused at Save by the existing `QUOTE_PRICE_MISSING` check, exactly as the source line would be. A product the page cannot resolve is copied as entered and priced by the server at Save, like its source.
- Placement: always appended at the end (as "Add a section" does), then scrolled to with its name focused. The end is always legal next to live-job sections (no live-job section gains or loses a section above it, SQ:705-713, 1168-1195). The rep uses Move to place it. `sort_order` renumbered 1..n.
- Nothing is stored until Save. Save writes the copy through the normal path.
- Holds: the copy is Just quoting and holds nothing itself, but the held total on a sent or revised booking follows the settled draw order (rule 9, SQ:180-195): draws that name no line count against blank and Maybe lines first. So on a booking the grower has already drawn from, copying a Firm pass can raise the Firm hold back toward the full Firm amount until the copy is set Firm or removed. Identical to "Add a section" with the same products today; PR 7 does not change the rule.
- Line identity (existing server rule, SQ:860-936): if a saved line of the same product is removed, or has its product changed, in the same unsaved session, the server's one-per-product fallback may give the copy that freed line's row id and recorded cost (by design: an unnamed line can never lower a recorded cost), or refuse with `QUOTE_ITEM_AMBIGUOUS_COST`; on a sent quote a resulting price rise is refused with `QUOTE_PRICE_RAISE_NEEDS_GROWER_CONFIRMATION`. Same as removing a line and adding the product again by hand today. PR 7 proves the message shows and the edits are kept; the screen-side fix is a follow-up.

### E2 Move up / Move down
- In the section menu. Swaps the section with its neighbor and renumbers `sort_order` 1..n; nothing else changes.
- Always shown; disabled with a reason on the first/last section, and when it would move a section with a live job or move any section past one (`SECTION_HAS_JOB_LOCKED`). "Live job" = a job in `sectionJobs` not cancelled (the page reads only non-deleted jobs; one non-deleted job per section, `create_job_from_quote_section`).
- The section read is ordered by `sort_order, id` (today `sort_order` only, QB:1520), so the screen's order matches the server's "above" order on old quotes with tied sort values.

### Section menu
- Shows on every section, including a one-section quote (today only when 2+). Remove stays hidden on the last remaining section and is otherwise unchanged by PR 7.

### E1 Acres for this section
- A box in the section header plus "Fill blank lines" (label says "blank or 0"). It sets acres only on product lines whose acres are blank or 0 (the same rule as the field fill, QB:2367), with `acres_source: 'typed'` and no prefill marker. It never changes a line with other acres, never changes a `units_direct` line's typed quantity (quoteCalc.ts:178-202), and never marks acres "from field".
- Lines the box filled since the last save or reload count as blank for a second fill, so a typo (1,200 for 120) is corrected by filling again.
- Every changed line goes through `recalcItem`; disabled until reference data is ready, by the locks above, and on a live-job section (its acres are frozen, SQ:1168-1195).
- Accepts a number > 0 with the same parsing as a line's Acres box; anything else does nothing. Enter in the box runs Fill, never Save. After Fill the rep sees "Filled N lines" or "No blank lines to fill".
- The box value belongs to its section (by `_key`), is cleared after Fill and on reload, does not mark the quote unsaved, and is never saved.

### F2 Pass $/acre (staff, while building)
- Lines that count = lines with a product (the same set Save sends, QB:2777). Section total = `computeQuoteTotals(lines).totalPrice`, a **dollars number** already exact to the cent (summed internally in bigint cents, quoteCalc.ts:260-280). $/acre = `exactRound2([total], [acres])` (exact decimal division, one rounding half away from zero, quoteCalc.ts:120-136). Shown as "$X.XX / acre".
- Shown only when there is at least one counted line, every counted line has the same acres > 0, and no counted line shows the missing-tier-price warning. "Mixed acres" when every counted line has acres > 0 but they differ. Otherwise nothing. A legitimately $0 line counts.
- Selling price only, never cost. Shown wherever the section header shows on the building screen (draft, revised, frozen) except Customer view. Not on preview, print or PDF (PR 10).

## 3. Rules that always hold
- No change to saved prices, costs, holds, versions, invoices or orders except through the existing save of what the rep built, under the existing server rules (tier pricing, the one-per-product identity fallback, rule-9 draw order).
- The screen never sends a booking level, job, agreed price, grower tick or recorded cost for a copy.
- Nothing a rep can do with **the four new controls** is refused by the server in normal use: the ones the server would refuse are disabled with a reason. Other controls keep today's behavior; the server stays the backstop.

## 4. Timing
- Double click on Duplicate makes two copies (distinct keys), each appended and removable before Save.
- All four act on local state only, through pure updaters keyed by `_key` (never array index), with keys and messages created outside the updater. Save's existing idempotency, retry and stale-editor handling (`row_version_expected`) are unchanged. Controls are disabled while saving (`formLocked`). An unsaved copy cannot schedule a job (QB:3990).

## 5. Delivery
- One screen PR, no migration. Built on PR 2's branch (same file); opens into `staging` after PR 2 merges (merge staging in, re-run every proof case on the merged code, fresh Sol). Taha reviews before merge.

## 6. Proof cases (local test database, test data; browser unless noted)
1. Pick "Pre-emerge corn"; type a custom name; reload a quote with an old name: kept and editable. Another rep's revised quote: name box, Duplicate, Move, acres fill and "Add a section" disabled with a reason.
2. Duplicate a 3-line section (typed rate, typed-quantity line, price override, one line flagged "check acres") on a draft: copy appended at the end, named "… (copy)", Just quoting, no job badge; override gone; prices = today's tier prices; typed quantity kept; flagged line still flagged. Save, reopen: both sections saved; original's quote_items ids, prices and costs unchanged; copy has new ids and today's cost (SQL).
3. On a revised booking (Revise first, then record the baseline) with a Firm 10-unit pass and 4 units drawn by an order: duplicate the pass, Save. SQL: `_booking_line_remaining` by item and section, and active `crop_program` holds summed by product and expiry, equal the rule-9 result (Firm 10 held while the copy is blank; 16 held after the copy is set Firm; back to 6 after the copy is removed). Hold rows are compared by quantity per product and expiry, not by row id (every save rebuilds them, SQ:249-284).
4. Tier price changed since the original was quoted: copy shows today's price and the "N prices changed" message.
5. A later section has a live job: Duplicate appends after it and Save succeeds. Moving the live-job section, or any section past it, is disabled with a reason. Unit cases: duplicate the live-job section itself; move two unlocked sections on the same side; move past a cancelled job.
6. Move a section up and down on a draft with a stable catalog, Save, reopen: order kept; every other section and line field unchanged (SQL); no new `quote_versions` row and no confidence-change row; the quote's row version does move.
7. Identity, each its own fixture: (a) Duplicate keeping the original: copy gets new ids, today's cost. (b) Duplicate then remove the original on a draft: copy takes the removed row's id and recorded cost (existing fallback) and saves. (c) Same on a revised quote where today's price is higher: readable "grower agreed" refusal, every edit kept, page usable. (d) Two copies with no freed row: both save.
8. Section acres 120 on lines at blank, 0, 80 and a `units_direct` line with no acres: blank and 0 lines become 120 and recalc; 80 unchanged; the typed-quantity line keeps its quantity (and gains $/acre when its unit converts). Fill again with 100: the two filled lines become 100. Invalid input changes nothing. No "check acres" question on Save for the filled lines.
9. Pass $/acre: two lines at 100 acres totalling $1,234.56 shows "$12.35 / acre"; a half-cent case (total $1.00 over 8 acres shows $0.13); one line at 90 acres shows "Mixed acres"; a blank-acres line shows nothing; hidden in Customer view; never shows cost.
10. One-section quote: menu shows Duplicate and Move (both shown, Move disabled), not Remove.
11. Unit tests for the helper: copy fields kept/dropped (including switch-on tag and reviewed flag dropped, acres state kept), append placement, move renumbering and tied-order input, acres fill never touching typed acres or quantities, pass $/acre exact cents and mixed detection.

## Challenge round 1 settlement (Astra, 2026-12-11, 73 findings)
Labels: FIX = contract changed; REFUTED = wrong, evidence given; PRE-EXISTING = reachable today without PR 7 (follow-up); RARE = real, not normal daily work (follow-up); DECISION = for Mason.

1 FIX: real (rule-9 order, SQ:191-195 orders `firm` false first), but it is the settled rule and identical via Add section (QB:2280); contract no longer promises unchanged holds; case 3 seeds a draw and expects the rule-9 result.
2 REFUTED: a Move only breaks ties between same product, same level, same needed-by lines; their hold rows carry the same product and expiry (SQ:262-282), so held stock is identical.
3 REFUTED: more acres booking more product (and Firm holds) is the intended effect, same as typing acres per line (`updateItem`, QB:2203).
4 FIX: case 3 compares held quantity by product and expiry; rows are rebuilt by every save (SQ:249-284).
5 FIX: case 3 checks `_booking_line_remaining` by item and section plus holds by product and expiry.
6 FIX: case 6 names the rows that must not appear (version, confidence change); normal save activity still logs.
7 FIX: contract states a copy adds a pass and grows the total, like Add section.
8 REFUTED: a copy has no saved id, so no job or job draw can reference it (job draws join by `quote_section_id`, SQ:166-171).
9 PRE-EXISTING: confirmed (SQ:915-936); same via remove line + re-add product; contract text corrected; case 7b.
10 PRE-EXISTING: same fallback for any unnamed same-product line (SQ:879-925).
11 PRE-EXISTING: confirmed, no tick for a fresh key (QB:5643-5657, SQ:1117); same via Add section; case 7c proves readable refusal.
12 RARE: needs two freed rows of one product at equal cost and different prices.
13 FIX: case 7 split into four fixtures with exact expectations.
14 FIX: Duplicate gated on `referenceDataReady`.
15 REFUTED: the embedded product is read with the quote at load (QB:1523), today's catalog; an unresolved product is covered by the line-30 rule.
16 REFUTED: tier fallback and $0 are settled rules (QB:1968-1972, SQ:1014-1018); missing price is refused by `QUOTE_PRICE_MISSING`; copy uses the same path.
17 FIX: "RESOLVE IN BUILD" replaced by a concrete rule (copy as entered, server prices at Save, existing warning).
18 PRE-EXISTING: any new line priced at Save; existing receipt handling (QB:2990-3015).
19 REFUTED: the count is a message only; the server compares the same rounded cents (SQ:1113-1114).
20 FIX: baseline named (source line's on-screen price at copy time).
21 PRE-EXISTING: the trusted cost stamp applies to every new line.
22 FIX: case 6 uses a stable catalog; repricing untouched lines is every save's existing behavior.
23 REFUTED as a decision: master list E2 settles "clean copy, Just quoting, today's prices"; copying to other fields is parked (F4), so the copy keeps the field.
24 FIX: copy keeps acres state, so an unresolved check carries over.
25 FIX: same; "source unknown" acres stay unknown on the copy.
26 FIX: auto-filled needed-by marker re-keyed to the copy.
27 REFUTED: field load and lock state are keyed by field id (QB:2028-2060), so the copy shows and locks as its source does.
28 FIX: units and defaults copied from the line, listed explicitly.
29 RARE: legacy null `calc_mode` with a stored quantity; any edit of that line recalculates today too.
30 FIX: copy and Fill ignore lines with no product.
31 PRE-EXISTING: every save reconstructs from sections (QB:1581-1596).
32 REFUTED: a section without an id can never get the switch-on tag (SQ:791-795); unit case covers dropped fields.
33 FIX: Add a section aligned to the same lock.
34 PRE-EXISTING: Remove's lock and job refusal are unchanged by PR 7.
35 FIX: rule 3 scoped to the four new controls; other inputs are pre-existing.
36 FIX: case 3 revises first, then records the baseline.
37 REFUTED: no new server call; authority is the unchanged `save_quote` checks.
38 RARE: jobs read failure; server refuses on Save with a readable message.
39 RARE: partial jobs visibility; server backstop.
40 REFUTED: one non-deleted job per section (`create_job_from_quote_section`, 20261204100000:3408) and the page reads non-deleted jobs only (QB:1699-1703).
41 PRE-EXISTING: job changes after load affect every edit today; server refuses readably.
42 FIX: section read ordered by `sort_order, id`.
43 FIX: allowed-side cases added to case 5.
44 PRE-EXISTING: other-rep compare on legacy rows, unchanged.
45 FIX: zero counts as blank (matches the field fill, QB:2367); label says so.
46 REFUTED: the server stores `ROUND(client_units, 2)` too (SQ:1048), so nothing saved differs.
47 FIX: case 8 wording conditional on unit conversion.
48 REFUTED: same parsing as the line Acres box; invalid input is a no-op (case 8).
49 FIX: box state rules written.
50 FIX: dollars-number vs cents stated; `exactRound2` for the division.
51 FIX: display rules made exhaustive; never a partial sum.
52 FIX: one counted set (lines with a product).
53 REFUTED: line totals are whole cents (SQ:984, quoteCalc), so the header's sum shows the same cents.
54 REFUTED: F2 was asked as one pass price per acre; unequal areas show "Mixed acres".
55 FIX: audience and surfaces stated.
56 FIX: loading/revising/context conditions added.
57 REFUTED: scheduling an unsaved section is refused (QB:3990-3993).
58 FIX: copy appended, scrolled to and focused; each removable.
59 FIX: updater rule written.
60 FIX: Enter runs Fill only.
61 PRE-EXISTING: retry semantics are the existing save's.
62 PRE-EXISTING: old-receipt handling unchanged.
63 PRE-EXISTING: stale-editor recovery unchanged.
64 FIX: refill corrects lines the box filled since the last save.
65 PRE-EXISTING: a section with a job can never be dropped, for any section.
66 FIX: case 6 separates version history from the row version.
67 RARE: name length or copy-of-copy names; blank name handled.
68 FIX: Move always shown, disabled with a reason.
69 FIX: dependency on PR 1 removed; proof re-run on merged staging.
70 REFUTED: copies and new order are ordinary sections any current bundle reads and saves.
71 REFUTED: not a correctness gap; the browser cases walk the flow.
72 FIX (accepted in part): append at the end, native suggestions; Fill stays in the header.
73 PRE-EXISTING: the identity warning is a follow-up for Add section too; restricting copies on drawn bookings is declined (rule 9 is the settled outcome).

## Follow-ups (not PR 7 scope)
- Screen predicts the server's one-per-product fallback: warn, or show the "Grower agreed" tick, when an unnamed line will take a removed same-product line's id (findings 9-12, 73). Affects Add section today.
- Rule 9 with a blank copy of a drawn Firm pass keeps the full Firm hold until the copy is set or removed (finding 1). Rule 9 was decided by Claude on 2026-11-20; confirm with Mason when purchasing is next reviewed.
- Remove section: lock to the quote's rep and disable on sections with any job (34).
- Legacy rows: null `calc_mode` with a stored quantity (29); unsectioned items (31); other-rep compare on old rows (44).
- Jobs read failure or partial visibility leaves job locks unknown on screen (38, 39, 41).
- Save receipts and stale-editor recovery (18, 21, 61-63); undoing a saved copy after a job (65); name length (67).

## Open decisions for Mason
None. Every finding was either a technical fix, already settled (master list E2, rule 9), or a pre-existing follow-up.
