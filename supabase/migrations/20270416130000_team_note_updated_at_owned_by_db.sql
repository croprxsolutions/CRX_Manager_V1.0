-- Own team note versions in the database so every real change is visible to editors (#3037).
-- No existing data changes. Rollback: drop trigger team_notes_stamp_updated_at on public.team_notes,
-- then drop function public.stamp_team_note_updated_at().
CREATE OR REPLACE FUNCTION public.stamp_team_note_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF (to_jsonb(NEW) - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at') THEN
    NEW.updated_at := greatest(now(), OLD.updated_at + interval '1 microsecond');
  ELSE
    NEW.updated_at := OLD.updated_at;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.stamp_team_note_updated_at() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS team_notes_stamp_updated_at ON public.team_notes;
CREATE TRIGGER team_notes_stamp_updated_at
  BEFORE UPDATE ON public.team_notes
  FOR EACH ROW EXECUTE FUNCTION public.stamp_team_note_updated_at();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.team_notes'::regclass AND tgname = 'team_notes_stamp_updated_at'
      AND NOT tgisinternal AND tgenabled IN ('O', 'A')
  ) THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: team_notes_stamp_updated_at missing or disabled';
  END IF;
END;
$$;
