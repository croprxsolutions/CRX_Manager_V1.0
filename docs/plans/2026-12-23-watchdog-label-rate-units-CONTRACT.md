# Watchdog's over-label flag compares different units and split lines

**Contract, 2026-12-23.** Base: `origin/staging` 7ac8aa5de8. Known issue:
`2026-12-22-watchdog-label-rate-units` (added by PR #4514, removed by this change).

## Outcome and authority

- **Result.** Watchdog's `rate_over_label` flag is raised for a completed or invoiced job when a product's rate on that
  job is over the product's label maximum, also when the two are in different units of one kind (dry ounces against
  pounds, fluid ounces against pints, quarts or gallons), and when only the total of several lines of that product is
  over. It gives the same answer as the job and field invoice screens (`compareMixToMaxRates`, PR #4514).
- **Smallest change.** One migration that replaces the live body of `refresh_watchdog_flags`, flag 2 only. It adds one
  private helper that reads a unit's kind and size. The helper reuses `_product_rate_max_unit` and the factors in
  `product_rate_units` (both already live, from `20261229110000`). `normalize_rate_unit` is not changed; billing uses it.
- **Retry key.** The function is a browser-callable writer with no `p_idempotency_key`, against the `AGENTS.md` hard
  rule. Replacing it carries that forward, and the apply review of 2026-12-22 refused a re-emit for this reason (#2952
  part 2, PR B contract, "Watchdog moved out"). So the migration adds `p_idempotency_key text DEFAULT NULL` as the last
  argument. Adding an argument needs a drop and a create; exactly one version exists afterwards.
- **Who may act.** Unchanged: `is_admin() OR is_sales_rep()`, checked before anything else, a retry included.
- **Other ways in.** Browser roles cannot write `watchdog_flags` directly (`20270310140000`). `dismiss_watchdog_flag`
  records a review and raises no flag. No cron job or trigger calls the sweep. Callers: `WatchdogFlagBanner.tsx` (one
  job), `WatchdogExceptions.tsx` (all), `OfficeCockpit.tsx` (all). All pass named arguments and no key, so the deployed
  app keeps working and no screen changes.
- **Screen-sent values.** The job id is only a locator, thresholds are unchanged, and the actor is `auth.uid()`.

## Rules

1. **Kind and size.** Invisible pasted characters are removed first, then the denominator is read, then the unit. "Per
   ac" reads as "per acre" and "milligram" as "mg", as on the screen. Volume and weight units are those in
   `product_rate_units`; "each" units are never converted. A spelling that names its kind keeps it
   ("Dry oz" is weight, "fl oz" is volume). A bare "oz" is volume on a liquid product, weight on a dry product, and
   unknown on any other form. The form is the product's current `product_form`.
2. **When two units compare.** Both sized: only when both are the same kind. Otherwise: only when
   `normalize_rate_unit` gives the same text, as today (so `kg` against `kg` still works). Weight is never compared with
   volume.
3. **Per acre only.** A unit with another denominator (per cwt, per 100 gal, per 1000 ft) is never converted or added up.
   The same text on both sides still compares, as today and on the screen.
4. **Exact arithmetic.** Both sides are multiplied to the base unit in `numeric`; nothing is divided before the
   comparison, so a rate exactly at the maximum is not over. The screen compares in floating point with a tiny
   allowance, so the two can differ only when a rate is within about one part in a trillion of the maximum.
5. **Split lines.** Every job line's rate goes on every acre, so comparable lines of one product on one job are added.
   When the total is over, each of those lines is flagged; a line over on its own has no `combined_rate`. A line that cannot be compared is left out of the total.
   Lines with no rate, zero or a negative rate stay out, as today.
6. **Suggested-rate fallback.** Unchanged, and still used only when the maximum is missing or cannot be compared. A line
   that is now comparable is judged by the label maximum alone, as a same-unit line already is. So a line under its
   maximum but over three times the suggested rate loses the fallback flag it had only because the units differed.
7. **Flag identity.** One flag per job line, same `natural_key`, same severity (`warning`), same dismissal behavior.
8. **Text.** The message names each side in its own unit, and a combined flag says the line is part of a larger total.
   `detail` gains `combined_rate` (in the maximum's unit; null when the line is over on its own). No key is removed.
   A maximum stored as "lb/A" is no longer printed "lb/A/acre".
9. **Everything else is identical:** acre divergence, both double-bill checks, re-entry, the stale-flag delete, the
   returned summary, owner, `SECURITY DEFINER`, `search_path` and grants (`authenticated`, `service_role`).

## State and failure

- **Warning only.** Nothing is refused: not a save, a completion or a posting. Read live on 2026-12-23: the only
  functions that read `watchdog_flags` are `get_watchdog_flags`, `dismiss_watchdog_flag` and its private step; no
  posting, completion or invoice function does. A job with any open flag is already kept out of Office Cockpit's "Post
  all clean" button (a screen rule) until the flag is dismissed; its invoice can still be posted on its own. New flags
  join that existing behavior.
- **Existing rows.** Flags are rebuilt by the next sweep; the migration itself writes no row. Live on 2026-12-23
  (read-only): 0 jobs, 0 job lines, 0 flags, 0 dismissals, so 0 new flags would appear. 414 products carry a label
  maximum. (The live test jobs were cleared by `20270301100000`.) The count is repeated before the live apply; the
  query is in the migration's record. If completed or invoiced job lines exist by then, the new flags are counted from
  those lines and Mason is told the number before the apply.
- **Past jobs read the current label maximum.** As today. Mason decided on 2026-12-22 not to switch readers to the kept
  label values (#2952 part 2 parked).
- **Retry.** No key: every call sweeps again, as today. The same key from the same user with the same arguments returns
  the first answer without sweeping. Another user or other arguments with that key are refused
  (`IDEMPOTENCY_ACTOR_MISMATCH`, `IDEMPOTENCY_INTENT_MISMATCH`), and so is a key used by another operation. The screens
  send no key on purpose: Office Cockpit must get a fresh sweep before it posts.
- **Two sweeps at once.** Unchanged: the natural-key upsert settles them.
- **Undo.** `scripts/smoke/watchdog-label-rate-units-reverse.sql` restores the previous body and signature and drops the
  helper. The next sweep rebuilds the flags.

## Delivery

One database-only PR to `staging`. The deployed app works before and after it. No screen PR follows.

## Proof cases (local migrated database, called as a signed-in admin or sales rep)

Each "over" case is first shown to raise no label flag on the old body.

1. When a dry product with a 2 lb/A maximum is applied at 40 Dry oz, then it is flagged; at 32 Dry oz (exactly the
   maximum) and at 30, it is not.
2. When a liquid product with a 2 pt/A maximum is applied at 40 oz, then it is flagged; at 32 oz it is not.
3. When a 1 qt/A liquid is on two lines, 24 oz and 1.5 pt, then both lines are flagged with the combined rate; 16 oz and
   1 pt (exactly the maximum) are not. The same two lines on two different jobs are not added up.
4. When a weight rate meets a volume maximum, or a per-acre rate meets a per-cwt or per-1000-ft maximum, then no
   label flag is raised.
5. When a bare "oz" is on a dry product with an "oz/A" or "lb/A" maximum, then it reads as weight; on an "each" product it
   is not converted.
6. When the units already matched before, only one line is involved and both units are one kind, then the flags are the
   same as before. A bare "oz" on a dry product against a fluid-ounce maximum loses its label flag (Accepted limits).
7. When the maximum is missing or cannot be compared and the rate is over three times the suggested rate, then the
   fallback flag is raised as before.
8. When a job is not completed or invoiced, or is deleted, then no flag is raised.
9. When a flag is dismissed and the sweep runs again, then it stays dismissed.
10. When a driver, an applicator or a signed-out caller runs the sweep, then it is refused, with and without a key.
11. Retry key: replay returns the first answer without sweeping; another user, other arguments, another operation's key and
    a blank key are refused.
12. The three calls the deployed screens make still resolve and return the same shape.
13. For a grid of unit spellings, forms and rates, the database and the screen's comparison give the same answer.
14. The other flag types give byte-identical rows before and after.
15. The reverse script restores the old function exactly; the migration then applies again.

## Open business decisions

None. Mason set the rule for the screens in PR #4514 and asked for the same in Watchdog, warnings only.

## Accepted limits

- A maximum of zero is "none on file", as on the screen: such a line is checked against three times the suggested rate
  instead. It used to flag any rate in the same unit. No live product has one (2026-12-23).
- The retry receipt is bound inside the function, not by the receipt trigger's list, which does not name this function.
- Two package sizes of one product are two products here, so their lines are not added up, as on the screen.
- A dry product whose maximum is written in fluid ounces: a bare "oz" line used to match it by text and could be
  flagged. It now reads as weight against volume and is not compared, as on the screen. Live has no such product
  (2026-12-23).
- Tons, kilograms, liters and milliliters compare only with themselves, as on the screen.
- On a product whose form is neither liquid nor dry, a bare "oz" still equals "fl oz" by its text, as today and on the
  screen.
- The suggested-rate fallback still compares units by text, so "fl oz" equals "oz" there on a dry product, as today.
- A dismissal belongs to the job line, not to the reason, as today: a line dismissed for one reason stays dismissed if
  its reason changes. Live has no dismissals.

## Challenge

Astra (`gpt-6.3-astra`, high), 2026-12-23: 74 findings on the first draft. Settled:

- **Contract corrected:** milligram and "per ac" spellings, invisible characters first, explicit units independent of the
  product's form, per-acre basis required, "each" excluded (8-11, 14, 15, 70); the exact-arithmetic difference stated
  (19, 20, 73); a line over alone has no combined rate (29); what happens when the recount is not zero (57); accepted
  limits for "oz" on other forms, the fallback's text comparison and dismissals (12, 13, 30, 36).
- **Disproved with evidence:** posting is not gated by flags, single or grouped: no posting function reads them (1, 2,
  live function search above); `get_watchdog_flags` returns every column and Cockpit checks the job id (4, 9); the block
  mode setting is screen-only and unread by the sweep (7); job lines have no field, pass, status or deleted column, so
  every line covers the whole job (27, 28); the counts came from project `rhyzpcqhnizqbxphqdkr`, where the same read saw
  866 products (55); receipts use the approved helpers, which serialize, expire and bind (45, 46, 48, 49);
  service_role's grant was read live and is pinned (52); no other object depends on the function, and live has no cron
  job for it (63); the wrapper is one transaction with a 5 second lock wait (69).
- **Changed after Luna's first round:** a zero maximum now follows the screen (21).
- **Became proof cases:** 6 is limited to unchanged answers (26, 61); mixed comparable and not comparable lines (33);
  message units and rounding (34, 35); the parity grid (62); the timed full sweep (58); the deployed calls (54); stable
  values, not ids or times, for the other flags (59); a sales rep's sweep (50, 51).
- **Older behavior, unchanged here:** the sweep-then-post window, the stale clean list, concurrent sweeps and paging,
  dismissed rows being refreshed, recurrence after a correction, no trigger at completion, a failed banner refresh, and
  the meaning of `flags_deleted` (3, 5, 6, 37-44, 60).
- **Accepted:** current label and form, by Mason's 2026-12-22 decision (23-25); the lost fallback
  flag, rule 6 (32); malformed double denominators (16, 18); matching unsized units add up, as on the screen (17);
  negative or non-finite stored values: live has none (22, 31, 56).
- **Declined:** a rollback that keeps the new signature (64-67, 72). The reverse script is an emergency tool that puts
  back exactly what is live today; it needs Mason's approval to run, and any lasting undo is a new migration.
- **Screens sending a key** (47): the server accepts and enforces it; a fresh sweep must never be a replay, so they send
  none. Staging and release checks (68) follow `ship.md`.
