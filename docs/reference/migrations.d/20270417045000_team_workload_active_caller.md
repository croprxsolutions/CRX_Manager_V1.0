**LOCAL CANDIDATE — NOT APPLIED.** `20270417045000_team_workload_active_caller.sql` (SQL sha256: `eec40266032721c82de1fae2e42caee64661e685c5646f11b676da6c9e388364`). Team Board #2962 uses `public.is_active_profile()` for workload access, matching the board's direct reads. Active staff keep the same result in all five Team Board roles.

The migration updates `public.get_team_workload()` in place and verifies the body, `SECURITY DEFINER`, search path, owner and grants. The source search found no scheduled job, Edge Function, or other database function that calls it. The profile check applies to all callers, including `service_role`.

Local proof command `node scripts/smoke/prove-team-workload-active-caller-real-schema.mjs` compares active workloads across the change and checks refused callers after it. The real-schema run is pending Docker access. Rollback would use a reviewed forward migration restoring the body from `20270416040000_team_note_expiry_and_due_reminders.sql`.
