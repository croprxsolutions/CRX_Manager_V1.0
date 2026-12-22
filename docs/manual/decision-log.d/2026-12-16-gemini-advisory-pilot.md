## 2026-12-16 — Advisory Gemini reviews on staging

**Decision (Mason, 2026-12-16).** Use the free GitHub review pilot for ready
PRs targeting `staging`. Before merging, agents must investigate each Gemini
finding, fix or refute it with evidence in Proof and resolve its thread after
verification. On Taha's PRs agents may only comment. Agents enforce this
rule manually. The merge guard does not check Gemini.

**Why.** A second look can catch mistakes across business steps. Evaluate
coverage and useful findings after the first 50 eligible PRs using the
[pilot procedure](../AI_TOOLING_GUIDE.md#gemini-pilot).

**What it forbids.** Never wait for a missing review, count silence as a pass,
replace a required review, or switch to a paid fallback. Keep automatic
requests off until one live staging trial verifies the scope and response.
