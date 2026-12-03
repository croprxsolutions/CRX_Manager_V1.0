## 2026-12-03 — Keep blend recipe ingredients with the selected recipe

When recipes are opened in quick succession, the editor waits for the latest selection's ingredients before allowing a save. An older reply cannot replace the ingredients or reopen a cancelled editor.

Regression tests reproduced the race in both reply orders and after cancelling a new recipe. All three pass with the fix, and the save test verifies the selected recipe ID and ingredients in the outgoing request. The tests use mocked database responses.
