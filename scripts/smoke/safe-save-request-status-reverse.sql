-- Rollback for 20270501190000_safe_save_request_status. Run as ONE transaction (psql -1).
-- Drops the lookup, the receipt trigger and its function. Receipts already extended to 30 days keep their
-- date. Deletes no rows. The migration's ledger row stays: remove it by hand before applying the file again.
-- Refuses once a later migration has added an operation to the trigger: undo that one first. Take the safe-save screens back first: without the lookup they treat every check as
-- failed, and Try again still works.
SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE safe_save_request_status_reverse_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $pre$
BEGIN
  IF to_regclass('pg_temp.safe_save_request_status_reverse_tx') IS NULL THEN
    RAISE EXCEPTION 'SAFE_SAVE_REQUEST_STATUS_REVERSE: run this file as one transaction (psql -1)';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.safe_save_request_status_reverse_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'SAFE_SAVE_REQUEST_STATUS_REVERSE: run this file as one transaction (psql -1)';
  END IF;
  IF to_regprocedure('public.get_request_status(text)') IS NULL
     OR to_regprocedure('public._keep_safe_save_receipt_30_days()') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.idempotency_keys'::regclass
                     AND tgname = 'keep_safe_save_receipt_30_days') THEN
    RAISE EXCEPTION 'SAFE_SAVE_REQUEST_STATUS_REVERSE: not applied, or already rolled back';
  END IF;
  IF (SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE tgrelid = 'public.idempotency_keys'::regclass
        AND tgname = 'keep_safe_save_receipt_30_days')
     NOT LIKE '%WHEN ((new.operation = ANY (ARRAY[''save_blend_recipe''::text, ''create_delivery_with_items''::text])))%' THEN
    RAISE EXCEPTION 'SAFE_SAVE_REQUEST_STATUS_REVERSE: a later migration changed the trigger; undo that one first';
  END IF;
END
$pre$;

DROP TRIGGER keep_safe_save_receipt_30_days ON public.idempotency_keys;
DROP FUNCTION public._keep_safe_save_receipt_30_days();
DROP FUNCTION public.get_request_status(text);
