-- Freeze payer reporting and link changes without rewriting the existing owner report.
DO $reverse$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
    WHERE oid = to_regprocedure('public.get_payer_program_completion(integer)')
      AND md5(replace(prosrc, chr(13), '')) = '5925417087bd1e1ffdc0023dd0aea0bb'
  ) THEN
    RAISE EXCEPTION 'PAYER_PROGRAM_REVERSE_REPORT_MISMATCH';
  END IF;

  REVOKE EXECUTE ON FUNCTION public.get_job_payer_program_links(uuid) FROM authenticated;
  REVOKE EXECUTE ON FUNCTION public.set_job_payer_program_link(uuid, uuid, uuid, uuid, uuid, text) FROM authenticated;
  REVOKE EXECUTE ON FUNCTION public.get_payer_program_completion(integer) FROM authenticated;
  REVOKE EXECUTE ON FUNCTION public.get_program_progress_summary() FROM authenticated;
  ALTER TABLE public.job_payer_program_links DROP CONSTRAINT job_payer_program_links_saved_split_fk;
END;
$reverse$;
