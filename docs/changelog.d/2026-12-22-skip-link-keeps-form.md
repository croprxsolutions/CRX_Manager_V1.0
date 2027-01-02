## 2026-12-22 - "Skip to main content" keeps what staff typed

The "Skip to main content" keyboard link now moves to the page content without changing the page address (#4419). Before, on New Purchase Order, New Quote and the new field invoice opened from another page, it cleared everything typed without asking, and on a duplicated product it dropped the note naming the source product. The unsaved-changes warning still opens when leaving afterwards. Screen only: nothing saved changes.
Tests: `src/components/layout/AppLayout.test.tsx`, `src/pages/NewPurchaseOrder.leaveDuringSave.test.tsx`, and the local browser specs `skip-link-keeps-form.spec.ts` and `new-po-leave-during-save.spec.ts`. No real screen reader was used.
