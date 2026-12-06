## 2026-12-06 - Delivery Detail hides Email Confirmation from office staff (#2927)

- `src/pages/DeliveryDetail.tsx`: office users no longer see Email Confirmation on a completed delivery. Its first step (`close_delivery_receipt`) allows only admin and sales rep, so for office it always failed with a permission error and sent nothing. Screen-only change; the database, permissions and who can send are unchanged. Admin and sales rep still see and use it; office still sees Receipt PDF.
- Proof: new test in `src/pages/DeliveryDetail.completion.test.tsx` renders a completed delivery as office; it fails without the change (button shown) and passes with it. All 84 Delivery Detail tests, eslint and tsc pass.
- Not verified: a browser walkthrough as an office user. Drivers also pass the screen check and would hit the same refusal; not changed here.
