## 2026-12-22 - Safe-save trial: Blend Recipes and New Delivery on a bad connection

- When a save's reply is lost, both screens now ask the server what happened (`get_request_status`) before they say anything. If it saved, they carry on as normal. If nobody can tell yet, the form stays as typed with one message and **Try again**, which repeats the same request, so it cannot save twice.
- After leaving or reloading, the form says what became of the last save. Different content asks before it adds a second record.
- A reply that lands after the person left no longer moves them or closes what they opened next. A refusal that lands late is shown in a note that stays until dismissed.
- Fixed on the way: Escape on a question over the recipe editor closed the editor behind it.
- Shared code: `src/hooks/useSafeSave.ts` and `src/components/SafeSaveNotice.tsx`. Only these two screens use them, and an operation may join only once the lookup and the 30-day receipts list it (`20270501190000_safe_save_request_status`, which must be live first).
- Rules, limits and proof cases: `docs/plans/2026-12-22-safe-save-trial-CONTRACT.md`. Browser proof: `scripts/local-app/e2e/safe-save-trial.spec.ts`.
