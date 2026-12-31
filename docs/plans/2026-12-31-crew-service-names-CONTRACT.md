# Crew service names: behavior contract

Read at `origin/Dev` 27b129c6d3 (2026-12-31). Production checked read-only the same day. Follows
`2026-12-06-crew-customer-columns-CONTRACT.md` and the crew product change (#4785, #4786), the same pattern.

## 1. Outcome and authority

**Business result (Mason, 2026-12-25):** drivers and applicators see no money. Two records are left: the application
service list (its default rate per acre) and blend recipe lines (their price). Return credit amounts were checked too.

**Facts** (read live 2026-12-31)
- Every signed-in user is the Postgres role `authenticated`, so a column grant cannot differ by app role: crews need their
  own view, and the tables need a role rule.
- `returns_select` is admin, sales rep, or the person who requested the return; `return_items_select` follows it.
  Only `create_return` makes a return (no insert policy or other writer), and it refuses everyone but an active admin or
  sales rep. So a driver or applicator cannot be the requester. The requester clause only matters after a requester's
  role changes or their account is switched off. No screen needs it.
- `blend_recipes` (name, crop, timing; no price) is read by admin, sales reps and applicators. It stays as it is.
- `customer_application_rates` and `field_job_service_rate_snapshots` are already office-only.

**Every reader of these tables**

| Read | Who can reach it | Uses a price? | Change |
|---|---|---|---|
| `Jobs` service ("Type") filter list | applicator, admin, rep | no: id, name | view |
| `JobDetail` crew job, service name | applicator | no: name | view |
| `JobDetail` service picker, billing details, linked rig | admin, rep | picker: yes | stays |
| `JobDetail` load recipe lines | admin, rep (button is office-only) | yes | stays |
| `JobDetail`, `DispatchBoard` recipe names (`blend_recipes`) | applicator, admin, rep | no | stays |
| Customer Detail, field invoice, split billing, blend ticket pages | admin, rep, Office (customers) | yes | stays |
| Application Fees pages | admin | yes | stays |
| Blend Recipes page, manual blend ticket | admin, rep | yes | stays |
| Returns page, reconciliation | admin, rep | yes | stays |

No driver page reads any of them. No view depends on them and no Realtime publication carries them. Functions that read
them run as owner, so they keep working. The seven a signed-in user may call were read live: six refuse anyone without
an office role and `void_invoice` returns nothing; the two field-work saves that record a rate for billing return none
of it. No caller-rights function crews can call reads these tables. `return_item_sources_select` needs the return line AND the source invoice line, so it only narrows.

**Design, in two PRs so no phone is caught between them:**
- **PR 1 (adds only):** view `public.application_services_crew`, owned by `postgres`, `security_barrier`, read-only:
  `id, name, is_active, sort_order`. Rows: every service, to any active profile (today's rule) or a role that bypasses
  RLS. Jobs and the crew job page read it. Nobody loses a read.
- **PR 2 (the restriction):** `application_services_select` and `blend_recipe_items_select` become admin, Office or sales
  rep. `returns_select` and `return_items_select` become admin or sales rep (the requester clause goes). PR 2 stays out of
  `Dev` until an app release with PR 1 is live and crews have reloaded.
- **No recipe-line view:** no crew screen reads recipe lines, so a view would have no reader.

**Who may act:** reads only. Write rules, grants on the tables, functions and data are untouched. An update or delete that
filters or returns rows also needs the read rule, so a former requester or recipe creator without an office role can no
longer change those rows through the API; the app has no such path.

## 2. State and failure

- **Office roles:** admin, Office and sales reps read services and recipe lines exactly as today; admin and reps read
  returns exactly as today. An Office account reads no returns today, except one it requested in an earlier rep role
  (none exist); after PR 2 it reads none. Office has no Returns page.
- **Other accounts:** a commission recipient login has no page; it reads the view like any active profile.
- **Rollout:** PR 1's migration is applied before its app release; without the view the crew job page would not load, so
  the release waits for that apply. PR 2 applied early would leave an old app showing
  "Service unavailable" on a crew job and an empty Type filter; nothing is saved from either.
- **Undo:** correct the view or the screen and keep the restriction. Putting the old rules back is a last resort that needs
  Mason's yes.

## 3. Proof cases (real migrated schema, each user as `authenticated`; the local app for the embeds)

1. When a driver, applicator or commission recipient reads services or recipe lines after PR 2, then 0 rows.
2. When they read the view, then every service, the retired one too, with exactly the four columns; asking for the rate is an error.
3. When admin, Office or a rep reads services and recipe lines, then the same rows and values as before.
4. When a requester whose role became driver or applicator, or whose account is off, reads the return after PR 2, then 0 rows. A rep requester still reads it.
5. When an inactive account or `anon` reads the view, then nothing or permission denied; when a crew member writes through it, permission denied.
6. When an applicator opens Jobs and a job with a service, then the service name and the Type filter show, no request fails and no reply carries a rate or price. A driver's pages load the same way.
7. When a rep or admin opens the job, then the picker still shows the rate, and a recipe's line price still arrives.
8. When an applicator or driver calls `create_return`, then it is refused.
9. PR 1 alone changes no existing read for any role.

## Open business decisions

None. Out of scope, each its own change: the invoice read rules, and who may insert a blend recipe directly.

## Challenge

Astra (gpt-6.3-astra, high), 2026-12-31, 70 findings, from a packet without the reverse scripts or the full schema.

- **Adopted (wording):** 1, 2 (former reps now in Office), 3 (writes that need the read rule, stated above), 18, 46 (a missing
  view fails the crew job page, so the apply comes first), 11 (function inventory above).
- **Answered by a proof case:** 17, 25, 29, 45, 59 (the local app: applicator and driver pages, every reply scanned for the
  amounts and price field names), 4, 24, 30, 31, 48, 49, 54, 60, 61, 64 (the real-schema proof: ten accounts, active, retired and
  priced rows, former requesters, both undos), 47, 52 (each file's own checks run there and under autocommit).
- **Settled already:** 5, 7, 9 (Mason's rule is by role: no money for field roles), 6 and 8 (unchanged reads), 43, 44, 67, 68 (two
  PRs, the second on hold, as for customers and products; one restriction file is simpler than two).
- **Checked, no change:** 12, 13, 14, 15, 16, 22 (`jobs_crew`, `job_fields` and applied info carry no price column; `blend_recipes`
  has none; the recipe buttons need `canEdit`, admin or rep only; the rig helper returns early for crews), 23 (their reads
  are identical before and after for every office role), 40, 41, 53, 55, 56, 63 (an old app shows "Service unavailable" on a job
  and saves nothing from it; crews cannot save a job), 50, 51 (a lock timeout rolls the whole file back), 57, 58, 62.
- **Behavior from before, not this change:** 10 (typed text in a name), 19, 21, 26, 27, 28, 32, 33, 34, 42, 65, and 35 to 39 (what a
  device already showed or kept is not taken back; the rule covers every read after PR 2).
- **Not adopted:** 20, 66 (one read for every role: same rows and values, less code), 69, 70.

## Settled for Luna

- Two PRs on purpose: PR 1 removes no read. PR 1 says so in neutral words.
- No recipe-line view, because no crew screen reads recipe lines.
