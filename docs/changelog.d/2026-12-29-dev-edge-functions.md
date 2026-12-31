## 2026-12-29 - Merges into Dev can update CRX Dev's edge functions

New workflow `.github/workflows/functions-dev.yml` ("Dev edge functions"), on the `Dev` branch only. After a push
to `Dev` that changes `supabase/functions/`, it deploys every function to CRX Dev (`duqbejgonfvkqdkyzupk`), the way
`db-apply.yml` does for staging. A failed run posts to `#crx-alerts`.

- It does nothing until the `dev-db` environment holds `DEV_SUPABASE_ACCESS_TOKEN`, a token limited to CRX Dev.
- `ALLOWED_ORIGIN` is set in CRX Dev. `RESEND_API_KEY` stays unset on purpose, so Dev sends no emails.

Tests: `.github/scripts/functions-dev.test.mjs`. Not verified here: a real deploy, which needs the token.
