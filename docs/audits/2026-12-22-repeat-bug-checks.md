# Repeat app mistakes since 2026-11-20 and the checks built (2026-12-22)

Source: 445 app `fix`/`hotfix` commits on `origin/staging` (excluding db/ci/docs/agent scopes; the 511 total includes tooling). Many are review rounds on one bug (billing M14 alone is ~20 commits), so distinct bugs are far fewer. Production Sentry (30 days) shows 8 unresolved issues, all one user, max 32 events: almost every repeat was caught in review/QA, not by customers. Diffs read: ~20 representative fixes.

## Root causes (by distinct fixes, approximate)

| Cause | Examples | Existing check? | Machine-detectable? |
|---|---|---|---|
| Late reply lands on the wrong record | BlendRecipes #2918, SalesReports #1996, crews #3718, Blend tickets #3498 | none | yes, when the fetch is inline in the effect (built) |
| Loading flag stuck when a read throws | Compliance #3120, RUP #3124, Logbook #3121, Team Board #3131 | none | yes (built) |
| Blank box becomes 0/NaN; typed value rewritten | NewOrder/Returns ff9af348aa, cycle counts #2866, #2156, job completion #3440 | `numberBoxScan.test.ts` covers the *display* side only | yes (built, on the input side) |
| Older tab overwrites a newer save | Product Detail #2953, crop programs #2964, lots #2951, company #2979, fields #2930 | partly (`recordVersionConcurrency`) | no: needs to know which tables matter |
| Retry or lost reply duplicates | contacts #2994/#2973, deliveries #2925 | idempotency lint rules | no (design-level) |
| Real 0 shown/saved as blank | REI/PHI #2501, logbook 0 gal #3438, job completion #3440 | none | **tried, dropped**: 83 hits, ~70% are text boxes where `""` is the only falsy value; needs type information |
| Role/permission screens | ~32 fixes | tests per screen | no: business rules |
| Money rounding, per-acre math, NaN | ~30 fixes | `money.ts`, hard rules | no: needs the business rule |
| Unsaved typed text lost | ~15 fixes | none | no |
| Date as UTC instead of Chicago | few left | `dateUtils`; 4 harmless file-name uses remain | not worth a rule |

## Checks built

All three: before/after proof on the real pre-fix files, whole-`src/` run read hit by hit, time added to lint ≈ 0.1 s (ESLint TIMING: 47 ms + 39 ms + <10 ms).

1. `stale-reply-guard` — proof: SalesReports at `6d6c23ad96^` fails, fixed version passes. Whole `src/`: 1 hit (FixDeliveryModal, grandfathered in the rule's own list: money screen). Low yield on today's code, because most screens already guard; it stops new ones.
2. `busy-flag-reset-in-finally` — proof: Compliance at `a9459e72f9^` fails, fixed passes. Whole `src/`: 14 raw hits after skipping screens that number their requests; 2 fixed (Team Board activity log, Ground Crews add-member), 12 grandfathered by file. Not caught: Logbook-style cases where the loader is a separate callback (the rule analyses one function).
3. `no-blank-to-number-input` — proof: NewOrder and Returns at `ff9af348aa^` fail, fixed pass. Whole `src/`: 16 hits in 11 files, all real instances, grandfathered (money screens, known issue filed).

False alarms in the final rules: 0 known on current `src/` (I read all 31 hits). The first drafts produced 40 and 28 hits, mostly season/month `<select>`s and `value ? parseFloat : null` forms; both are now excluded.
