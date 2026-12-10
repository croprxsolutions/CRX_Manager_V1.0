## 2026-12-06 - Blend recipes: a late ingredient load no longer lands on the wrong recipe

Closes #2918.

What changed: opening a recipe loads its ingredients after the name and details are already shown. If the user opened recipe A and then recipe B before A's ingredients came back, A's ingredients could arrive last and replace B's, so the editor showed B's name with A's products and a save wrote A's products onto B. Now:

- Each editor open takes a new number, and ingredients that come back for an older open are ignored. Closing the editor also takes a new number, so a slow load can no longer pop it back open.
- The editor opens at once with no ingredients, and Save and Add Product wait until the opened recipe's ingredients arrive. A failed ingredient read closes the editor instead of leaving another recipe's products under this one's name.
- While a save runs, Cancel and Add Product wait, so a late save result never closes a newer editor and nothing added during the save is dropped.

Proof: six tests in `src/pages/BlendRecipes.test.tsx` cover this: out-of-order ingredient replies, a reply after Cancel, Save and Add Product blocked while loading, a failed read, the editor locked during a save, and Cancel on a slow open. The four new ones fail on the branch's first fix and pass now; all 19 tests in the file pass. Type check and lint are clean.

Deferred (pre-existing, Mason 2026-12-06): a retry after a lost save response can still create a duplicate recipe (#3136); fields edited during a save are dropped, and a rejected ingredient read leaves the editor loading (#3139).

Not verified: not tried on staging in a browser.
