## 2026-12-05 - Product page MSRP tests wait up to 5 s for the page

- `src/pages/ProductDetail.pricing-flow.test.tsx`: the five MSRP tests from #3107 now wait up to 5 s (not the default 1 s) for the Product page to show, and for their save and reload to finish. On a busy CI runner the large Product page can take over a second to render; this flaked once on #3110 and passed on re-run. The shared mock also now hands a queued product reload only to a `products` read, so another single-row read (the margin floor) can never take it. Test-only change; no app code changed.
- Proof: with the page's first product read slowed to 1.5 s in the mock, all 5 old MSRP tests fail at the 1 s wait and all 5 new ones pass. All 146 ProductDetail tests, eslint and tsc pass.
- Not verified: CI timing itself. One local failure of the blank-MSRP case under heavy parallel load (line 403) could not be reproduced again, so its cause is not confirmed.
