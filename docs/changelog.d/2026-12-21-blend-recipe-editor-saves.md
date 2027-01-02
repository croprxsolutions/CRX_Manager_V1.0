## 2026-12-21 - Blend Recipes: the editor locks while it saves or loads, and a failed load is explained

- The whole recipe editor locks while a save runs, so nothing typed then is dropped. A failed save unlocks it with the typing kept (#3139).
- No other recipe opens until the save finishes. Closing the editor after a failed or unanswered save reads the list again first, so a reopened recipe shows what was saved (#3139).
- Any failed read of the recipe list, including the first one, now shows Try again instead of old rows, an empty list or endless loading (#3139).
- A saved recipe shows "Loading this recipe's products…" and stays locked until they arrive. If they cannot be read, for any reason, a message appears and the editor closes (#3139).
- After a failed save the keyboard focus returns to Save, and a read that fails after leaving the page shows no error on the next screen (#3139).

Still open in #3139: a stalled save keeps the editor locked until it settles or the page is reloaded.

Screen only.
