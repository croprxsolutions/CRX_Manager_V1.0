## 2026-12-06 - Product setup workbook tests wait for a button to be enabled before clicking it

- `src/components/products/ProductSetupWorkbookModal.test.tsx`: every Confirm and Preview-again click now waits up to 5 s for its button to be enabled first. The modal uses one busy flag for all tabs, so a tab's button stays disabled until the previous save settles; on a busy CI runner the click landed while it was still disabled and did nothing. This failed staging CI on Dec 5 (8:56 PM CT, "does not let a previous actor preview clear the current Parent Rates retry") and the #3107 branch ("shows MSRP ..."). The upload wait and the MSRP cell wait also get 5 s instead of 1 s. Test-only change; no app code changed.
- Proof: with the Setup save slowed to 30 ms in the mock, 4 old tests fail with the same error CI showed ("expected to be called 2 times, but got 1 times") and all 39 new tests pass. All 39 pass 4 times in parallel; eslint and tsc pass.
- Not verified: CI timing itself.
