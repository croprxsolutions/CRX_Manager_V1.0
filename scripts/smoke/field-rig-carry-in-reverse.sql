-- Reverse of 20270505080000_rig_carry_in.sql.
-- Drops the one read it added. No tank, stock or other row changes, and nothing in the database calls it.
-- The tablet screen may stay: it then says the carry-in could not be checked, and Confirm works as before. Better to put the earlier
-- screen back first.
-- NEWEST FIRST: it is refused while the ledger (supabase_migrations.schema_migrations) holds any later migration. Undo that one
-- first. This file takes out its own row, so the migration can be applied again and the undo of an earlier one can go on.
-- Run as the migration owner (postgres). The file is its own transaction.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $reverse_preflight$
DECLARE v_names text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE name = '20270505080000_rig_carry_in') THEN
    RAISE EXCEPTION 'RIG_CARRY_IN_REVERSE: 20270505080000 is not in the ledger, so it is not applied here or what came later is unknown';
  END IF;
  -- Anything later may count on what this file takes back. A row's version is its stamp, or on production the time it was applied.
  SELECT string_agg(COALESCE(l.name, 'version ' || l.version), ', ' ORDER BY l.version) INTO v_names
    FROM supabase_migrations.schema_migrations l, supabase_migrations.schema_migrations me
   WHERE me.name = '20270505080000_rig_carry_in' AND (l.version > me.version OR (l.name ~ '^[0-9]{14}_' AND l.name > me.name));
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'RIG_CARRY_IN_REVERSE: later migrations are applied: %. Undo them first, newest first.', v_names;
  END IF;
  -- A body changed outside a migration would be lost.
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid = to_regprocedure('public.get_rig_carry_in(uuid)'))
       IS DISTINCT FROM '95b871d8ca67af36d50f9ecc6bf6f429' THEN
    RAISE EXCEPTION 'RIG_CARRY_IN_REVERSE: get_rig_carry_in is not the body 20270505080000 wrote';
  END IF;
END
$reverse_preflight$;

DROP FUNCTION public.get_rig_carry_in(uuid);

DELETE FROM supabase_migrations.schema_migrations WHERE name = '20270505080000_rig_carry_in';

COMMIT;
