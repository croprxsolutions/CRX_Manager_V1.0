-- #2541: Keep marker IDs and their original save receipts after field removal.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

ALTER TABLE public.field_marker_create_receipts
  DROP CONSTRAINT IF EXISTS field_marker_create_receipts_field_id_fkey;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE contype = 'f'
      AND conrelid = 'public.field_marker_create_receipts'::regclass
      AND confrelid = 'public.fields'::regclass
  ) THEN
    RAISE EXCEPTION 'Unexpected foreign key from field_marker_create_receipts to fields remains';
  END IF;
END;
$$;

COMMENT ON COLUMN public.field_marker_create_receipts.field_id IS
  'Original field ID. Receipts reserve marker IDs permanently, including after the field is deleted.';

-- The foreign key used to ensure every readable receipt had a live parent field.
ALTER POLICY field_marker_create_receipts_select_own ON public.field_marker_create_receipts
  USING (
    created_by = (SELECT auth.uid())
    AND EXISTS (SELECT 1 FROM public.fields WHERE id = field_marker_create_receipts.field_id)
    AND (
      (SELECT public.is_admin()) OR (SELECT public.is_sales_rep())
      OR ((SELECT public.is_applicator()) AND public._can_see_field(field_id))
    )
  );
