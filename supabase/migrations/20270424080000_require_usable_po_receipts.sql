-- Normal PO receiving records only usable stock. Keep historical exceptions readable and reversible.
SET LOCAL lock_timeout = '5s';

DO $preflight$
BEGIN
  IF current_setting('lock_timeout') <> '5s' THEN
    RAISE EXCEPTION 'USABLE_PO_RECEIPT_TRANSACTION_REQUIRED';
  END IF;
  -- The serialized receiver inserts the receipt before increasing the PO line total.
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
      WHERE oid = to_regprocedure('public._section9_receive_po_items_serialized(jsonb,uuid,text,boolean)'))
      IS DISTINCT FROM 'b9ac64cb9facffd8e3661e51081b9a18'
  THEN RAISE EXCEPTION 'USABLE_PO_RECEIPT_SOURCE_DRIFT'; END IF;
END
$preflight$;

CREATE FUNCTION public._require_usable_po_receipt()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $function$
DECLARE
  remaining numeric;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.condition IS NOT DISTINCT FROM OLD.condition THEN
    RETURN NEW;
  END IF;

  IF NEW.condition IS NULL OR NEW.condition NOT IN ('good', 'short') THEN
    RAISE EXCEPTION 'RECEIVING_CONDITION_NOT_USABLE: Only enter usable goods as Good or Short. Set damaged, wrong or mixed goods aside and report separately.';
  END IF;

  IF NEW.condition = 'short' THEN
    SELECT quantity_ordered - quantity_received INTO remaining
    FROM public.purchase_order_items
    WHERE id = NEW.po_item_id AND purchase_order_id = NEW.purchase_order_id
    FOR UPDATE;
    -- On a condition correction the saved quantity is already in the line total.
    IF remaining IS NULL OR remaining <= (CASE WHEN TG_OP = 'INSERT' THEN NEW.quantity_received ELSE 0 END) THEN
      RAISE EXCEPTION 'RECEIVING_SHORT_FILLS_LINE: Nothing was received. Check the current PO balance. Choose Good if the delivery fills the line.';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public._require_usable_po_receipt() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER a2_require_usable_po_receipt
  BEFORE INSERT OR UPDATE OF condition ON public.receiving_records
  FOR EACH ROW EXECUTE FUNCTION public._require_usable_po_receipt();
