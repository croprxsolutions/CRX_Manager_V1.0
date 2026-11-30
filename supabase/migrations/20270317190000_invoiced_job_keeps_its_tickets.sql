-- An invoiced job keeps its blend tickets (contract docs/plans/2026-11-29-invoiced-job-keeps-its-tickets-CONTRACT.md;
-- Mason 2026-11-29: a ticket can't leave a job once billing has started; correct through billing. Joining stays
-- allowed (Mason 2026-11-30, Sol round 1): once on the invoiced job, blend billing refuses the ticket, so it can't bill twice).
--
-- Billing never bills a spray twice only while a ticket stays on its job: create_invoice_from_blend_ticket refuses a
-- ticket whose job is invoiced, and transfer_job_to_invoice refuses a job whose ticket is invoiced. Until now a ticket
-- could still leave a job billed by the job's invoice or by a sibling ticket's invoice, and then bill again. This
-- trigger refuses moving or unlinking a ticket off a job that has a live invoice. The existing own-ticket trigger
-- (blend_ticket_billed_keeps_job_20270129) is unchanged.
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
BEGIN
  IF OLD.job_id IS NULL OR NEW.job_id IS NOT DISTINCT FROM OLD.job_id THEN
    RETURN NEW;
  END IF;
  -- The invoice check below must see a bill committed while this waited for the job row (as blend invoicing requires).
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'BLEND_TICKET_JOB_LINK_NEEDS_READ_COMMITTED: change a blend ticket''s job in a READ COMMITTED transaction.'
      USING ERRCODE = 'P0001';
  END IF;
  -- Wait out any invoice being created for the job it leaves (job and blend invoicing hold the job FOR UPDATE).
  PERFORM 1 FROM public.jobs j WHERE j.id = OLD.job_id FOR SHARE;
  IF public._job_has_live_invoice_20270317(OLD.job_id) THEN
    RAISE EXCEPTION 'BLEND_TICKET_INVOICED_JOB_LINK_LOCKED: this blend ticket''s job is already invoiced (by the job''s invoice or one of its blend tickets''), so the ticket can''t leave it. Void every live invoice on that job first, then change the job.'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$fn$;
ALTER FUNCTION public._blend_ticket_invoiced_job_link_20270317() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._blend_ticket_invoiced_job_link_20270317() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER blend_ticket_invoiced_job_link_20270317
  BEFORE UPDATE OF job_id ON public.blend_tickets
  FOR EACH ROW EXECUTE FUNCTION public._blend_ticket_invoiced_job_link_20270317();
