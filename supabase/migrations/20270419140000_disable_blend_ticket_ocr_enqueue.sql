-- #2563 item 1: refuse new blend-ticket OCR jobs at the queue boundary.
-- This also rolls back the ticket and image metadata in a legacy scan RPC.
-- Manual saves and receipt replays keep the existing RPC contract.
CREATE OR REPLACE FUNCTION public._refuse_blend_ticket_ocr_enqueue()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $function$
BEGIN
  RAISE EXCEPTION 'BLEND_TICKET_OCR_DISABLED: Create blend tickets manually.'
    USING ERRCODE = '22023';
END;
$function$;

REVOKE ALL ON FUNCTION public._refuse_blend_ticket_ocr_enqueue()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE TRIGGER refuse_blend_ticket_ocr_enqueue
  BEFORE INSERT ON public.ocr_processing_queue
  FOR EACH STATEMENT EXECUTE FUNCTION public._refuse_blend_ticket_ocr_enqueue();
