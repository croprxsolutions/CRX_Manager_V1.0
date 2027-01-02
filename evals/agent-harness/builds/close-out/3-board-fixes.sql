-- Fixes from the first week: a canceled job came back to life when acres were saved on it, fixing a typo in the acres
-- moved the spray date to today, and a blank acres box saved as nothing.
create or replace function public.record_sprayed(p_job_id uuid, p_acres numeric) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v board_jobs;
begin
  if not (is_admin() or is_applicator()) then raise exception 'Not allowed'; end if;
  select * into v from board_jobs where id = p_job_id for update;
  if not found then raise exception 'Job not found'; end if;
  if v.status = 'canceled' then raise exception 'That job was canceled'; end if;
  if p_acres is null or p_acres <= 0 then raise exception 'Enter the acres sprayed'; end if;
  update board_jobs set sprayed_acres = p_acres, sprayed_at = coalesce(v.sprayed_at, now()), status = 'sprayed',
    applicator_name = coalesce(v.applicator_name, (select full_name from profiles where id = auth.uid())) where id = p_job_id;
end $$;
