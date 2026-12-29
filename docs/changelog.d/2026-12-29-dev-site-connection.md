## 2026-12-29 - The Dev branch's site can use the CRX Dev database and shows a DEV strip

The Dev branch gets its own site and its own database (Supabase project `duqbejgonfvkqdkyzupk`), so
work there touches neither staging nor the live app. Vercel holds three variables for the Dev branch
only: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (a publishable key) and `VITE_APP_ENV=dev`.

- `vercel.json`: a Content-Security-Policy of its own for the Dev addresses
  (`crx-manager-v1-0-git-dev-mason-wells-projects.vercel.app`, and `dev.croprxsolutions.app` if that
  domain is added later). It allows only the CRX Dev database, so the browser refuses the live and
  staging ones there. The policies for the live app and staging stay as
  they were and don't allow CRX Dev.
- `src/lib/appEnv.ts`: a new `dev` environment, from `VITE_APP_ENV=dev` or, when the variable is missing,
  from the CRX Dev host.
- `src/components/ui/EnvBanner.tsx`: a violet "DEV · not the live app" strip and a "DEV · " tab title. On
  any other database it says "DEV · check which database this uses".

Features that show only outside production (`billingM4Enabled`) show on Dev, as on staging.

Not changed: errors from the Dev site still go to the same Sentry project as the live app.

Tests: `src/lib/appEnv.test.ts`, `src/components/ui/EnvBanner.test.tsx`,
`proofs/maps-step0/staging-probe.test.mjs`. Not verified here: sign-in on the deployed Dev site, which
needs this change merged into `Dev` first.
