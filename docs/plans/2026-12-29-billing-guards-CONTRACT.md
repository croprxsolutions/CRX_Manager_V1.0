# Billing guards: the "job invoiced" history line, and who sets the warning limits

Two low-severity items from the security review of 2026-12-28. One migration, `20270507090000_billing_guards.sql`. No screen changes.

## Behavior

1. **The history line that says a job was billed is written only by the database.** The activity feed's insert rule adds that one kind (`job_invoiced`, whatever its case, spaces or punctuation) to the kinds it already reserves. Every other line a screen writes is unchanged. Existing lines stay as they are.
2. **The Watchdog warnings are shared, so only an admin chooses their limits.** When anyone else who may run the check (a sales rep) runs it, the standard limits are used: 10% acre difference and 3 times the suggested rate. Whatever they send is replaced, without an error. An admin's limits are used as sent, and a bad one is still refused.

## Unchanged

- Who may run the check, its name, arguments, defaults, answer and retry key.
- All four warnings and how each is worked out. A printed label maximum does not depend on either limit.
- Money, stock, invoices and stored records. The migration changes no row.

## Checked in the code before writing it

- Writers of `job_invoiced` are database functions that run as their owner (the job-to-invoice transfer, on both its single and split paths, and `invoice_field_job`; the split billing save writes its own kind, `field_app_split_invoice_saved`). No screen or Edge Function writes it. The migration refuses to apply if a function that names it would be subject to the rule, or if row security is off on the feed.
- The three screens that run the check send the standard limits (the job and invoice banner, Watchdog Exceptions) or none (Office Cockpit). No database function calls it. The limits are not stored as a setting: they are only argument defaults.

## A retry key that straddles the apply

The retry key is matched on the limits actually used. So a call made with a key and other than the standard limits before the apply, then repeated with the same key after it by someone who is not an admin, is refused as a different request. This is accepted:

- No screen sends a retry key to this check, and all of them send the standard limits or none, so their request reads the same before and after.
- Only a call made by hand could meet it. The refusal loses nothing: the check stores no work of its own to lose, and the next call with a new key, or none, runs.

## How

The reviewed function of `20270507080000` is renamed, untouched, to a private name. A short function takes its public name, replaces a non-admin's limits and passes the call on.

## Proof

`node scripts/smoke/prove-field-billing-guards-real-schema.mjs` (Docker, network off): each probe before and after the apply, a real field billing after it, and the undo (`scripts/smoke/billing-guards-reverse.sql`).
