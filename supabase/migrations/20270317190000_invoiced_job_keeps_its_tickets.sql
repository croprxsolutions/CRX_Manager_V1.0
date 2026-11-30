-- An invoiced job keeps its blend tickets (contract docs/plans/2026-11-29-invoiced-job-keeps-its-tickets-CONTRACT.md;
-- Mason 2026-11-29: freeze the link both ways while billing has started; correct through billing).
--
-- Billing never bills a spray twice only while a ticket stays on its job: create_invoice_from_blend_ticket refuses a
-- ticket whose job is invoiced, and transfer_job_to_invoice refuses a job whose ticket is invoiced. Until now a ticket
-- could still leave (or join) a job billed by the job's invoice or by a sibling ticket's invoice, and then bill again.
-- This trigger refuses any change of blend_tickets.job_id, on insert or update, while the old or the new job has a
-- live invoice. The existing own-ticket trigger (blend_ticket_billed_keeps_job_20270129) is unchanged.
--
-- Rollback (only after #2679's Undo Filing no longer calls the helper): a new reviewed migration running
--   DROP TRIGGER blend_ticket_invoiced_job_link_20270317 ON public.blend_tickets;
--   DROP FUNCTION public._blend_ticket_invoiced_job_link_20270317();
--   DROP FUNCTION public._job_has_live_invoice_20270317(uuid);

DO $pre$
BEGIN
  IF to_regprocedure('public._job_has_live_invoice_20270317(uuid)') IS NOT NULL
     OR to_regprocedure('public._blend_ticket_invoiced_job_link_20270317()') IS NOT NULL THEN
    RAISE EXCEPTION 'INVOICED_JOB_LINK_PREFLIGHT: this migration already ran';
  END IF;
END
$pre$;

-- True while anything bills job p_job_id: the job's own invoice, the invoice the job points at, or a blend invoice of
-- any ticket on the job (soft-deleted tickets too, as job invoicing counts them). "Live" is the billing RPCs' test.
CREATE FUNCTION public._job_has_live_invoice_20270317(p_job_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.invoices i
                  WHERE i.job_id = p_job_id
                    AND i.status NOT IN ('voided', 'cancelled') AND i.deleted_at IS NULL)
      OR EXISTS (SELECT 1 FROM public.jobs j JOIN public.invoices i ON i.id = j.invoice_id
                  WHERE j.id = p_job_id
                    AND i.status NOT IN ('voided', 'cancelled') AND i.deleted_at IS NULL)
      OR EXISTS (SELECT 1 FROM public.blend_tickets bt JOIN public.invoices i ON i.blend_ticket_id = bt.id
                  WHERE bt.job_id = p_job_id
                    AND i.status NOT IN ('voided', 'cancelled') AND i.deleted_at IS NULL);
$fn$;
ALTER FUNCTION public._job_has_live_invoice_20270317(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._job_has_live_invoice_20270317(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public._blend_ticket_invoiced_job_link_20270317()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_old_job uuid := CASE WHEN TG_OP = 'UPDATE' THEN OLD.job_id END;
BEGIN
  IF NEW.job_id IS NOT DISTINCT FROM v_old_job THEN
    RETURN NEW;
  END IF;
  -- The invoice check below must see a bill committed while this waited for the job row (as blend invoicing requires).
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'BLEND_TICKET_JOB_LINK_NEEDS_READ_COMMITTED: change a blend ticket''s job in a READ COMMITTED transaction.'
      USING ERRCODE = 'P0001';
  END IF;
  -- Wait out any invoice being created for either job (job and blend invoicing hold the job FOR UPDATE).
  PERFORM 1 FROM public.jobs j WHERE j.id IN (v_old_job, NEW.job_id) ORDER BY j.id FOR SHARE;
  IF v_old_job IS NOT NULL AND public._job_has_live_invoice_20270317(v_old_job) THEN
    RAISE EXCEPTION 'BLEND_TICKET_INVOICED_JOB_LINK_LOCKED: this blend ticket''s job is already invoiced (by the job''s invoice or one of its blend tickets''), so the ticket can''t leave it. Void that invoice first, then change the job.'
      USING ERRCODE = 'P0001';
  END IF;
  IF NEW.job_id IS NOT NULL AND public._job_has_live_invoice_20270317(NEW.job_id) THEN
    RAISE EXCEPTION 'BLEND_TICKET_INVOICED_JOB_LINK_LOCKED: that job is already invoiced (by the job''s invoice or one of its blend tickets''), so a ticket can''t be added to it. Void that invoice first, or pick another job.'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$fn$;
ALTER FUNCTION public._blend_ticket_invoiced_job_link_20270317() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._blend_ticket_invoiced_job_link_20270317() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER blend_ticket_invoiced_job_link_20270317
  BEFORE INSERT OR UPDATE OF job_id ON public.blend_tickets
  FOR EACH ROW EXECUTE FUNCTION public._blend_ticket_invoiced_job_link_20270317();
