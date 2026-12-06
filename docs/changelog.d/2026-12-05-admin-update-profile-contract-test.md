## 2026-12-05 - Users-screen save contract test now checks the real argument names (#3088)

- `src/lib/rpcContracts.test.ts` described `admin_update_profile` with made-up names (`p_user_id`, `p_full_name`, ...), so it could never catch a change to the real save. It now uses the real names (`target_user_id`, `new_*`, `p_expected_updated_at`, `p_idempotency_key`) and a type check that fails `tsc` if the test and the generated database types (`src/types/supabase.ts`) ever differ.
- Test-only; no app code changes. Closes #3088.
- Proof: `npx vitest run src/lib/rpcContracts.test.ts` 99/99; `npx tsc --noEmit -p tsconfig.app.json` clean; renaming one field in the test made `tsc` fail with TS2344, as intended.
