-- Normal PO receiving records only usable stock. Keep historical exceptions readable and reversible.
SET LOCAL lock_timeout = '5s';

DO $preflight$
BEGIN
  IF current_setting('lock_timeout') <> '5s' THEN
    RAISE EXCEPTION 'USABLE_PO_RECEIPT_TRANSACTION_REQUIRED';
  END IF;
END
$preflight$;

CREATE FUNCTION public._require_usable_po_receipt()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.condition IS NOT DISTINCT FROM OLD.condition THEN
    RETURN NEW;
  END IF;

  IF NEW.condition IS NULL OR NEW.condition NOT IN ('good', 'short') THEN
    RAISE EXCEPTION 'RECEIVING_CONDITION_NOT_USABLE: Only enter usable goods as Good or Short. Set damaged, wrong or mixed goods aside and report separately.';
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public._require_usable_po_receipt() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER a2_require_usable_po_receipt
  BEFORE INSERT OR UPDATE OF condition ON public.receiving_records
  FOR EACH ROW EXECUTE FUNCTION public._require_usable_po_receipt();
