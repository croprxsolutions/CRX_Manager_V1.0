## 2026-12-06 - Blend recipes: a late ingredient load no longer lands on the wrong recipe

Closes #2918.

What changed: opening a recipe loads its ingredients after the name and details are already shown. If the user opened recipe A and then recipe B before A's ingredients came back, A's ingredients could arrive last and replace B's, so the editor showed B's name with A's products and a save wrote A's products onto B. Each editor open now takes a new number, and ingredients that come back for an older open are ignored. Closing the editor (Cancel, the X, or after a save) also takes a new number, so a slow load can no longer pop the editor back open after the user closed it.

Proof: two new tests in `src/pages/BlendRecipes.test.tsx` hold each recipe's ingredient read and release them out of order. Both fail on the old code and pass now; the other 13 tests in the file still pass. Type check and lint are clean.

Not verified: not tried on staging in a browser.
